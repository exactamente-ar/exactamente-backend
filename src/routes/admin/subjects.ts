import { Hono } from 'hono';
import { describeRoute } from 'hono-openapi';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';
import { db } from '@/db';
import { subjects, resources, subjectPrerequisites, careerSubjects } from '@/db/schema';
import { verifyToken } from '@/middleware/auth';
import { requireRole } from '@/middleware/requireRole';
import { getPaginationParams, buildPaginatedResponse } from '@/utils/paginate';
import { slugify } from '@/utils/slugify';
import type { AppContext } from '@/types';
import { PaginatedAdminSubjectSchema, SubjectPrerequisitesSchema, SubjectSchema } from '@/schemas';
import { json, errors, bearerAuth } from '@/openapi/helpers';

const app = new Hono<AppContext>();
const adminGuard = [verifyToken, requireRole('admin')] as const;

// GET / — lista paginada, filtrable por facultad, con resourceCount
const listSchema = z.object({
  facultyId: z.string().optional(),
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(100).default(20),
});

app.get(
  '/',
  describeRoute({
    tags: ['Admin'],
    summary: 'Listar materias',
    security: bearerAuth,
    responses: { 200: json(PaginatedAdminSubjectSchema, 'Listado paginado'), ...errors(401, 403) },
  }),
  ...adminGuard,
  zValidator('query', listSchema),
  async (c) => {
    const { facultyId, page, limit } = c.req.valid('query');
    const { offset, limit: safeLimit, page: safePage } = getPaginationParams(page, limit);
    const whereClause = facultyId ? eq(subjects.facultyId, facultyId) : undefined;

    const [data, countResult] = await Promise.all([
      db
        .select({
          id: subjects.id,
          facultyId: subjects.facultyId,
          title: subjects.title,
          slug: subjects.slug,
          description: subjects.description,
          urlMoodle: subjects.urlMoodle,
          urlPrograma: subjects.urlPrograma,
          year: subjects.year,
          quadmester: subjects.quadmester,
          createdAt: subjects.createdAt,
          updatedAt: subjects.updatedAt,
          resourceCount: sql<number>`count(case when ${resources.status} = 'published' then 1 end)::int`,
        })
        .from(subjects)
        .leftJoin(resources, eq(resources.subjectId, subjects.id))
        .where(whereClause)
        .groupBy(subjects.id)
        .orderBy(
          asc(subjects.year),
          sql`${subjects.quadmester} asc nulls last`,
          asc(subjects.title),
        )
        .limit(safeLimit)
        .offset(offset),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(subjects)
        .where(whereClause),
    ]);

    return c.json(buildPaginatedResponse(data, countResult[0]?.count ?? 0, safePage, safeLimit));
  },
);

// `year` 0 = ingreso: it never has a quadmester.
const INGRESO_QUADMESTER_ERROR = 'Una materia de ingreso no tiene cuatrimestre';

// POST / — crear
const createSchema = z.object({
  facultyId: z.string().min(1),
  title: z.string().min(1).max(255),
  description: z.string().default(''),
  urlMoodle: z.string().url().optional().or(z.literal('')),
  urlPrograma: z.string().url().optional().or(z.literal('')),
  year: z.number().int().min(0).max(5),
  // Requerido pero nullable: `null` = sin cuatrimestre fijo (talleres, prácticas).
  // Omitirlo sigue siendo un 400, como antes.
  quadmester: z.number().int().min(1).max(2).nullable(),
});

app.post(
  '/',
  describeRoute({
    tags: ['Admin'],
    summary: 'Crear materia',
    security: bearerAuth,
    responses: { 201: json(SubjectSchema, 'Materia creada'), ...errors(400, 401, 403) },
  }),
  ...adminGuard,
  zValidator('json', createSchema),
  async (c) => {
    const data = c.req.valid('json');
    if (data.year === 0 && data.quadmester !== null) {
      return c.json({ error: INGRESO_QUADMESTER_ERROR }, 400);
    }
    const id = crypto.randomUUID();
    const slug = slugify(data.title);
    const now = new Date();
    const [subject] = await db
      .insert(subjects)
      .values({
        id,
        facultyId: data.facultyId,
        title: data.title,
        slug,
        description: data.description,
        urlMoodle: data.urlMoodle ?? '',
        urlPrograma: data.urlPrograma ?? '',
        year: data.year,
        quadmester: data.quadmester,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    return c.json(subject, 201);
  },
);

// GET /:id — detalle
app.get(
  '/:id',
  describeRoute({
    tags: ['Admin'],
    summary: 'Obtener materia por id',
    security: bearerAuth,
    responses: { 200: json(SubjectSchema, 'Materia encontrada'), ...errors(401, 403, 404) },
  }),
  ...adminGuard,
  async (c) => {
    const id = c.req.param('id');
    const subject = await db.query.subjects.findFirst({ where: eq(subjects.id, id) });
    if (!subject) return c.json({ error: 'Materia no encontrada' }, 404);
    return c.json(subject);
  },
);

// PATCH /:id — actualizar campos parcialmente
const updateSchema = z.object({
  title: z.string().min(1).max(255).optional(),
  description: z.string().optional(),
  urlMoodle: z.string().url().optional().or(z.literal('')),
  urlPrograma: z.string().url().optional().or(z.literal('')),
  year: z.number().int().min(0).max(5).optional(),
  // `null` borra el cuatrimestre; omitirlo no lo toca.
  quadmester: z.number().int().min(1).max(2).nullable().optional(),
});

app.patch(
  '/:id',
  describeRoute({
    tags: ['Admin'],
    summary: 'Actualizar materia',
    description:
      'Pasar `year` a 0 (ingreso) o salir de 0 actualiza también el año de la materia en todos sus planes. Una materia de ingreso no tiene cuatrimestre ni finales: con finales cargados, pasarla a 0 da 409.',
    security: bearerAuth,
    responses: {
      200: json(SubjectSchema, 'Materia actualizada'),
      ...errors(400, 401, 403, 404, 409),
    },
  }),
  ...adminGuard,
  zValidator('json', updateSchema),
  async (c) => {
    const id = c.req.param('id');
    const data = c.req.valid('json');
    const updates: Record<string, unknown> = { updatedAt: new Date() };
    if (data.title !== undefined) {
      updates.title = data.title;
      updates.slug = slugify(data.title);
    }
    if (data.description !== undefined) updates.description = data.description;
    if (data.urlMoodle !== undefined) updates.urlMoodle = data.urlMoodle;
    if (data.urlPrograma !== undefined) updates.urlPrograma = data.urlPrograma;
    if (data.year !== undefined) updates.year = data.year;
    if (data.quadmester !== undefined) updates.quadmester = data.quadmester;

    const save = (tx: Pick<typeof db, 'update'>) =>
      tx.update(subjects).set(updates).where(eq(subjects.id, id)).returning();

    let subject: Awaited<ReturnType<typeof save>>[number] | undefined;
    if (data.year === undefined && typeof data.quadmester !== 'number') {
      [subject] = await save(db);
    } else {
      // What has to change depends on the current year, so the row stays locked
      // from the read until the writes commit.
      const result = await db.transaction(async (tx) => {
        const [current] = await tx
          .select({ year: subjects.year })
          .from(subjects)
          .where(eq(subjects.id, id))
          .for('no key update');
        if (!current) return {};

        const year = data.year ?? current.year;
        if (year === 0) {
          if (typeof data.quadmester === 'number') return { error: INGRESO_QUADMESTER_ERROR };
          updates.quadmester = null;
        }
        if (year === 0 && current.year !== 0) {
          // Rejected ones have no file and can never be published.
          const [{ count }] = await tx
            .select({ count: sql<number>`count(*)::int` })
            .from(resources)
            .where(
              and(
                eq(resources.subjectId, id),
                eq(resources.type, 'final'),
                ne(resources.status, 'rejected'),
              ),
            );
          if (count > 0) return { conflict: 'No se puede pasar a ingreso una materia con finales' };
        }
        // Entering or leaving ingreso is a change every plan has to follow.
        if ((year === 0) !== (current.year === 0)) {
          await tx
            .update(careerSubjects)
            .set(year === 0 ? { year, quadmester: null } : { year })
            .where(eq(careerSubjects.subjectId, id));
        }
        const [saved] = await save(tx);
        return { saved };
      });
      if (result.error) return c.json({ error: result.error }, 400);
      if (result.conflict) return c.json({ error: result.conflict }, 409);
      subject = result.saved;
    }
    if (!subject) return c.json({ error: 'Materia no encontrada' }, 404);
    return c.json(subject);
  },
);

// PUT /:id/prerequisites — reemplazar las correlativas
const MAX_PREREQUISITES = 50;

const prerequisitesSchema = z.object({
  requiredIds: z
    .array(z.string().min(1))
    .max(MAX_PREREQUISITES)
    .refine((ids) => new Set(ids).size === ids.length, {
      message: 'Hay ids repetidos en requiredIds',
    }),
});

app.put(
  '/:id/prerequisites',
  describeRoute({
    tags: ['Admin'],
    summary: 'Reemplazar correlativas de una materia',
    description: `Reemplaza el conjunto completo de materias requeridas (hasta ${MAX_PREREQUISITES}; \`[]\` las borra todas) en una transacción. Todas tienen que existir y ser de la misma facultad. Rechaza con 400 la autorreferencia y los ciclos directos (A requiere B y B ya requiere A); ciclos más largos no se detectan.`,
    security: bearerAuth,
    responses: {
      200: json(SubjectPrerequisitesSchema, 'Correlativas guardadas'),
      ...errors(400, 401, 403, 404),
    },
  }),
  ...adminGuard,
  zValidator('json', prerequisitesSchema),
  async (c) => {
    const id = c.req.param('id');
    const { requiredIds } = c.req.valid('json');

    const subject = await db.query.subjects.findFirst({
      where: eq(subjects.id, id),
      columns: { id: true, facultyId: true },
    });
    if (!subject) return c.json({ error: 'Materia no encontrada' }, 404);

    if (requiredIds.includes(id)) {
      return c.json({ error: 'Una materia no puede ser correlativa de sí misma' }, 400);
    }

    if (requiredIds.length > 0) {
      const found = await db
        .select({ id: subjects.id, facultyId: subjects.facultyId })
        .from(subjects)
        .where(inArray(subjects.id, requiredIds));
      const facultyOf = new Map(found.map((s) => [s.id, s.facultyId]));
      const invalid = requiredIds.filter((rid) => facultyOf.get(rid) !== subject.facultyId);
      if (invalid.length > 0) {
        return c.json(
          { error: `Materias inexistentes o de otra facultad: ${invalid.join(', ')}` },
          400,
        );
      }

      const cycles = await db
        .select({ subjectId: subjectPrerequisites.subjectId })
        .from(subjectPrerequisites)
        .where(
          and(
            inArray(subjectPrerequisites.subjectId, requiredIds),
            eq(subjectPrerequisites.requiredId, id),
          ),
        );
      if (cycles.length > 0) {
        const ids = cycles.map((r) => r.subjectId).join(', ');
        return c.json({ error: `Correlatividad circular: ${ids} ya requiere esta materia` }, 400);
      }
    }

    await db.transaction(async (tx) => {
      await tx.delete(subjectPrerequisites).where(eq(subjectPrerequisites.subjectId, id));
      if (requiredIds.length > 0) {
        await tx
          .insert(subjectPrerequisites)
          .values(requiredIds.map((requiredId) => ({ subjectId: id, requiredId })));
      }
    });

    return c.json({ subjectId: id, requiredIds });
  },
);

// DELETE /:id — eliminar (bloquea si tiene recursos publicados)
app.delete(
  '/:id',
  describeRoute({
    tags: ['Admin'],
    summary: 'Eliminar materia',
    security: bearerAuth,
    responses: { 204: { description: 'Eliminada' }, ...errors(401, 403, 404, 409) },
    description: 'Falla con 409 si tiene recursos publicados.',
  }),
  ...adminGuard,
  async (c) => {
    const id = c.req.param('id');
    const [{ count }] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(resources)
      .where(and(eq(resources.subjectId, id), eq(resources.status, 'published')));
    if (count > 0) {
      return c.json({ error: 'No se puede eliminar una materia con recursos publicados' }, 409);
    }
    const [subject] = await db.delete(subjects).where(eq(subjects.id, id)).returning();
    if (!subject) return c.json({ error: 'Materia no encontrada' }, 404);
    return new Response(null, { status: 204 });
  },
);

export default app;

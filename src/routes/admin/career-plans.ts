import { Hono } from 'hono';
import { describeRoute } from 'hono-openapi';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '@/db';
import { careerPlans, careerSubjects, subjects, resources } from '@/db/schema';
import { verifyToken } from '@/middleware/auth';
import { requireRole } from '@/middleware/requireRole';
import { getPaginationParams, buildPaginatedResponse } from '@/utils/paginate';
import type { AppContext } from '@/types';
import {
  CareerPlanSchema,
  CareerPlanSubjectsUpsertSchema,
  PaginatedCareerPlanSchema,
  PaginatedCareerPlanSubjectSchema,
} from '@/schemas';
import { json, errors, bearerAuth } from '@/openapi/helpers';

const app = new Hono<AppContext>();
const adminGuard = [verifyToken, requireRole('admin')] as const;

// GET / — lista paginada, filtrable por carrera
const listSchema = z.object({
  careerId: z.string().optional(),
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(100).default(20),
});

app.get(
  '/',
  describeRoute({
    tags: ['Admin'],
    summary: 'Listar planes',
    security: bearerAuth,
    responses: { 200: json(PaginatedCareerPlanSchema, 'Listado paginado'), ...errors(401, 403) },
  }),
  ...adminGuard,
  zValidator('query', listSchema),
  async (c) => {
    const { careerId, page, limit } = c.req.valid('query');
    const { offset, limit: safeLimit, page: safePage } = getPaginationParams(page, limit);
    const whereClause = careerId ? eq(careerPlans.careerId, careerId) : undefined;
    const [data, countResult] = await Promise.all([
      db.query.careerPlans.findMany({
        where: whereClause,
        orderBy: (p, { asc }) => [asc(p.year), asc(p.name)],
        limit: safeLimit,
        offset,
      }),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(careerPlans)
        .where(whereClause),
    ]);
    return c.json(buildPaginatedResponse(data, countResult[0]?.count ?? 0, safePage, safeLimit));
  },
);

// POST / — crear
const createSchema = z.object({
  careerId: z.string().min(1),
  name: z.string().min(1).max(100),
  year: z.number().int().positive(),
});

app.post(
  '/',
  describeRoute({
    tags: ['Admin'],
    summary: 'Crear plan',
    security: bearerAuth,
    responses: { 201: json(CareerPlanSchema, 'Plan creada'), ...errors(400, 401, 403) },
  }),
  ...adminGuard,
  zValidator('json', createSchema),
  async (c) => {
    const { careerId, name, year } = c.req.valid('json');
    const id = crypto.randomUUID();
    const [plan] = await db.insert(careerPlans).values({ id, careerId, name, year }).returning();
    return c.json(plan, 201);
  },
);

// GET /:id/subjects — materias del plan
const subjectsQuerySchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(100).default(100),
});

app.get(
  '/:id/subjects',
  describeRoute({
    tags: ['Admin'],
    summary: 'Materias de un plan',
    security: bearerAuth,
    responses: {
      200: json(PaginatedCareerPlanSubjectSchema, 'Materias del plan'),
      ...errors(401, 403, 404),
    },
  }),
  ...adminGuard,
  zValidator('query', subjectsQuerySchema),
  async (c) => {
    const id = c.req.param('id');
    const { page, limit } = c.req.valid('query');
    const { offset, limit: safeLimit, page: safePage } = getPaginationParams(page, limit);

    const [data, countResult] = await Promise.all([
      db
        .select({
          id: subjects.id,
          facultyId: subjects.facultyId,
          title: subjects.title,
          description: subjects.description,
          urlMoodle: subjects.urlMoodle,
          urlPrograma: subjects.urlPrograma,
          year: subjects.year,
          quadmester: subjects.quadmester,
          createdAt: subjects.createdAt,
          resourceCount: sql<number>`count(case when ${resources.status} = 'published' then 1 end)::int`,
        })
        .from(subjects)
        .innerJoin(careerSubjects, eq(careerSubjects.subjectId, subjects.id))
        .leftJoin(resources, eq(resources.subjectId, subjects.id))
        .where(eq(careerSubjects.planId, id))
        .groupBy(subjects.id)
        .orderBy(
          asc(subjects.year),
          sql`${subjects.quadmester} asc nulls last`,
          asc(subjects.title),
        )
        .limit(safeLimit)
        .offset(offset),
      db
        .select({ count: sql<number>`count(distinct ${subjects.id})::int` })
        .from(subjects)
        .innerJoin(careerSubjects, eq(careerSubjects.subjectId, subjects.id))
        .where(eq(careerSubjects.planId, id)),
    ]);

    return c.json(buildPaginatedResponse(data, countResult[0]?.count ?? 0, safePage, safeLimit));
  },
);

// PUT /:id/subjects — asignar materias al plan (upsert)
const MAX_PLAN_ITEMS = 200;

const assignSubjectsSchema = z.object({
  items: z
    .array(
      z.object({
        subjectId: z.string().min(1),
        year: z.number().int().min(0).max(6),
        // `null` = sin cuatrimestre fijo en este plan. Requerido, como en materias.
        quadmester: z.number().int().min(1).max(2).nullable(),
      }),
    )
    .min(1)
    .max(MAX_PLAN_ITEMS)
    .refine((items) => new Set(items.map((i) => i.subjectId)).size === items.length, {
      message: 'Hay subjectId repetidos en items',
    }),
});

app.put(
  '/:id/subjects',
  describeRoute({
    tags: ['Admin'],
    summary: 'Asignar materias a un plan',
    description: `Crea o actualiza (\`year\`, \`quadmester\`) hasta ${MAX_PLAN_ITEMS} materias del plan en una sola operación atómica. No saca las que no vienen en \`items\`: para eso está el DELETE. Todas las materias tienen que existir y ser de la misma facultad que la carrera del plan (400 con los ids que fallan). El año 0 (ingreso) va solo, y siempre, en materias de ingreso, sin cuatrimestre. Ojo: \`GET /admin/career-plans/{id}/subjects\` todavía devuelve el año y cuatrimestre propios de la materia, no los del plan.`,
    security: bearerAuth,
    responses: {
      200: json(CareerPlanSubjectsUpsertSchema, 'Materias asignadas'),
      ...errors(400, 401, 403, 404),
    },
  }),
  ...adminGuard,
  zValidator('json', assignSubjectsSchema),
  async (c) => {
    const id = c.req.param('id');
    const { items } = c.req.valid('json');

    const plan = await db.query.careerPlans.findFirst({
      where: eq(careerPlans.id, id),
      with: { career: { columns: { facultyId: true } } },
    });
    if (!plan) return c.json({ error: 'Plan no encontrado' }, 404);

    const subjectIds = items.map((i) => i.subjectId);
    // The share lock keeps the subjects' year from changing between the check
    // and the upsert.
    const error = await db.transaction(async (tx) => {
      const found = await tx
        .select({ id: subjects.id, facultyId: subjects.facultyId, year: subjects.year })
        .from(subjects)
        .where(inArray(subjects.id, subjectIds))
        .for('share');
      const facultyOf = new Map(found.map((s) => [s.id, s.facultyId]));
      const invalid = subjectIds.filter((sid) => facultyOf.get(sid) !== plan.career.facultyId);
      if (invalid.length > 0) {
        return `Materias inexistentes o de otra facultad: ${invalid.join(', ')}`;
      }

      // Ingreso is `year` 0 on the subject and on every plan, never on just one side.
      const yearOf = new Map(found.map((s) => [s.id, s.year]));
      const mismatched = items.filter(
        (i) =>
          (i.year === 0) !== (yearOf.get(i.subjectId) === 0) ||
          (i.year === 0 && i.quadmester !== null),
      );
      if (mismatched.length > 0) {
        const ids = mismatched.map((i) => i.subjectId).join(', ');
        return `Ingreso es año 0 sin cuatrimestre, solo en materias de ingreso: ${ids}`;
      }

      await tx
        .insert(careerSubjects)
        .values(items.map((i) => ({ careerId: plan.careerId, planId: id, ...i })))
        .onConflictDoUpdate({
          target: [careerSubjects.careerId, careerSubjects.planId, careerSubjects.subjectId],
          set: { year: sql`excluded.year`, quadmester: sql`excluded.quadmester` },
        });
    });
    if (error) return c.json({ error }, 400);

    return c.json({ upserted: items.length });
  },
);

// DELETE /:id/subjects/:subjectId — sacar una materia del plan
app.delete(
  '/:id/subjects/:subjectId',
  describeRoute({
    tags: ['Admin'],
    summary: 'Sacar una materia de un plan',
    description: 'Borra la asignación, no la materia. 404 si la materia no estaba en el plan.',
    security: bearerAuth,
    responses: { 204: { description: 'Eliminada' }, ...errors(401, 403, 404) },
  }),
  ...adminGuard,
  async (c) => {
    const { id, subjectId } = c.req.param();
    const [row] = await db
      .delete(careerSubjects)
      .where(and(eq(careerSubjects.planId, id), eq(careerSubjects.subjectId, subjectId)))
      .returning();
    if (!row) return c.json({ error: 'La materia no está asignada a este plan' }, 404);
    return new Response(null, { status: 204 });
  },
);

// GET /:id — detalle
app.get(
  '/:id',
  describeRoute({
    tags: ['Admin'],
    summary: 'Obtener plan por id',
    security: bearerAuth,
    responses: { 200: json(CareerPlanSchema, 'Plan encontrada'), ...errors(401, 403, 404) },
  }),
  ...adminGuard,
  async (c) => {
    const id = c.req.param('id');
    const plan = await db.query.careerPlans.findFirst({ where: eq(careerPlans.id, id) });
    if (!plan) return c.json({ error: 'Plan no encontrado' }, 404);
    return c.json(plan);
  },
);

// PATCH /:id — actualizar nombre o año
const updateSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  year: z.number().int().positive().optional(),
});

app.patch(
  '/:id',
  describeRoute({
    tags: ['Admin'],
    summary: 'Actualizar plan',
    security: bearerAuth,
    responses: { 200: json(CareerPlanSchema, 'Plan actualizada'), ...errors(400, 401, 403, 404) },
  }),
  ...adminGuard,
  zValidator('json', updateSchema),
  async (c) => {
    const id = c.req.param('id');
    const { name, year } = c.req.valid('json');
    const updates: Record<string, unknown> = {};
    if (name !== undefined) updates.name = name;
    if (year !== undefined) updates.year = year;
    if (Object.keys(updates).length === 0) {
      return c.json({ error: 'Se debe proporcionar al menos un campo para actualizar' }, 400);
    }
    const [plan] = await db
      .update(careerPlans)
      .set(updates)
      .where(eq(careerPlans.id, id))
      .returning();
    if (!plan) return c.json({ error: 'Plan no encontrado' }, 404);
    return c.json(plan);
  },
);

// DELETE /:id — eliminar (bloquea si tiene materias asignadas)
app.delete(
  '/:id',
  describeRoute({
    tags: ['Admin'],
    summary: 'Eliminar plan',
    security: bearerAuth,
    responses: { 204: { description: 'Eliminada' }, ...errors(401, 403, 404, 409) },
    description: 'Falla con 409 si tiene materias asignadas.',
  }),
  ...adminGuard,
  async (c) => {
    const id = c.req.param('id');
    const [{ count }] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(careerSubjects)
      .where(eq(careerSubjects.planId, id));
    if (count > 0) {
      return c.json({ error: 'No se puede eliminar un plan con materias asignadas' }, 409);
    }
    const [plan] = await db.delete(careerPlans).where(eq(careerPlans.id, id)).returning();
    if (!plan) return c.json({ error: 'Plan no encontrado' }, 404);
    return new Response(null, { status: 204 });
  },
);

export default app;

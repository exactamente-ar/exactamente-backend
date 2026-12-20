import { Hono } from 'hono';
import { describeRoute } from 'hono-openapi';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { eq, sql } from 'drizzle-orm';
import { db } from '@/db';
import { careers, careerPlans } from '@/db/schema';
import { verifyToken } from '@/middleware/auth';
import { requireRole } from '@/middleware/requireRole';
import { getPaginationParams, buildPaginatedResponse } from '@/utils/paginate';
import { slugify } from '@/utils/slugify';
import { isUniqueViolation } from '@/utils/dbErrors';
import {
  shortNameCreateInput,
  shortNameUpdateInput,
  slugInput,
} from '@/validators/catalog.validators';
import type { AppContext } from '@/types';
import { CareerSchema, PaginatedCareerSchema } from '@/schemas';
import { json, errors, bearerAuth } from '@/openapi/helpers';

const app = new Hono<AppContext>();
const adminGuard = [verifyToken, requireRole('admin')] as const;

// GET / — lista paginada, filtrable por facultad
const listSchema = z.object({
  facultyId: z.string().optional(),
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(100).default(20),
});

app.get(
  '/',
  describeRoute({
    tags: ['Admin'],
    summary: 'Listar carreras',
    security: bearerAuth,
    responses: { 200: json(PaginatedCareerSchema, 'Listado paginado'), ...errors(401, 403) },
  }),
  ...adminGuard,
  zValidator('query', listSchema),
  async (c) => {
    const { facultyId, page, limit } = c.req.valid('query');
    const { offset, limit: safeLimit, page: safePage } = getPaginationParams(page, limit);
    const whereClause = facultyId ? eq(careers.facultyId, facultyId) : undefined;
    const [data, countResult] = await Promise.all([
      db.query.careers.findMany({
        where: whereClause,
        orderBy: (ca, { asc }) => [asc(ca.name)],
        limit: safeLimit,
        offset,
      }),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(careers)
        .where(whereClause),
    ]);
    return c.json(buildPaginatedResponse(data, countResult[0]?.count ?? 0, safePage, safeLimit));
  },
);

// POST / — crear
const createSchema = z.object({
  facultyId: z.string().min(1),
  name: z.string().min(1).max(255),
  shortName: shortNameCreateInput.optional(),
  slug: slugInput.optional(),
});

const SLUG_TAKEN = 'Ya existe una carrera con ese slug en esta facultad';

app.post(
  '/',
  describeRoute({
    tags: ['Admin'],
    summary: 'Crear carrera',
    description:
      '`shortName` y `slug` son opcionales. Sin `slug` se genera desde `name`. Falla con 409 si el slug ya existe en esa facultad.',
    security: bearerAuth,
    responses: { 201: json(CareerSchema, 'Carrera creada'), ...errors(400, 401, 403, 409) },
  }),
  ...adminGuard,
  zValidator('json', createSchema),
  async (c) => {
    const { facultyId, name, shortName, slug } = c.req.valid('json');
    const id = crypto.randomUUID();
    try {
      const [career] = await db
        .insert(careers)
        .values({
          id,
          facultyId,
          name,
          slug: slug ?? slugify(name),
          ...(shortName !== undefined && { shortName }),
        })
        .returning();
      return c.json(career, 201);
    } catch (err) {
      if (isUniqueViolation(err)) return c.json({ error: SLUG_TAKEN }, 409);
      throw err;
    }
  },
);

// GET /:id — detalle
app.get(
  '/:id',
  describeRoute({
    tags: ['Admin'],
    summary: 'Obtener carrera por id',
    security: bearerAuth,
    responses: { 200: json(CareerSchema, 'Carrera encontrada'), ...errors(401, 403, 404) },
  }),
  ...adminGuard,
  async (c) => {
    const id = c.req.param('id');
    const career = await db.query.careers.findFirst({ where: eq(careers.id, id) });
    if (!career) return c.json({ error: 'Carrera no encontrada' }, 404);
    return c.json(career);
  },
);

// PATCH /:id — actualizar nombre y/o nombre corto
const updateSchema = z
  .object({
    name: z.string().min(1).max(255).optional(),
    shortName: shortNameUpdateInput.optional(),
  })
  .refine((b) => b.name !== undefined || b.shortName !== undefined, {
    message: 'Mandá al menos name o shortName',
  });

app.patch(
  '/:id',
  describeRoute({
    tags: ['Admin'],
    summary: 'Actualizar carrera',
    description:
      'Cambia `name` (y regenera el slug) y/o `shortName` (`null` lo borra). Hace falta al menos uno. Falla con 409 si el slug regenerado ya existe en la facultad.',
    security: bearerAuth,
    responses: {
      200: json(CareerSchema, 'Carrera actualizada'),
      ...errors(400, 401, 403, 404, 409),
    },
  }),
  ...adminGuard,
  zValidator('json', updateSchema),
  async (c) => {
    const id = c.req.param('id');
    const { name, shortName } = c.req.valid('json');
    try {
      const [career] = await db
        .update(careers)
        .set({
          ...(name !== undefined && { name, slug: slugify(name) }),
          ...(shortName !== undefined && { shortName }),
        })
        .where(eq(careers.id, id))
        .returning();
      if (!career) return c.json({ error: 'Carrera no encontrada' }, 404);
      return c.json(career);
    } catch (err) {
      if (isUniqueViolation(err)) return c.json({ error: SLUG_TAKEN }, 409);
      throw err;
    }
  },
);

// DELETE /:id — eliminar (bloquea si tiene planes)
app.delete(
  '/:id',
  describeRoute({
    tags: ['Admin'],
    summary: 'Eliminar carrera',
    security: bearerAuth,
    responses: { 204: { description: 'Eliminada' }, ...errors(401, 403, 404, 409) },
    description: 'Falla con 409 si tiene planes.',
  }),
  ...adminGuard,
  async (c) => {
    const id = c.req.param('id');
    const [{ count }] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(careerPlans)
      .where(eq(careerPlans.careerId, id));
    if (count > 0) {
      return c.json({ error: 'No se puede eliminar una carrera con planes asociados' }, 409);
    }
    const [career] = await db.delete(careers).where(eq(careers.id, id)).returning();
    if (!career) return c.json({ error: 'Carrera no encontrada' }, 404);
    return new Response(null, { status: 204 });
  },
);

export default app;

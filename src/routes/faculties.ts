import { Hono } from 'hono';
import { describeRoute } from 'hono-openapi';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { asc, eq, sql } from 'drizzle-orm';
import { db } from '@/db';
import { faculties, facultyLinkSections, facultyLinks } from '@/db/schema';
import { getPaginationParams, buildPaginatedResponse } from '@/utils/paginate';
import { rateLimit } from '@/middleware/rateLimit';
import { PaginatedFacultySchema, FacultyLinkSectionListSchema } from '@/schemas';
import { json, errors } from '@/openapi/helpers';

const app = new Hono();

const publicReadLimit = rateLimit({ limit: 100, windowMs: 60 * 1000 }); // 100 req/min

const facultiesQuerySchema = z.object({
  universityId: z.string().optional(),
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(100).default(20),
});

app.get(
  '/',
  describeRoute({
    tags: ['Catálogo'],
    summary: 'Listar facultades',
    responses: { 200: json(PaginatedFacultySchema, 'Facultades, filtrables por universityId') },
  }),
  publicReadLimit,
  zValidator('query', facultiesQuerySchema),
  async (c) => {
    const { universityId, page, limit } = c.req.valid('query');
    const { offset, limit: safeLimit, page: safePage } = getPaginationParams(page, limit);

    const whereClause = universityId ? eq(faculties.universityId, universityId) : undefined;

    const [data, countResult] = await Promise.all([
      db.query.faculties.findMany({
        where: whereClause,
        orderBy: (f, { asc }) => [asc(f.name)],
        limit: safeLimit,
        offset,
      }),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(faculties)
        .where(whereClause),
    ]);

    return c.json(buildPaginatedResponse(data, countResult[0]?.count ?? 0, safePage, safeLimit));
  },
);

// GET /:id/links — links rápidos, agrupados por sección
app.get(
  '/:id/links',
  describeRoute({
    tags: ['Catálogo'],
    summary: 'Links de la facultad, agrupados por sección',
    description:
      'Secciones en orden de creación, cada una con sus links en orden de creación. No pagina. Una facultad sin secciones devuelve `{ data: [] }`.',
    responses: {
      200: json(FacultyLinkSectionListSchema, 'Secciones con sus links'),
      ...errors(404),
    },
  }),
  publicReadLimit,
  async (c) => {
    const id = c.req.param('id');
    const faculty = await db.query.faculties.findFirst({
      where: eq(faculties.id, id),
      columns: { id: true },
    });
    if (!faculty) return c.json({ error: 'Facultad no encontrada' }, 404);

    // `id` desempata filas creadas en el mismo instante: el orden queda estable.
    const data = await db.query.facultyLinkSections.findMany({
      where: eq(facultyLinkSections.facultyId, id),
      orderBy: [asc(facultyLinkSections.createdAt), asc(facultyLinkSections.id)],
      with: { links: { orderBy: [asc(facultyLinks.createdAt), asc(facultyLinks.id)] } },
    });
    return c.json({ data });
  },
);

export default app;

/**
 * Links rápidos de la facultad: secciones y los links de cada una.
 *
 * Se monta en `/admin` porque cubre tres recursos: la creación cuelga de la
 * facultad (`/faculties/:id/link-sections`) y el resto se direcciona por id de
 * sección o de link, como las demás rutas admin del catálogo.
 */
import { Hono } from 'hono';
import { describeRoute } from 'hono-openapi';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { eq, sql } from 'drizzle-orm';
import { db } from '@/db';
import { faculties, facultyLinkSections, facultyLinks } from '@/db/schema';
import { verifyToken } from '@/middleware/auth';
import { requireRole } from '@/middleware/requireRole';
import type { AppContext } from '@/types';
import { FacultyLinkSchema, FacultyLinkSectionSchema } from '@/schemas';
import { json, errors, bearerAuth } from '@/openapi/helpers';

const app = new Hono<AppContext>();
const adminGuard = [verifyToken, requireRole('admin')] as const;

const name = z.string().trim().min(1).max(255);
const label = z.string().trim().min(1).max(255);

/**
 * Solo http y https. `z.string().url()` acepta cualquier esquema que `new URL()`
 * entienda — `javascript:` incluido —, y estos links se renderizan como `href`
 * en el sitio público.
 */
const httpUrl = z
  .string()
  .trim()
  .max(2048)
  .url()
  // El refine corre aunque `.url()` haya fallado: `URL.parse` no tira, `new URL` sí.
  .refine((u) => ['http:', 'https:'].includes(URL.parse(u)?.protocol ?? ''), {
    message: 'La URL tiene que empezar con http:// o https://',
  });

// ─── Secciones ────────────────────────────────────────────────────────────────

app.post(
  '/faculties/:id/link-sections',
  describeRoute({
    tags: ['Admin'],
    summary: 'Crear sección de links de una facultad',
    security: bearerAuth,
    responses: {
      201: json(FacultyLinkSectionSchema, 'Sección creada'),
      ...errors(400, 401, 403, 404),
    },
  }),
  ...adminGuard,
  zValidator('json', z.object({ name })),
  async (c) => {
    const facultyId = c.req.param('id');
    const faculty = await db.query.faculties.findFirst({
      where: eq(faculties.id, facultyId),
      columns: { id: true },
    });
    if (!faculty) return c.json({ error: 'Facultad no encontrada' }, 404);

    const [section] = await db
      .insert(facultyLinkSections)
      .values({ id: crypto.randomUUID(), facultyId, name: c.req.valid('json').name })
      .returning();
    return c.json(section, 201);
  },
);

app.patch(
  '/faculty-link-sections/:id',
  describeRoute({
    tags: ['Admin'],
    summary: 'Renombrar sección de links',
    security: bearerAuth,
    responses: {
      200: json(FacultyLinkSectionSchema, 'Sección renombrada'),
      ...errors(400, 401, 403, 404),
    },
  }),
  ...adminGuard,
  zValidator('json', z.object({ name })),
  async (c) => {
    const [section] = await db
      .update(facultyLinkSections)
      .set({ name: c.req.valid('json').name })
      .where(eq(facultyLinkSections.id, c.req.param('id')))
      .returning();
    if (!section) return c.json({ error: 'Sección no encontrada' }, 404);
    return c.json(section);
  },
);

app.delete(
  '/faculty-link-sections/:id',
  describeRoute({
    tags: ['Admin'],
    summary: 'Eliminar sección de links',
    description: 'Falla con 409 si la sección todavía tiene links: hay que borrarlos primero.',
    security: bearerAuth,
    responses: { 204: { description: 'Eliminada' }, ...errors(401, 403, 404, 409) },
  }),
  ...adminGuard,
  async (c) => {
    const id = c.req.param('id');
    const [{ count }] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(facultyLinks)
      .where(eq(facultyLinks.sectionId, id));
    if (count > 0) {
      return c.json({ error: 'No se puede eliminar una sección que todavía tiene links' }, 409);
    }
    // Si alguien agrega un link entre el conteo y el delete, la FK (sin
    // cascada) frena el borrado: nunca se pierden links.
    const [section] = await db
      .delete(facultyLinkSections)
      .where(eq(facultyLinkSections.id, id))
      .returning();
    if (!section) return c.json({ error: 'Sección no encontrada' }, 404);
    return new Response(null, { status: 204 });
  },
);

// ─── Links ────────────────────────────────────────────────────────────────────

app.post(
  '/faculty-link-sections/:id/links',
  describeRoute({
    tags: ['Admin'],
    summary: 'Crear link en una sección',
    description: 'La URL tiene que ser `http` o `https`.',
    security: bearerAuth,
    responses: { 201: json(FacultyLinkSchema, 'Link creado'), ...errors(400, 401, 403, 404) },
  }),
  ...adminGuard,
  zValidator('json', z.object({ label, url: httpUrl })),
  async (c) => {
    const sectionId = c.req.param('id');
    const section = await db.query.facultyLinkSections.findFirst({
      where: eq(facultyLinkSections.id, sectionId),
      columns: { id: true },
    });
    if (!section) return c.json({ error: 'Sección no encontrada' }, 404);

    const [link] = await db
      .insert(facultyLinks)
      .values({ id: crypto.randomUUID(), sectionId, ...c.req.valid('json') })
      .returning();
    return c.json(link, 201);
  },
);

const updateLinkSchema = z
  .object({ label: label.optional(), url: httpUrl.optional() })
  .refine((b) => b.label !== undefined || b.url !== undefined, {
    message: 'Mandá al menos label o url',
  });

app.patch(
  '/faculty-links/:id',
  describeRoute({
    tags: ['Admin'],
    summary: 'Editar link',
    description: 'Cambia `label` y/o `url` (`http` o `https`). Hace falta al menos uno.',
    security: bearerAuth,
    responses: { 200: json(FacultyLinkSchema, 'Link editado'), ...errors(400, 401, 403, 404) },
  }),
  ...adminGuard,
  zValidator('json', updateLinkSchema),
  async (c) => {
    const { label, url } = c.req.valid('json');
    const [link] = await db
      .update(facultyLinks)
      .set({ ...(label !== undefined && { label }), ...(url !== undefined && { url }) })
      .where(eq(facultyLinks.id, c.req.param('id')))
      .returning();
    if (!link) return c.json({ error: 'Link no encontrado' }, 404);
    return c.json(link);
  },
);

app.delete(
  '/faculty-links/:id',
  describeRoute({
    tags: ['Admin'],
    summary: 'Eliminar link',
    security: bearerAuth,
    responses: { 204: { description: 'Eliminado' }, ...errors(401, 403, 404) },
  }),
  ...adminGuard,
  async (c) => {
    const [link] = await db
      .delete(facultyLinks)
      .where(eq(facultyLinks.id, c.req.param('id')))
      .returning();
    if (!link) return c.json({ error: 'Link no encontrado' }, 404);
    return new Response(null, { status: 204 });
  },
);

export default app;

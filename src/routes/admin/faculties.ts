import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { describeRoute } from 'hono-openapi';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { eq, sql } from 'drizzle-orm';
import { db } from '@/db';
import { faculties, careers, facultyLinkSections } from '@/db/schema';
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
import { ALLOWED_IMAGE_TYPES, isAllowedImageType, sniffImageType } from '@/utils/imageType';
import { storage } from '@/services/storage';
import type { AppContext } from '@/types';
import { FacultySchema, PaginatedFacultySchema } from '@/schemas';
import { json, errors, bearerAuth } from '@/openapi/helpers';

const app = new Hono<AppContext>();
const adminGuard = [verifyToken, requireRole('admin')] as const;

// GET / — lista paginada, filtrable por universidad
const listSchema = z.object({
  universityId: z.string().optional(),
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(100).default(20),
});

app.get(
  '/',
  describeRoute({
    tags: ['Admin'],
    summary: 'Listar facultades',
    security: bearerAuth,
    responses: { 200: json(PaginatedFacultySchema, 'Listado paginado'), ...errors(401, 403) },
  }),
  ...adminGuard,
  zValidator('query', listSchema),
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

// POST / — crear
const createSchema = z.object({
  universityId: z.string().min(1),
  name: z.string().min(1).max(255),
  shortName: shortNameCreateInput.optional(),
  slug: slugInput.optional(),
});

const SLUG_TAKEN = 'Ya existe una facultad con ese slug en esta universidad';

app.post(
  '/',
  describeRoute({
    tags: ['Admin'],
    summary: 'Crear facultad',
    description:
      '`shortName` y `slug` son opcionales. Sin `slug` se genera desde `name`. Falla con 409 si el slug ya existe en esa universidad.',
    security: bearerAuth,
    responses: { 201: json(FacultySchema, 'Facultad creada'), ...errors(400, 401, 403, 409) },
  }),
  ...adminGuard,
  zValidator('json', createSchema),
  async (c) => {
    const { universityId, name, shortName, slug } = c.req.valid('json');
    const id = crypto.randomUUID();
    try {
      const [faculty] = await db
        .insert(faculties)
        .values({
          id,
          universityId,
          name,
          slug: slug ?? slugify(name),
          ...(shortName !== undefined && { shortName }),
        })
        .returning();
      return c.json(faculty, 201);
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
    summary: 'Obtener facultad por id',
    security: bearerAuth,
    responses: { 200: json(FacultySchema, 'Facultad encontrada'), ...errors(401, 403, 404) },
  }),
  ...adminGuard,
  async (c) => {
    const id = c.req.param('id');
    const faculty = await db.query.faculties.findFirst({ where: eq(faculties.id, id) });
    if (!faculty) return c.json({ error: 'Facultad no encontrada' }, 404);
    return c.json(faculty);
  },
);

// PATCH /:id — actualizar nombre y/o descripción
const DESCRIPTION_MAX_LENGTH = 2000;

const updateSchema = z
  .object({
    name: z.string().min(1).max(255).optional(),
    shortName: shortNameUpdateInput.optional(),
    // Cadena vacía o solo espacios cuenta como "sin descripción": se guarda null.
    description: z
      .string()
      .trim()
      .max(DESCRIPTION_MAX_LENGTH)
      .nullable()
      .optional()
      .transform((d) => (d === '' ? null : d)),
  })
  .refine((b) => b.name !== undefined || b.shortName !== undefined || b.description !== undefined, {
    message: 'Mandá al menos name, shortName o description',
  });

app.patch(
  '/:id',
  describeRoute({
    tags: ['Admin'],
    summary: 'Actualizar facultad',
    description: `Cambia \`name\` (y regenera el slug), \`shortName\` (\`null\` lo borra) y/o \`description\` (máx. ${DESCRIPTION_MAX_LENGTH} caracteres; \`null\` la borra). Hace falta al menos uno. Falla con 409 si el slug regenerado ya existe en la universidad.`,
    security: bearerAuth,
    responses: {
      200: json(FacultySchema, 'Facultad actualizada'),
      ...errors(400, 401, 403, 404, 409),
    },
  }),
  ...adminGuard,
  zValidator('json', updateSchema),
  async (c) => {
    const id = c.req.param('id');
    const { name, shortName, description } = c.req.valid('json');
    try {
      const [faculty] = await db
        .update(faculties)
        .set({
          ...(name !== undefined && { name, slug: slugify(name) }),
          ...(shortName !== undefined && { shortName }),
          ...(description !== undefined && { description }),
        })
        .where(eq(faculties.id, id))
        .returning();
      if (!faculty) return c.json({ error: 'Facultad no encontrada' }, 404);
      return c.json(faculty);
    } catch (err) {
      if (isUniqueViolation(err)) return c.json({ error: SLUG_TAKEN }, 409);
      throw err;
    }
  },
);

// POST /:id/image y POST /:id/logo — subir o reemplazar la imagen o el logo
const IMAGE_MAX_BYTES = 2 * 1024 * 1024;
const IMAGE_TOO_LARGE = 'La imagen no puede superar los 2MB';
const ALLOWED_LIST = Object.keys(ALLOWED_IMAGE_TYPES).join(', ');

type FacultyImageColumn = 'imageUrl' | 'logoUrl';

/**
 * La imagen (foto de fondo del hero) y el logo (círculo del hero y chip del
 * header) se suben igual: mismas validaciones, mismo reemplazo. Solo cambian la
 * columna y la carpeta de R2 donde queda el archivo.
 */
function registerImageUpload(opts: {
  path: string;
  column: FacultyImageColumn;
  /** Carpeta bajo `public/faculties/<id>/`; `''` es la raíz de la facultad. */
  dir: string;
  summary: string;
  /** Completa "Reemplaza … de R2." en la descripción del endpoint. */
  replaces: string;
}) {
  app.post(
    `/:id/${opts.path}`,
    describeRoute({
      tags: ['Admin'],
      summary: opts.summary,
      description: `\`multipart/form-data\` con el campo \`file\`. Acepta ${ALLOWED_LIST}, hasta 2MB. Reemplaza ${opts.replaces} de R2.`,
      security: bearerAuth,
      responses: {
        200: json(FacultySchema, `Facultad con su nueva ${opts.column}`),
        ...errors(400, 401, 403, 404),
      },
    }),
    ...adminGuard,
    // Corta antes de bufferear el body entero. El margen cubre los boundaries y
    // headers del multipart; el límite exacto lo chequea el handler.
    bodyLimit({
      maxSize: IMAGE_MAX_BYTES + 64 * 1024,
      onError: (c) => c.json({ error: IMAGE_TOO_LARGE }, 400),
    }),
    async (c) => {
      const id = c.req.param('id');

      let file: FormDataEntryValue | null;
      try {
        file = (await c.req.formData()).get('file');
      } catch {
        return c.json({ error: 'Se esperaba un multipart/form-data con el campo file' }, 400);
      }
      if (!(file instanceof File))
        return c.json({ error: 'El campo file es requerido y debe ser un archivo' }, 400);
      if (!isAllowedImageType(file.type))
        return c.json({ error: `Solo se aceptan imágenes ${ALLOWED_LIST}` }, 400);
      if (file.size > IMAGE_MAX_BYTES) return c.json({ error: IMAGE_TOO_LARGE }, 400);

      const buffer = Buffer.from(await file.arrayBuffer());
      if (sniffImageType(buffer) !== file.type)
        return c.json({ error: 'El contenido del archivo no coincide con su tipo' }, 400);

      const existing = await db.query.faculties.findFirst({ where: eq(faculties.id, id) });
      if (!existing) return c.json({ error: 'Facultad no encontrada' }, 404);

      const key = `public/faculties/${id}/${opts.dir}${crypto.randomUUID()}.${ALLOWED_IMAGE_TYPES[file.type]}`;
      await storage.uploadFile(key, buffer, file.type);

      const [faculty] = await db
        .update(faculties)
        .set({ [opts.column]: storage.getPublicUrl(key) })
        .where(eq(faculties.id, id))
        .returning();
      if (!faculty) {
        // La borraron entre el findFirst y el update: no dejar el archivo huérfano.
        await storage.deleteFile(key).catch(() => {});
        return c.json({ error: 'Facultad no encontrada' }, 404);
      }

      await deletePreviousImage(existing[opts.column]);
      return c.json(faculty);
    },
  );
}

registerImageUpload({
  path: 'image',
  column: 'imageUrl',
  dir: '',
  summary: 'Subir imagen de la facultad',
  replaces: 'la imagen anterior y la borra',
});

registerImageUpload({
  path: 'logo',
  column: 'logoUrl',
  dir: 'logo/',
  summary: 'Subir logo de la facultad',
  replaces: 'el logo anterior y lo borra',
});

/**
 * Borra de R2 la imagen reemplazada, solo si es nuestra (vive bajo la URL
 * pública del bucket). Best-effort: si falla queda un archivo huérfano, pero la
 * facultad ya apunta a la imagen nueva y el request no tiene por qué fallar.
 */
async function deletePreviousImage(imageUrl: string | null) {
  const prefix = storage.getPublicUrl('');
  if (!imageUrl?.startsWith(prefix)) return;
  try {
    await storage.deleteFile(imageUrl.slice(prefix.length));
  } catch (err) {
    console.error('[faculties] no se pudo borrar la imagen anterior de R2', err);
  }
}

// DELETE /:id — eliminar (bloquea si tiene carreras)
app.delete(
  '/:id',
  describeRoute({
    tags: ['Admin'],
    summary: 'Eliminar facultad',
    security: bearerAuth,
    responses: { 204: { description: 'Eliminada' }, ...errors(401, 403, 404, 409) },
    description: 'Falla con 409 si tiene carreras o secciones de links.',
  }),
  ...adminGuard,
  async (c) => {
    const id = c.req.param('id');
    const [[{ count }], [{ count: sectionCount }]] = await Promise.all([
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(careers)
        .where(eq(careers.facultyId, id)),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(facultyLinkSections)
        .where(eq(facultyLinkSections.facultyId, id)),
    ]);
    if (count > 0) {
      return c.json({ error: 'No se puede eliminar una facultad con carreras asociadas' }, 409);
    }
    if (sectionCount > 0) {
      return c.json({ error: 'No se puede eliminar una facultad con secciones de links' }, 409);
    }
    const [faculty] = await db.delete(faculties).where(eq(faculties.id, id)).returning();
    if (!faculty) return c.json({ error: 'Facultad no encontrada' }, 404);
    return new Response(null, { status: 204 });
  },
);

export default app;

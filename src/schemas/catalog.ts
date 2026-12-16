/**
 * University → Faculty → Career → CareerPlan
 *
 * ⚠️ Estas rutas devuelven la fila cruda de drizzle (`db.query.X.findMany()`
 * sin `.map()`), así que la respuesta incluye TODAS las columnas de la tabla.
 * Por eso `shortName` está acá aunque `src/types/index.ts` no lo listaba.
 */
import { z } from 'zod/v4';
import { IsoDateTime } from './common';

export const UniversitySchema = z
  .object({
    id: z.string(),
    name: z.string(),
    shortName: z.string().nullable().describe('Nombre corto, ej: "UNICEN"'),
    slug: z.string().describe('Auto-generado desde name, único'),
    createdAt: IsoDateTime,
  })
  .meta({ id: 'University' });

export const FacultySchema = z
  .object({
    id: z.string(),
    universityId: z.string(),
    name: z.string(),
    shortName: z.string().nullable().describe('Ej: "FACET"'),
    slug: z.string().describe('Único dentro de su universidad'),
    imageUrl: z
      .string()
      .nullable()
      .describe(
        'Foto de fondo del hero, URL pública en R2. Se sube con POST /admin/faculties/{id}/image',
      ),
    logoUrl: z
      .string()
      .nullable()
      .describe(
        'Logo para el círculo del hero y el chip del header, URL pública en R2. Se sube con POST /admin/faculties/{id}/logo',
      ),
    description: z.string().nullable().describe('Texto libre, editable desde el panel admin'),
    createdAt: IsoDateTime,
  })
  .meta({ id: 'Faculty' });

export const CareerSchema = z
  .object({
    id: z.string(),
    facultyId: z.string(),
    name: z.string(),
    shortName: z.string().nullable(),
    slug: z.string().describe('Único dentro de su facultad'),
    createdAt: IsoDateTime,
  })
  .meta({ id: 'Career' });

export const CareerPlanSchema = z
  .object({
    id: z.string(),
    careerId: z.string(),
    name: z.string().describe('Ej: "Plan 2023"'),
    year: z.number().int().describe('Año del plan'),
    createdAt: IsoDateTime,
  })
  .meta({ id: 'CareerPlan' });

export const FacultyLinkSchema = z
  .object({
    id: z.string(),
    sectionId: z.string(),
    label: z.string().describe('Texto visible del link'),
    url: z.string().describe('Siempre http o https: la API rechaza otros esquemas'),
    createdAt: IsoDateTime,
  })
  .meta({ id: 'FacultyLink' });

export const FacultyLinkSectionSchema = z
  .object({
    id: z.string(),
    facultyId: z.string(),
    name: z.string().describe('Ej: "Trámites"'),
    createdAt: IsoDateTime,
  })
  .meta({ id: 'FacultyLinkSection' });

/**
 * `GET /faculties/{id}/links`: secciones en orden de creación, cada una con sus
 * links en orden de creación. No pagina; una facultad sin secciones da `[]`.
 */
export const FacultyLinkSectionListSchema = z
  .object({
    data: z.array(FacultyLinkSectionSchema.extend({ links: z.array(FacultyLinkSchema) })),
  })
  .meta({ id: 'FacultyLinkSectionList' });

/**
 * ⚠️ Dos rutas públicas NO paginan: devuelven `{ data: [...] }` a secas, sin
 * `total` ni `totalPages`. Sus equivalentes bajo `/admin/*` sí paginan.
 * Es una excepción real del contrato, no un descuido: se documenta como es.
 */
export const CareerListSchema = z
  .object({ data: z.array(CareerSchema) })
  .meta({ id: 'CareerList' });

export const CareerPlanListSchema = z
  .object({ data: z.array(CareerPlanSchema) })
  .meta({ id: 'CareerPlanList' });

export type University = z.infer<typeof UniversitySchema>;
export type Faculty = z.infer<typeof FacultySchema>;
export type Career = z.infer<typeof CareerSchema>;
export type CareerPlan = z.infer<typeof CareerPlanSchema>;
export type FacultyLink = z.infer<typeof FacultyLinkSchema>;
export type FacultyLinkSection = z.infer<typeof FacultyLinkSectionSchema>;

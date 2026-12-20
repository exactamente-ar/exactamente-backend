import { z } from 'zod';

/**
 * Slug explícito al crear facultades y carreras. Si no viene, se sigue
 * generando con `slugify(name)`. Mismo largo que la columna.
 */
export const slugInput = z
  .string()
  .max(100)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'El slug tiene que ser kebab-case en minúsculas');

/** `shortName` al crear: opcional, pero si viene no puede ser vacío. */
export const shortNameCreateInput = z.string().trim().min(1).max(50);

/**
 * `shortName` al editar: `null` lo borra. Cadena vacía o solo espacios cuenta
 * igual que `null`, como `description` en facultades.
 */
export const shortNameUpdateInput = z
  .string()
  .trim()
  .max(50)
  .nullable()
  .transform((s) => (s === '' ? null : s));

/** Código SQLSTATE de Postgres para una violación de UNIQUE o de PRIMARY KEY. */
const UNIQUE_VIOLATION = '23505';

function hasCode(err: unknown, code: string): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === code;
}

/**
 * `true` si el error es una violación de UNIQUE. `pg` lo tira con `code`
 * directo; versiones más nuevas de drizzle lo envuelven y lo dejan en `cause`,
 * así que se miran los dos para que el 409 no se convierta en 500 al actualizar.
 */
export function isUniqueViolation(err: unknown): boolean {
  if (hasCode(err, UNIQUE_VIOLATION)) return true;
  return err instanceof Error && hasCode(err.cause, UNIQUE_VIOLATION);
}

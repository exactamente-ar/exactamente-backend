import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import journal from '../db/migrations/meta/_journal.json';

const MIGRATIONS = join(import.meta.dir, '../db/migrations');
const TAG = '0015_add_roadmap_plan_tables';
const NEW_TABLES = ['plan_prerequisites', 'plan_roadmap_settings'];

// Se auto-aplica en producción al arrancar: tiene que ser solo aditiva.
describe(`migración ${TAG}`, () => {
  test('crea las dos tablas del roadmap y no toca las existentes', async () => {
    const sql = await Bun.file(join(MIGRATIONS, `${TAG}.sql`)).text();
    const statements = sql.split('--> statement-breakpoint').map((s) => s.trim());

    const created = statements.flatMap((s) => s.match(/^CREATE TABLE "(\w+)"/)?.[1] ?? []);
    expect(created.sort()).toEqual(NEW_TABLES);

    for (const statement of statements) {
      const target = statement.match(/^(?:CREATE TABLE|ALTER TABLE) "(\w+)"/)?.[1];
      expect(NEW_TABLES).toContain(target as string);
    }
  });

  // drizzle solo aplica lo que tenga `when` posterior a lo último aplicado.
  test('está al final del journal, con `when` creciente', () => {
    const [previous, last] = journal.entries.slice(-2);
    expect(last.tag).toBe(TAG);
    expect(last.idx).toBe(previous.idx + 1);
    expect(last.when).toBeGreaterThan(previous.when);
  });
});

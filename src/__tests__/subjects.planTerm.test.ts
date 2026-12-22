import { describe, it, expect, mock, beforeEach } from 'bun:test';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

/**
 * A subject shared between careers can sit in a different year/term in each plan.
 * With `careerId`, `year` and `quadmester` must filter on that career's plan
 * (`career_subjects`), not on the subject's own columns.
 *
 * There is no database here, so the test renders the WHERE clauses sent to it.
 */

let planWhere: SQL | undefined;
let subjectsWhere: SQL | undefined;
let planRows: { subjectId: string }[];

mock.module('@/db', () => ({
  db: {
    query: {
      subjects: {
        findMany: mock(async (args: { where?: SQL }) => {
          subjectsWhere = args.where;
          return [];
        }),
      },
    },
    select: mock((fields: Record<string, unknown>) => ({
      from: () => ({
        where: (where: SQL) => {
          if ('subjectId' in fields) {
            planWhere = where;
            return Promise.resolve(planRows);
          }
          return Promise.resolve([{ count: 0 }]);
        },
      }),
    })),
  },
}));

const { default: app } = await import('@/app');

const toSql = (where: SQL | undefined) => (where ? new PgDialect().sqlToQuery(where).sql : '');

const list = (query: string) => app.request(`/api/v1/subjects?${query}`);

beforeEach(() => {
  planWhere = undefined;
  subjectsWhere = undefined;
  planRows = [{ subjectId: 'sub-1' }];
});

describe('GET /subjects year and quadmester filters', () => {
  it('filters on the career plan when careerId is given', async () => {
    const res = await list('careerId=car-1&year=2&quadmester=1');

    expect(res.status).toBe(200);
    expect(toSql(planWhere)).toContain('"career_subjects"."year"');
    expect(toSql(planWhere)).toContain('"career_subjects"."quadmester"');
    expect(toSql(subjectsWhere)).not.toContain('"subjects"."year"');
    expect(toSql(subjectsWhere)).not.toContain('"subjects"."quadmester"');
  });

  it('filters on the subject when there is no careerId', async () => {
    await list('year=2&quadmester=1');

    expect(toSql(subjectsWhere)).toContain('"subjects"."year"');
    expect(toSql(subjectsWhere)).toContain('"subjects"."quadmester"');
  });

  it('returns an empty page when no subject of the plan matches', async () => {
    planRows = [];

    const res = await list('careerId=car-1&quadmester=2');

    expect(res.status).toBe(200);
    expect(((await res.json()) as { data: unknown[] }).data).toEqual([]);
  });
});

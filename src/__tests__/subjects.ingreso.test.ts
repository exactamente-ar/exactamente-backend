import { describe, it, expect, mock, beforeEach } from 'bun:test';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { careerSubjects, subjects } from '@/db/schema';

/**
 * Ingreso subjects: `year` 0 and no `quadmester`, both on the subject and on
 * every plan that includes it.
 *
 * There is no database here, so the test checks what each handler sends to it.
 */

type Write = { table: unknown; values: Record<string, unknown> };

let current: { id: string; year: number } | undefined;
let inserted: Record<string, unknown> | Record<string, unknown>[] | undefined;
let writes: Write[];
let finals: number;
let subjectsWhere: SQL | undefined;
let planWhere: SQL | undefined;
let knownSubjects: { id: string; facultyId: string; year: number }[];

const row = (values: Record<string, unknown>) => ({
  id: 'sub-1',
  facultyId: 'fac-1',
  title: 'Matemática',
  slug: 'matematica',
  description: '',
  urlMoodle: '',
  urlPrograma: '',
  createdAt: new Date(),
  updatedAt: new Date(),
  ...values,
});

const update = mock((table: unknown) => ({
  set: (values: Record<string, unknown>) => {
    writes.push({ table, values });
    return { where: () => ({ returning: async () => [row(values)] }) };
  },
}));

mock.module('@/db', () => ({
  db: {
    query: {
      users: { findFirst: mock(async () => ({ role: 'admin', tokenVersion: 0 })) },
      careerPlans: {
        findFirst: mock(async () => ({
          id: 'plan-1',
          careerId: 'car-1',
          career: { facultyId: 'fac-1' },
        })),
      },
      subjects: {
        findFirst: mock(async () => current),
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
            return Promise.resolve([{ subjectId: 'sub-1' }]);
          }
          if ('facultyId' in fields) return Promise.resolve(knownSubjects);
          return Promise.resolve([{ count: finals }]);
        },
      }),
    })),
    insert: mock(() => ({
      values: (values: Record<string, unknown> | Record<string, unknown>[]) => {
        inserted = values;
        return {
          returning: async () => [row(values as Record<string, unknown>)],
          onConflictDoUpdate: async () => {},
        };
      },
    })),
    update,
    transaction: mock(async (run: (tx: unknown) => unknown) => run({ update })),
  },
}));

const { default: app } = await import('@/app');
const { signToken } = await import('@/services/auth.service');

async function admin(method: string, path: string, body: unknown) {
  const token = await signToken({ sub: 'u1', role: 'admin', facultyId: null, tokenVersion: 0 });
  return app.request(`/api/v1/admin${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
}

const create = (year: number, quadmester: number | null) =>
  admin('POST', '/subjects', { facultyId: 'fac-1', title: 'Matemática', year, quadmester });
const patch = (body: unknown) => admin('PATCH', '/subjects/sub-1', body);
const assign = (year: number, quadmester: number | null) =>
  admin('PUT', '/career-plans/plan-1/subjects', {
    items: [{ subjectId: 'sub-1', year, quadmester }],
  });

const render = (where: SQL | undefined) =>
  where ? new PgDialect().sqlToQuery(where) : { sql: '', params: [] };

beforeEach(() => {
  current = { id: 'sub-1', year: 1 };
  inserted = undefined;
  writes = [];
  finals = 0;
  subjectsWhere = undefined;
  planWhere = undefined;
  knownSubjects = [{ id: 'sub-1', facultyId: 'fac-1', year: 1 }];
});

describe('creating an ingreso subject', () => {
  it('accepts year 0', async () => {
    const res = await create(0, null);
    expect(res.status).toBe(201);
    expect(inserted).toMatchObject({ year: 0, quadmester: null });
  });

  it('rejects year 0 with a quadmester', async () => {
    expect((await create(0, 1)).status).toBe(400);
    expect(inserted).toBeUndefined();
  });
});

describe('updating a subject', () => {
  it('moves every plan to ingreso along with the subject', async () => {
    const res = await patch({ year: 0 });
    expect(res.status).toBe(200);
    expect(writes.find((w) => w.table === subjects)?.values).toMatchObject({
      year: 0,
      quadmester: null,
    });
    expect(writes.find((w) => w.table === careerSubjects)?.values).toEqual({
      year: 0,
      quadmester: null,
    });
  });

  it('moves every plan out of ingreso along with the subject', async () => {
    current = { id: 'sub-1', year: 0 };
    expect((await patch({ year: 2 })).status).toBe(200);
    expect(writes.find((w) => w.table === careerSubjects)?.values).toEqual({ year: 2 });
  });

  it('leaves plans alone when the change does not involve ingreso', async () => {
    expect((await patch({ year: 2 })).status).toBe(200);
    expect(writes.map((w) => w.table)).toEqual([subjects]);
  });

  it('refuses to turn a subject with finals into ingreso', async () => {
    finals = 1;
    expect((await patch({ year: 0 })).status).toBe(409);
    expect(writes).toEqual([]);
  });

  it('rejects a quadmester on an ingreso subject', async () => {
    current = { id: 'sub-1', year: 0 };
    expect((await patch({ quadmester: 2 })).status).toBe(400);
    expect(writes).toEqual([]);
  });

  it('returns 404 for an unknown subject', async () => {
    current = undefined;
    expect((await patch({ year: 0 })).status).toBe(404);
    expect(writes).toEqual([]);
  });
});

describe('assigning subjects to a plan', () => {
  it('accepts an ingreso subject as year 0', async () => {
    knownSubjects = [{ id: 'sub-1', facultyId: 'fac-1', year: 0 }];
    expect((await assign(0, null)).status).toBe(200);
  });

  it.each([
    ['an ingreso subject in another year', 0, 1, null],
    ['a regular subject as year 0', 1, 0, null],
    ['an ingreso assignment with a quadmester', 0, 0, 1],
  ])('rejects %s', async (_, subjectYear, year, quadmester) => {
    knownSubjects = [{ id: 'sub-1', facultyId: 'fac-1', year: subjectYear }];
    expect((await assign(year, quadmester)).status).toBe(400);
    expect(inserted).toBeUndefined();
  });
});

describe('GET /subjects?year=0', () => {
  it('filters the career plan by year 0', async () => {
    const res = await app.request('/api/v1/subjects?careerId=car-1&year=0');
    expect(res.status).toBe(200);
    expect(render(planWhere).sql).toContain('"career_subjects"."year"');
    expect(render(planWhere).params).toContain(0);
  });

  it('filters subjects by year 0 without a career', async () => {
    await app.request('/api/v1/subjects?year=0');
    expect(render(subjectsWhere).params).toContain(0);
  });

  it('does not read an empty year as ingreso', async () => {
    await app.request('/api/v1/subjects?year=');
    expect(render(subjectsWhere).sql).not.toContain('"subjects"."year"');
  });
});

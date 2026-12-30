import { describe, it, expect, mock, beforeEach } from 'bun:test';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import * as schema from '@/db/schema';

/**
 * `POST /admin/roadmap/plans/:planId/import`. La suite no tiene base: se mockea
 * y se prueba qué devuelve el endpoint y qué escrituras le pide a la
 * transacción.
 */

type Location = { subjectId: string; year: number; quadmester: number | null };

let planExists: boolean;
let locations: Location[];
let currentPrerequisites: object[];
let currentSettings: object[];
let writes: { op: 'delete' | 'insert' | 'upsert'; table: unknown; values?: unknown }[];
let deletedParams: unknown[];

mock.module('@/db', () => {
  const rowsOf = (table: unknown): object[] => {
    if (table === schema.careerPlans) return planExists ? [{ id: 'plan-1' }] : [];
    if (table === schema.careerSubjects) return locations;
    if (table === schema.planPrerequisites) return currentPrerequisites;
    if (table === schema.planRoadmapSettings) return currentSettings;
    throw new Error('tabla inesperada');
  };
  const tx = {
    select: () => ({
      from: (table: unknown) => ({
        where: () =>
          Object.assign(Promise.resolve(rowsOf(table)), { for: async () => rowsOf(table) }),
      }),
    }),
    delete: (table: unknown) => ({
      where: async (condition: SQL) => {
        writes.push({ op: 'delete', table });
        deletedParams = new PgDialect().sqlToQuery(condition).params;
      },
    }),
    insert: (table: unknown) => ({
      values: (values: unknown) =>
        Object.assign(
          {
            onConflictDoUpdate: async () => {
              writes.push({ op: 'upsert', table, values });
            },
          },
          {
            then: (resolve: (v: unknown) => void) => {
              writes.push({ op: 'insert', table, values });
              resolve(undefined);
            },
          },
        ),
    }),
  };
  return {
    db: {
      query: {
        users: { findFirst: mock(async () => ({ role: 'admin', tokenVersion: 0 })) },
      },
      transaction: mock(async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
    },
  };
});

const { default: app } = await import('@/app');
const { signToken } = await import('@/services/auth.service');

const row = (subject: string, requires: string, extra: object = {}) => ({
  subject,
  requires,
  appliesTo: 'cursar',
  kind: 'cursada',
  source: 'https://exa.unicen.edu.ar/sistemas/',
  ...extra,
});

function planFile(overrides: object = {}) {
  return {
    planId: 'plan-1',
    completeness: 'complete',
    rendirConfirmed: false,
    subjects: [
      { code: 'A', subjectId: 'sub-a' },
      { code: 'B', subjectId: 'sub-b' },
      { code: 'C', subjectId: 'sub-c' },
    ],
    prerequisites: [row('B', 'A'), row('C', 'B')],
    blockRules: [{ type: 'porcentaje_cursadas', subject: 'C', pct: 60, source: 'pdf p. 3' }],
    ...overrides,
  };
}

const stored = (subjectId: string, requiredSubjectId: string, extra: object = {}) => ({
  planId: 'plan-1',
  subjectId,
  requiredSubjectId,
  appliesTo: 'cursar',
  kind: 'cursada',
  ...extra,
});

async function post(
  body: unknown,
  { query = '?dryRun=true', role = 'admin' as 'user' | 'admin' | null } = {},
) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (role) {
    const token = await signToken({ sub: 'u1', role, facultyId: null, tokenVersion: 0 });
    headers.Authorization = `Bearer ${token}`;
  }
  return app.request(`/api/v1/admin/roadmap/plans/plan-1/import${query}`, {
    method: 'POST',
    headers,
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

const errorOf = async (res: Response) => ((await res.json()) as { error: string }).error;

beforeEach(() => {
  planExists = true;
  locations = [
    { subjectId: 'sub-a', year: 1, quadmester: 1 },
    { subjectId: 'sub-b', year: 1, quadmester: 2 },
    { subjectId: 'sub-c', year: 2, quadmester: null },
  ];
  currentPrerequisites = [];
  currentSettings = [];
  writes = [];
  deletedParams = [];
});

describe('import de plan: dry-run', () => {
  it('devuelve lo nuevo, traducido a subjectId, sin escribir nada', async () => {
    const res = await post(planFile());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      dryRun: true,
      prerequisites: {
        added: [
          { subjectId: 'sub-b', requiredSubjectId: 'sub-a', appliesTo: 'cursar', kind: 'cursada' },
          { subjectId: 'sub-c', requiredSubjectId: 'sub-b', appliesTo: 'cursar', kind: 'cursada' },
        ],
        modified: [],
        removed: [],
      },
      blockRules: {
        added: [{ type: 'porcentaje_cursadas', subjectId: 'sub-c', pct: 60 }],
        modified: [],
        removed: [],
      },
      settings: { previous: null, next: { completeness: 'complete', rendirConfirmed: false } },
      warnings: ['Año 1: 2 materias', 'Año 2: 1 materia'],
    });
    expect(writes).toEqual([]);
  });

  it('distingue correlativas y reglas modificadas y eliminadas', async () => {
    currentPrerequisites = [stored('sub-b', 'sub-a', { kind: 'final' }), stored('sub-c', 'sub-a')];
    currentSettings = [
      {
        planId: 'plan-1',
        completeness: 'partial',
        rendirConfirmed: false,
        blockRules: [
          { type: 'porcentaje_cursadas', subjectId: 'sub-c', pct: 50 },
          { type: 'finales_previos', offset: 10 },
        ],
      },
    ];
    const body = (await (await post(planFile())).json()) as Record<string, never>;
    expect(body.prerequisites).toEqual({
      added: [
        { subjectId: 'sub-c', requiredSubjectId: 'sub-b', appliesTo: 'cursar', kind: 'cursada' },
      ],
      modified: [
        {
          subjectId: 'sub-b',
          requiredSubjectId: 'sub-a',
          appliesTo: 'cursar',
          kind: 'cursada',
          previousKind: 'final',
        },
      ],
      removed: [
        { subjectId: 'sub-c', requiredSubjectId: 'sub-a', appliesTo: 'cursar', kind: 'cursada' },
      ],
    } as never);
    expect(body.blockRules).toEqual({
      added: [],
      modified: [{ type: 'porcentaje_cursadas', subjectId: 'sub-c', pct: 60, previousPct: 50 }],
      removed: [{ type: 'finales_previos', offset: 10 }],
    } as never);
    expect(body.settings).toEqual({
      previous: { completeness: 'partial', rendirConfirmed: false },
      next: { completeness: 'complete', rendirConfirmed: false },
    } as never);
  });

  it('muestra el offset anterior de una regla modificada', async () => {
    currentSettings = [
      {
        planId: 'plan-1',
        completeness: 'complete',
        rendirConfirmed: false,
        blockRules: [{ type: 'finales_previos', offset: 10 }],
      },
    ];
    const blockRules = [{ type: 'finales_previos', offset: 5, source: 'pdf p. 3' }];
    const body = await (await post(planFile({ blockRules }))).json();
    expect(body).toMatchObject({
      blockRules: { modified: [{ type: 'finales_previos', offset: 5, previousOffset: 10 }] },
    });
  });

  it('reimportar lo mismo no reporta cambios', async () => {
    currentPrerequisites = [stored('sub-b', 'sub-a'), stored('sub-c', 'sub-b')];
    currentSettings = [
      {
        planId: 'plan-1',
        completeness: 'complete',
        rendirConfirmed: false,
        blockRules: [{ type: 'porcentaje_cursadas', subjectId: 'sub-c', pct: 60 }],
      },
    ];
    const body = await (await post(planFile())).json();
    const none = { added: [], modified: [], removed: [] };
    expect(body).toMatchObject({ prerequisites: none, blockRules: none });
  });
});

describe('import de plan: escritura', () => {
  it('reemplaza solo las filas de este plan', async () => {
    const res = await post(planFile(), { query: '?dryRun=false' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ dryRun: false });
    expect(writes.map((w) => [w.op, w.table])).toEqual([
      ['delete', schema.planPrerequisites],
      ['insert', schema.planPrerequisites],
      ['upsert', schema.planRoadmapSettings],
    ]);
    expect(deletedParams).toEqual(['plan-1']);
    expect(writes[1].values).toEqual([stored('sub-b', 'sub-a'), stored('sub-c', 'sub-b')]);
  });

  it('un plan sin correlativas borra las anteriores y no inserta', async () => {
    const res = await post(planFile({ prerequisites: [] }), { query: '?dryRun=false' });
    expect(res.status).toBe(200);
    expect(writes.map((w) => w.op)).toEqual(['delete', 'upsert']);
  });
});

describe.each(['?dryRun=true', '?dryRun=false'])('import de plan: rechazos (%s)', (query) => {
  const rejects = async (body: unknown, status: number, ...fragments: string[]) => {
    const res = await post(body, { query });
    expect(res.status).toBe(status);
    const error = await errorOf(res);
    for (const fragment of fragments) expect(error).toContain(fragment);
    expect(writes).toEqual([]);
  };

  it('correlativa hacia un cuatrimestre posterior', async () => {
    await rejects(planFile({ prerequisites: [row('A', 'B')] }), 400, 'posterior', 'A', 'B');
  });

  it('correlativa hacia un año posterior', async () => {
    await rejects(planFile({ prerequisites: [row('B', 'C')] }), 400, 'posterior', 'B', 'C');
  });

  it('materia que no está en el plan', async () => {
    locations = locations.slice(0, 2);
    await rejects(planFile(), 400, 'no está', 'C', 'sub-c');
  });

  it('plan inexistente', async () => {
    planExists = false;
    await rejects(planFile(), 404, 'Plan no encontrado');
  });

  it('archivo de otro plan', async () => {
    await rejects(planFile({ planId: 'plan-2' }), 400, 'plan-2');
  });

  it('archivo inválido', async () => {
    await rejects(planFile({ prerequisites: [row('A', 'A')] }), 400, 'Ciclo');
  });

  it('cuerpo que no es JSON', async () => {
    await rejects('{ roto', 400, 'JSON');
  });
});

describe('import de plan: acceso', () => {
  it('sin token responde 401', async () => {
    expect((await post(planFile(), { role: null })).status).toBe(401);
  });

  it('con rol user responde 403', async () => {
    expect((await post(planFile(), { role: 'user' })).status).toBe(403);
  });

  it.each(['', '?dryRun=si'])('exige dryRun explícito (%s)', async (query) => {
    const res = await post(planFile(), { query });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: expect.stringContaining('dryRun') });
    expect(writes).toEqual([]);
  });
});

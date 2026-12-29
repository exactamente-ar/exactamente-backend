import { describe, it, expect, mock, beforeEach } from 'bun:test';

/**
 * Asignar materias a un plan: `PUT /admin/career-plans/:id/subjects` hace
 * upsert en `career_subjects`, y `DELETE .../subjects/:subjectId` saca una.
 *
 * La suite no tiene base, así que se mockea: se prueba qué valida el handler y
 * qué le manda a la base. El ON CONFLICT real se verifica a mano contra Postgres.
 */

type Plan = { id: string; careerId: string; career: { facultyId: string } };
type SubjectRef = { id: string; facultyId: string };

let plan: Plan | undefined;
let knownSubjects: SubjectRef[];
let upsert: { values: Record<string, unknown>[]; config: Record<string, unknown> } | undefined;
let assigned: boolean;
let deleted: boolean;

const select = mock(() => ({
  from: () => ({ where: () => ({ for: async () => knownSubjects }) }),
}));
const insert = mock(() => ({
  values: (values: Record<string, unknown>[]) => ({
    onConflictDoUpdate: async (config: Record<string, unknown>) => {
      upsert = { values, config };
    },
  }),
}));

mock.module('@/db', () => ({
  db: {
    query: {
      // `requireRole` checks the token against the user row (role + tokenVersion).
      users: { findFirst: mock(async () => ({ role: 'admin', tokenVersion: 0 })) },
      careerPlans: { findFirst: mock(async () => plan) },
    },
    transaction: mock(async (run: (tx: unknown) => unknown) => run({ select, insert })),
    delete: mock(() => ({
      where: () => ({
        returning: async () => {
          if (!assigned) return [];
          deleted = true;
          return [{ planId: 'plan-1', subjectId: 'sub-1' }];
        },
      }),
    })),
  },
}));

const { default: app } = await import('@/app');
const { signToken } = await import('@/services/auth.service');

async function adminRequest(
  method: string,
  path: string,
  body?: unknown,
  role: 'user' | 'admin' | null = 'admin',
) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (role) {
    const token = await signToken({ sub: 'u1', role, facultyId: null, tokenVersion: 0 });
    headers.Authorization = `Bearer ${token}`;
  }
  return app.request(`/api/v1/admin/career-plans${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

const put = (body: unknown, role?: 'user' | 'admin' | null) =>
  adminRequest('PUT', '/plan-1/subjects', body, role);

beforeEach(() => {
  plan = { id: 'plan-1', careerId: 'car-1', career: { facultyId: 'fac-eco' } };
  knownSubjects = [
    { id: 'sub-1', facultyId: 'fac-eco' },
    { id: 'sub-2', facultyId: 'fac-eco' },
  ];
  upsert = undefined;
  assigned = true;
  deleted = false;
});

describe('PUT /admin/career-plans/:id/subjects', () => {
  it('devuelve 401 sin token y 403 con rol user', async () => {
    const body = { items: [{ subjectId: 'sub-1', year: 1, quadmester: 1 }] };
    expect((await put(body, null)).status).toBe(401);
    expect((await put(body, 'user')).status).toBe(403);
  });

  it('hace upsert de cada materia con la carrera del plan', async () => {
    const res = await put({
      items: [
        { subjectId: 'sub-1', year: 1, quadmester: 2 },
        { subjectId: 'sub-2', year: 6, quadmester: null },
      ],
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ upserted: 2 });
    expect(upsert?.values).toEqual([
      { careerId: 'car-1', planId: 'plan-1', subjectId: 'sub-1', year: 1, quadmester: 2 },
      { careerId: 'car-1', planId: 'plan-1', subjectId: 'sub-2', year: 6, quadmester: null },
    ]);
    // Al chocar con una asignación existente actualiza año y cuatrimestre.
    expect(Object.keys(upsert?.config.set as object).sort()).toEqual(['quadmester', 'year']);
  });

  it('devuelve 404 si el plan no existe', async () => {
    plan = undefined;
    const res = await put({ items: [{ subjectId: 'sub-1', year: 1, quadmester: 1 }] });
    expect(res.status).toBe(404);
    expect(upsert).toBeUndefined();
  });

  it('rechaza materias de otra facultad o inexistentes, y las lista', async () => {
    knownSubjects = [
      { id: 'sub-1', facultyId: 'fac-eco' },
      { id: 'sub-exa', facultyId: 'fac-exa' },
    ];
    const res = await put({
      items: [
        { subjectId: 'sub-1', year: 1, quadmester: 1 },
        { subjectId: 'sub-exa', year: 1, quadmester: 1 },
        { subjectId: 'sub-ghost', year: 1, quadmester: 1 },
      ],
    });
    expect(res.status).toBe(400);
    const { error } = (await res.json()) as { error: string };
    expect(error).toContain('sub-exa');
    expect(error).toContain('sub-ghost');
    expect(error).not.toContain('sub-1,');
    expect(upsert).toBeUndefined();
  });

  it.each([
    ['items vacío', { items: [] }],
    ['sin items', {}],
    [
      'más de 200 items',
      {
        items: Array.from({ length: 201 }, (_, i) => ({
          subjectId: `s${i}`,
          year: 1,
          quadmester: 1,
        })),
      },
    ],
    [
      'subjectId repetido',
      {
        items: [
          { subjectId: 'sub-1', year: 1, quadmester: 1 },
          { subjectId: 'sub-1', year: 2, quadmester: 1 },
        ],
      },
    ],
    ['year -1', { items: [{ subjectId: 'sub-1', year: -1, quadmester: 1 }] }],
    ['year 7', { items: [{ subjectId: 'sub-1', year: 7, quadmester: 1 }] }],
    ['quadmester 3', { items: [{ subjectId: 'sub-1', year: 1, quadmester: 3 }] }],
    ['sin quadmester', { items: [{ subjectId: 'sub-1', year: 1 }] }],
  ])('rechaza %s con 400', async (_, body) => {
    expect((await put(body)).status).toBe(400);
    expect(upsert).toBeUndefined();
  });
});

describe('DELETE /admin/career-plans/:id/subjects/:subjectId', () => {
  it('saca la materia del plan', async () => {
    const res = await adminRequest('DELETE', '/plan-1/subjects/sub-1');
    expect(res.status).toBe(204);
    expect(deleted).toBe(true);
  });

  it('devuelve 404 si la materia no estaba asignada', async () => {
    assigned = false;
    expect((await adminRequest('DELETE', '/plan-1/subjects/sub-9')).status).toBe(404);
  });

  it('devuelve 403 con rol user', async () => {
    expect((await adminRequest('DELETE', '/plan-1/subjects/sub-1', undefined, 'user')).status).toBe(
      403,
    );
  });
});

describe('CORS', () => {
  it('el preflight permite PUT, que usa el panel admin', async () => {
    const res = await app.request('/api/v1/admin/career-plans/plan-1/subjects', {
      method: 'OPTIONS',
      headers: {
        Origin: process.env.ADMIN_ORIGIN ?? '',
        'Access-Control-Request-Method': 'PUT',
      },
    });
    expect(res.headers.get('Access-Control-Allow-Methods')).toContain('PUT');
  });
});

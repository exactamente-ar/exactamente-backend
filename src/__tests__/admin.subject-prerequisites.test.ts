import { describe, it, expect, mock, beforeEach } from 'bun:test';
import * as schema from '@/db/schema';

/**
 * Correlativas: `PUT /admin/subjects/:id/prerequisites` reemplaza el conjunto
 * completo de materias requeridas, en una transacción.
 *
 * La suite no tiene base, así que se mockea: se prueba qué valida el handler y
 * qué operaciones le pide a la transacción.
 */

type SubjectRef = { id: string; facultyId: string };

let subject: SubjectRef | undefined;
let knownSubjects: SubjectRef[];
/** Filas de `subject_prerequisites` donde alguna requerida ya pide a esta materia. */
let reverseEdges: { subjectId: string }[];
let ops: { op: 'delete' | 'insert'; values?: unknown }[];
let transactions: number;

mock.module('@/db', () => {
  const tx = {
    delete: () => ({
      where: async () => {
        ops.push({ op: 'delete' });
      },
    }),
    insert: () => ({
      values: async (values: unknown) => {
        ops.push({ op: 'insert', values });
      },
    }),
  };
  return {
    db: {
      query: {
        // `requireRole` checks the token against the user row (role + tokenVersion).
        users: { findFirst: mock(async () => ({ role: 'admin', tokenVersion: 0 })) },
        subjects: { findFirst: mock(async () => subject) },
      },
      select: mock(() => ({
        from: (table: unknown) => ({
          where: async () => (table === schema.subjectPrerequisites ? reverseEdges : knownSubjects),
        }),
      })),
      transaction: mock(async (fn: (t: typeof tx) => Promise<unknown>) => {
        transactions++;
        return fn(tx);
      }),
    },
  };
});

const { default: app } = await import('@/app');
const { signToken } = await import('@/services/auth.service');

async function put(body: unknown, id = 'sub-a', role: 'user' | 'admin' = 'admin') {
  const token = await signToken({ sub: 'u1', role, facultyId: null, tokenVersion: 0 });
  return app.request(`/api/v1/admin/subjects/${id}/prerequisites`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  subject = { id: 'sub-a', facultyId: 'fac-eco' };
  knownSubjects = [
    { id: 'sub-b', facultyId: 'fac-eco' },
    { id: 'sub-c', facultyId: 'fac-eco' },
  ];
  reverseEdges = [];
  ops = [];
  transactions = 0;
});

describe('PUT /admin/subjects/:id/prerequisites', () => {
  it('reemplaza el conjunto: borra las anteriores e inserta las nuevas, en una transacción', async () => {
    const res = await put({ requiredIds: ['sub-b', 'sub-c'] });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ subjectId: 'sub-a', requiredIds: ['sub-b', 'sub-c'] });
    expect(transactions).toBe(1);
    expect(ops).toEqual([
      { op: 'delete' },
      {
        op: 'insert',
        values: [
          { subjectId: 'sub-a', requiredId: 'sub-b' },
          { subjectId: 'sub-a', requiredId: 'sub-c' },
        ],
      },
    ]);
  });

  it('una lista vacía deja la materia sin correlativas', async () => {
    const res = await put({ requiredIds: [] });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ subjectId: 'sub-a', requiredIds: [] });
    expect(ops).toEqual([{ op: 'delete' }]);
  });

  it('devuelve 404 si la materia no existe', async () => {
    subject = undefined;
    expect((await put({ requiredIds: ['sub-b'] })).status).toBe(404);
    expect(transactions).toBe(0);
  });

  it('rechaza que una materia sea correlativa de sí misma', async () => {
    const res = await put({ requiredIds: ['sub-b', 'sub-a'] });
    expect(res.status).toBe(400);
    expect(transactions).toBe(0);
  });

  it('rechaza materias de otra facultad o inexistentes, y las lista', async () => {
    knownSubjects = [
      { id: 'sub-b', facultyId: 'fac-eco' },
      { id: 'sub-exa', facultyId: 'fac-exa' },
    ];
    const res = await put({ requiredIds: ['sub-b', 'sub-exa', 'sub-ghost'] });
    expect(res.status).toBe(400);
    const { error } = (await res.json()) as { error: string };
    expect(error).toContain('sub-exa');
    expect(error).toContain('sub-ghost');
    expect(transactions).toBe(0);
  });

  it('rechaza un ciclo directo: B ya requiere a A', async () => {
    reverseEdges = [{ subjectId: 'sub-b' }];
    const res = await put({ requiredIds: ['sub-b', 'sub-c'] });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain('sub-b');
    expect(transactions).toBe(0);
  });

  it.each([
    ['sin requiredIds', {}],
    ['ids repetidos', { requiredIds: ['sub-b', 'sub-b'] }],
    ['más de 50', { requiredIds: Array.from({ length: 51 }, (_, i) => `s${i}`) }],
    ['un id vacío', { requiredIds: [''] }],
  ])('rechaza %s con 400', async (_, body) => {
    expect((await put(body)).status).toBe(400);
    expect(transactions).toBe(0);
  });

  it('devuelve 403 con rol user', async () => {
    expect((await put({ requiredIds: [] }, 'sub-a', 'user')).status).toBe(403);
  });
});

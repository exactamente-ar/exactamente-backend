import { describe, it, expect, mock, beforeEach } from 'bun:test';

/**
 * Cuatrimestre opcional: talleres y prácticas no tienen uno fijo, así que
 * `quadmester` acepta `null` además de 1 y 2.
 *
 * La suite no tiene base, así que se mockea: lo que se prueba es qué valida el
 * handler, qué le manda a la base y qué devuelve. Que el ORDER BY deje los
 * `null` al final lo resuelve Postgres y se verifica a mano.
 */

const T0 = new Date('2026-01-01T00:00:00.000Z');

type SubjectRow = {
  id: string;
  facultyId: string;
  title: string;
  slug: string;
  description: string;
  urlMoodle: string | null;
  urlPrograma: string | null;
  year: number;
  quadmester: number | null;
  createdAt: Date;
  updatedAt: Date;
};

const baseSubject = (): SubjectRow => ({
  id: 'sub-1',
  facultyId: 'fac-1',
  title: 'Taller de Práctica Profesional',
  slug: 'taller-de-practica-profesional',
  description: '',
  urlMoodle: '',
  urlPrograma: '',
  year: 5,
  quadmester: null,
  createdAt: T0,
  updatedAt: T0,
});

let subject: SubjectRow | undefined;
let inserted: Record<string, unknown> | undefined;
let lastSet: Record<string, unknown> | undefined;

const update = mock(() => ({
  set: (values: Record<string, unknown>) => {
    lastSet = values;
    return {
      where: () => ({
        returning: async () => (subject ? [{ ...subject, ...values }] : []),
      }),
    };
  },
}));
// The PATCH reads the current year under a row lock before writing.
const select = mock(() => ({
  from: () => ({ where: () => ({ for: async () => (subject ? [{ year: subject.year }] : []) }) }),
}));

mock.module('@/db', () => ({
  db: {
    transaction: mock(async (run: (tx: unknown) => unknown) => run({ select, update })),
    query: {
      // `requireRole` checks the token against the user row (role + tokenVersion).
      users: { findFirst: mock(async () => ({ role: 'admin', tokenVersion: 0 })) },
      subjects: {
        findFirst: mock(async () =>
          subject
            ? {
                ...subject,
                careerSubjects: [
                  {
                    careerId: 'car-1',
                    planId: 'plan-1',
                    year: 5,
                    quadmester: null,
                    career: {
                      name: 'Contador Público',
                      shortName: null,
                      facultyId: 'fac-1',
                      faculty: {
                        name: 'Ciencias Económicas',
                        shortName: 'Económicas',
                        universityId: 'uni-1',
                        university: { name: 'UNICEN', shortName: null },
                      },
                    },
                  },
                ],
              }
            : undefined,
        ),
      },
    },
    insert: mock(() => ({
      values: (values: Record<string, unknown>) => {
        inserted = values;
        return { returning: async () => [values] };
      },
    })),
    update,
  },
}));

const { default: app } = await import('@/app');
const { signToken } = await import('@/services/auth.service');

async function adminRequest(method: string, path: string, body?: unknown) {
  const token = await signToken({ sub: 'u1', role: 'admin', facultyId: null, tokenVersion: 0 });
  return app.request(`/api/v1/admin/subjects${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

const createBody = (overrides: Record<string, unknown> = {}) => ({
  facultyId: 'fac-1',
  title: 'Taller de Práctica Profesional',
  year: 5,
  quadmester: null,
  ...overrides,
});

beforeEach(() => {
  subject = baseSubject();
  inserted = undefined;
  lastSet = undefined;
});

describe('POST /admin/subjects — quadmester', () => {
  it('acepta null: materia sin cuatrimestre fijo', async () => {
    const res = await adminRequest('POST', '', createBody());
    expect(res.status).toBe(201);
    expect(inserted?.quadmester).toBeNull();
    expect(((await res.json()) as SubjectRow).quadmester).toBeNull();
  });

  it.each([1, 2])('sigue aceptando %d', async (quadmester) => {
    const res = await adminRequest('POST', '', createBody({ quadmester }));
    expect(res.status).toBe(201);
    expect(inserted?.quadmester).toBe(quadmester);
  });

  it('sigue siendo obligatorio: sin quadmester es 400', async () => {
    const body: Record<string, unknown> = createBody();
    delete body.quadmester;
    expect((await adminRequest('POST', '', body)).status).toBe(400);
    expect(inserted).toBeUndefined();
  });

  it.each([0, 3, 1.5])('rechaza %p', async (quadmester) => {
    expect((await adminRequest('POST', '', createBody({ quadmester }))).status).toBe(400);
  });
});

describe('PATCH /admin/subjects/:id — quadmester', () => {
  it('null borra el cuatrimestre', async () => {
    subject = { ...baseSubject(), quadmester: 1 };
    const res = await adminRequest('PATCH', '/sub-1', { quadmester: null });
    expect(res.status).toBe(200);
    expect(lastSet).toHaveProperty('quadmester', null);
    expect(((await res.json()) as SubjectRow).quadmester).toBeNull();
  });

  it('sigue aceptando 1 o 2', async () => {
    const res = await adminRequest('PATCH', '/sub-1', { quadmester: 2 });
    expect(res.status).toBe(200);
    expect(lastSet).toHaveProperty('quadmester', 2);
  });

  it('omitirlo no lo toca', async () => {
    const res = await adminRequest('PATCH', '/sub-1', { title: 'Taller' });
    expect(res.status).toBe(200);
    expect(lastSet).not.toHaveProperty('quadmester');
  });

  it('rechaza 3', async () => {
    expect((await adminRequest('PATCH', '/sub-1', { quadmester: 3 })).status).toBe(400);
  });
});

describe('GET /subjects/:id — quadmester null', () => {
  it('devuelve null en la materia y en careers[]', async () => {
    const res = await app.request('/api/v1/subjects/sub-1');
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      subject: { quadmester: number | null; careers: { quadmester: number | null }[] };
    };
    expect(body.subject.quadmester).toBeNull();
    expect(body.subject.careers[0].quadmester).toBeNull();
  });
});

describe('contrato: quadmester es nullable', () => {
  type Prop = { anyOf?: { type: string }[]; type?: string };
  it.each(['Subject', 'SubjectCareer', 'CareerPlanSubject', 'AdminSubject'])(
    '%s.quadmester admite null y sigue siendo requerido',
    async (name) => {
      const spec = (await (await app.request('/openapi.json')).json()) as {
        components: {
          schemas: Record<string, { required?: string[]; properties?: Record<string, Prop> }>;
        };
      };
      const schema = spec.components.schemas[name];
      expect(schema.required).toContain('quadmester');
      const types = schema.properties?.quadmester?.anyOf?.map((t) => t.type);
      expect(types).toEqual(['integer', 'null']);
    },
  );
});

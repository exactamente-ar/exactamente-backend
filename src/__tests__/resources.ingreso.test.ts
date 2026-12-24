import { describe, it, expect, mock, beforeEach } from 'bun:test';

/** Ingreso subjects (`year` 0) take `parcial` and `resumen`, never `final`. */

let subject: { id: string; title: string; year: number };
let resource: Record<string, unknown>;
let written: boolean;

mock.module('@/services/storage', () => ({
  storage: {
    uploadFile: mock(async () => {
      written = true;
    }),
    getPublicUrl: () => 'https://files.test/x.pdf',
  },
}));

const saved = (values: Record<string, unknown>) => ({
  returning: async () => {
    written = true;
    return [{ ...resource, ...values }];
  },
});

mock.module('@/db', () => ({
  db: {
    query: {
      users: { findFirst: mock(async () => ({ role: 'admin', tokenVersion: 0 })) },
      subjects: { findFirst: mock(async () => subject) },
      resources: { findFirst: mock(async () => resource) },
    },
    insert: mock(() => ({ values: saved })),
    update: mock(() => ({
      set: (values: Record<string, unknown>) => ({ where: () => saved(values) }),
    })),
  },
}));

const { default: app } = await import('@/app');
const { signToken } = await import('@/services/auth.service');

const authHeader = async () => ({
  Authorization: `Bearer ${await signToken({ sub: 'u1', role: 'admin', facultyId: null, tokenVersion: 0 })}`,
});

async function upload(path: string, type: string) {
  const form = new FormData();
  form.set('file', new File(['%PDF-1.4'], 'a.pdf', { type: 'application/pdf' }));
  form.set('subjectId', 'sub-1');
  form.set('type', type);
  if (type === 'parcial') form.set('subtype', 'parcial');
  return app.request(path, { method: 'POST', headers: await authHeader(), body: form });
}

const retype = async (type: string) =>
  app.request('/api/v1/admin/resources/res-1', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...(await authHeader()) },
    body: JSON.stringify({ type }),
  });

beforeEach(() => {
  subject = { id: 'sub-1', title: 'Matemática', year: 0 };
  const now = new Date();
  resource = {
    id: 'res-1',
    subjectId: 'sub-1',
    title: 'Parcial - Matemática',
    type: 'parcial',
    status: 'pending',
    createdAt: now,
    updatedAt: now,
  };
  written = false;
});

describe.each(['/api/v1/resources', '/api/v1/admin/resources'])('POST %s', (path) => {
  it('rejects a final on an ingreso subject before storing the file', async () => {
    expect((await upload(path, 'final')).status).toBe(400);
    expect(written).toBe(false);
  });

  it('accepts a parcial on an ingreso subject', async () => {
    expect((await upload(path, 'parcial')).status).toBe(201);
  });

  it('accepts a final on a regular subject', async () => {
    subject.year = 1;
    expect((await upload(path, 'final')).status).toBe(201);
  });
});

describe('PATCH /admin/resources/:id', () => {
  it('rejects turning a resource of an ingreso subject into a final', async () => {
    expect((await retype('final')).status).toBe(400);
    expect(written).toBe(false);
  });

  it('allows it on a regular subject', async () => {
    subject.year = 1;
    expect((await retype('final')).status).toBe(200);
  });
});

import { describe, it, expect, mock, beforeEach } from 'bun:test';
import * as schema from '@/db/schema';

/**
 * Secciones y links rápidos de la facultad (#22).
 *
 * La suite no tiene base, así que se mockea: lo que se prueba es el contrato de
 * los handlers — qué validan, qué le piden a la base y qué devuelven. El orden
 * por `createdAt` lo resuelve el SQL, que se verifica a mano contra Postgres.
 */

type LinkRow = { id: string; sectionId: string; label: string; url: string; createdAt: Date };
type SectionRow = { id: string; facultyId: string; name: string; createdAt: Date };
type SectionWithLinks = SectionRow & { links: LinkRow[] };

const T0 = new Date('2026-01-01T00:00:00.000Z');

const baseSection = (): SectionRow => ({
  id: 'sec-1',
  facultyId: 'fac-1',
  name: 'Trámites',
  createdAt: T0,
});

const baseLink = (): LinkRow => ({
  id: 'link-1',
  sectionId: 'sec-1',
  label: 'SIU Guaraní',
  url: 'https://guarani.example.edu.ar',
  createdAt: T0,
});

// Estado controlable del mock
let facultyExists: boolean;
let section: SectionRow | undefined;
let link: LinkRow | undefined;
let sectionsWithLinks: SectionWithLinks[];
let counts: { careers: number; sections: number; links: number };
let inserted: { table: unknown; values: Record<string, unknown> } | undefined;
let updated: { table: unknown; values: Record<string, unknown> } | undefined;
let deletedFrom: unknown[];

const rowFor = (table: unknown) =>
  table === schema.facultyLinkSections ? section : table === schema.facultyLinks ? link : undefined;

mock.module('@/db', () => ({
  db: {
    query: {
      // `requireRole` checks the token against the user row (role + tokenVersion).
      users: { findFirst: mock(async () => ({ role: 'admin', tokenVersion: 0 })) },
      faculties: {
        findFirst: mock(async () => (facultyExists ? { id: 'fac-1' } : undefined)),
      },
      facultyLinkSections: {
        findFirst: mock(async () => section),
        findMany: mock(async () => sectionsWithLinks),
      },
    },
    select: mock(() => ({
      from: (table: unknown) => ({
        where: async () => [
          {
            count:
              table === schema.careers
                ? counts.careers
                : table === schema.facultyLinkSections
                  ? counts.sections
                  : counts.links,
          },
        ],
      }),
    })),
    insert: mock((table: unknown) => ({
      values: (values: Record<string, unknown>) => {
        inserted = { table, values };
        return { returning: async () => [{ ...values, createdAt: T0 }] };
      },
    })),
    update: mock((table: unknown) => ({
      set: (values: Record<string, unknown>) => {
        updated = { table, values };
        return {
          where: () => ({
            returning: async () => {
              const row = rowFor(table);
              return row ? [{ ...row, ...values }] : [];
            },
          }),
        };
      },
    })),
    delete: mock((table: unknown) => ({
      where: () => ({
        returning: async () => {
          const row = table === schema.faculties ? { id: 'fac-1' } : rowFor(table);
          if (!row || (table === schema.faculties && !facultyExists)) return [];
          deletedFrom.push(table);
          return [row];
        },
      }),
    })),
  },
}));

const { default: app } = await import('@/app');
const { signToken } = await import('@/services/auth.service');

async function authHeader(role: 'user' | 'admin'): Promise<Record<string, string>> {
  return {
    Authorization: `Bearer ${await signToken({ sub: 'u1', role, facultyId: null, tokenVersion: 0 })}`,
  };
}

async function adminRequest(
  method: string,
  path: string,
  body?: unknown,
  role: 'user' | 'admin' | null = 'admin',
) {
  return app.request(`/api/v1/admin${path}`, {
    method,
    headers: {
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
      ...(role ? await authHeader(role) : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

beforeEach(() => {
  facultyExists = true;
  section = baseSection();
  link = baseLink();
  sectionsWithLinks = [];
  counts = { careers: 0, sections: 0, links: 0 };
  inserted = undefined;
  updated = undefined;
  deletedFrom = [];
});

// ─── Público ──────────────────────────────────────────────────────────────────

describe('GET /faculties/:id/links', () => {
  it('devuelve las secciones con sus links', async () => {
    sectionsWithLinks = [
      { ...baseSection(), links: [baseLink()] },
      { ...baseSection(), id: 'sec-2', name: 'Bienestar', links: [] },
    ];
    const res = await app.request('/api/v1/faculties/fac-1/links');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { name: string; links: unknown[] }[] };
    expect(body.data.map((s) => s.name)).toEqual(['Trámites', 'Bienestar']);
    expect(body.data[0].links[0]).toEqual({
      id: 'link-1',
      sectionId: 'sec-1',
      label: 'SIU Guaraní',
      url: 'https://guarani.example.edu.ar',
      createdAt: T0.toISOString(),
    });
    expect(body.data[1].links).toEqual([]);
  });

  it('pide las secciones de esa facultad, con sus links, en orden de creación', async () => {
    await app.request('/api/v1/faculties/fac-1/links');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { db } = (await import('@/db')) as any;
    const args = db.query.facultyLinkSections.findMany.mock.calls.at(-1)[0];
    expect(args.where).toBeDefined();
    expect(args.orderBy).toBeDefined();
    expect(args.with.links.orderBy).toBeDefined();
  });

  it('una facultad sin secciones devuelve una lista vacía', async () => {
    const res = await app.request('/api/v1/faculties/fac-1/links');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: [] });
  });

  it('devuelve 404 si la facultad no existe', async () => {
    facultyExists = false;
    const res = await app.request('/api/v1/faculties/nope/links');
    expect(res.status).toBe(404);
  });
});

// ─── Admin: auth ──────────────────────────────────────────────────────────────

describe('admin de links — auth', () => {
  it('devuelve 401 sin token', async () => {
    const res = await adminRequest('POST', '/faculties/fac-1/link-sections', { name: 'x' }, null);
    expect(res.status).toBe(401);
  });

  it('devuelve 403 con rol user', async () => {
    const res = await adminRequest('DELETE', '/faculty-links/link-1', undefined, 'user');
    expect(res.status).toBe(403);
  });
});

// ─── Admin: secciones ─────────────────────────────────────────────────────────

describe('POST /admin/faculties/:id/link-sections', () => {
  it('crea la sección en esa facultad', async () => {
    const res = await adminRequest('POST', '/faculties/fac-1/link-sections', {
      name: '  Trámites  ',
    });
    expect(res.status).toBe(201);
    expect(inserted?.table).toBe(schema.facultyLinkSections);
    expect(inserted?.values).toMatchObject({ facultyId: 'fac-1', name: 'Trámites' });
    const body = (await res.json()) as SectionRow;
    expect(body.name).toBe('Trámites');
    expect(body.id).toBeString();
  });

  it('rechaza un nombre vacío', async () => {
    const res = await adminRequest('POST', '/faculties/fac-1/link-sections', { name: '   ' });
    expect(res.status).toBe(400);
    expect(inserted).toBeUndefined();
  });

  it('devuelve 404 si la facultad no existe', async () => {
    facultyExists = false;
    const res = await adminRequest('POST', '/faculties/nope/link-sections', { name: 'x' });
    expect(res.status).toBe(404);
    expect(inserted).toBeUndefined();
  });
});

describe('PATCH /admin/faculty-link-sections/:id', () => {
  it('renombra la sección', async () => {
    const res = await adminRequest('PATCH', '/faculty-link-sections/sec-1', { name: 'Becas' });
    expect(res.status).toBe(200);
    expect(updated).toEqual({ table: schema.facultyLinkSections, values: { name: 'Becas' } });
    expect(((await res.json()) as SectionRow).name).toBe('Becas');
  });

  it('rechaza un nombre vacío', async () => {
    const res = await adminRequest('PATCH', '/faculty-link-sections/sec-1', { name: '' });
    expect(res.status).toBe(400);
  });

  it('devuelve 404 si la sección no existe', async () => {
    section = undefined;
    const res = await adminRequest('PATCH', '/faculty-link-sections/nope', { name: 'x' });
    expect(res.status).toBe(404);
  });
});

describe('DELETE /admin/faculty-link-sections/:id', () => {
  it('elimina una sección vacía', async () => {
    const res = await adminRequest('DELETE', '/faculty-link-sections/sec-1');
    expect(res.status).toBe(204);
    expect(deletedFrom).toEqual([schema.facultyLinkSections]);
  });

  it('devuelve 409 y no borra nada si la sección todavía tiene links', async () => {
    counts.links = 2;
    const res = await adminRequest('DELETE', '/faculty-link-sections/sec-1');
    expect(res.status).toBe(409);
    expect(deletedFrom).toEqual([]);
  });

  it('devuelve 404 si la sección no existe', async () => {
    section = undefined;
    const res = await adminRequest('DELETE', '/faculty-link-sections/nope');
    expect(res.status).toBe(404);
  });
});

// ─── Admin: links ─────────────────────────────────────────────────────────────

describe('POST /admin/faculty-link-sections/:id/links', () => {
  const create = (body: unknown, sectionId = 'sec-1') =>
    adminRequest('POST', `/faculty-link-sections/${sectionId}/links`, body);

  it('crea el link en esa sección', async () => {
    const res = await create({ label: 'Moodle', url: 'https://moodle.example.edu.ar' });
    expect(res.status).toBe(201);
    expect(inserted?.table).toBe(schema.facultyLinks);
    expect(inserted?.values).toMatchObject({
      sectionId: 'sec-1',
      label: 'Moodle',
      url: 'https://moodle.example.edu.ar',
    });
  });

  it('acepta http', async () => {
    expect((await create({ label: 'x', url: 'http://example.com' })).status).toBe(201);
  });

  it.each([
    'javascript:alert(1)',
    'ftp://example.com/file',
    'mailto:alguien@example.com',
    'data:text/html,hola',
    'no es una url',
  ])('rechaza %s', async (url) => {
    const res = await create({ label: 'x', url });
    expect(res.status).toBe(400);
    expect(inserted).toBeUndefined();
  });

  it('rechaza un label vacío', async () => {
    expect((await create({ label: ' ', url: 'https://example.com' })).status).toBe(400);
  });

  it('devuelve 404 si la sección no existe', async () => {
    section = undefined;
    const res = await create({ label: 'x', url: 'https://example.com' }, 'nope');
    expect(res.status).toBe(404);
    expect(inserted).toBeUndefined();
  });
});

describe('PATCH /admin/faculty-links/:id', () => {
  const patch = (body: unknown, id = 'link-1') =>
    adminRequest('PATCH', `/faculty-links/${id}`, body);

  it('edita label y url', async () => {
    const res = await patch({ label: 'Campus', url: 'https://campus.example.edu.ar' });
    expect(res.status).toBe(200);
    expect(updated).toEqual({
      table: schema.facultyLinks,
      values: { label: 'Campus', url: 'https://campus.example.edu.ar' },
    });
  });

  it('edita solo el label', async () => {
    const res = await patch({ label: 'Campus' });
    expect(res.status).toBe(200);
    expect(updated?.values).toEqual({ label: 'Campus' });
  });

  it('rechaza un body vacío', async () => {
    expect((await patch({})).status).toBe(400);
  });

  it('rechaza una url que no es http ni https', async () => {
    expect((await patch({ url: 'javascript:alert(1)' })).status).toBe(400);
    expect(updated).toBeUndefined();
  });

  it('devuelve 404 si el link no existe', async () => {
    link = undefined;
    expect((await patch({ label: 'x' }, 'nope')).status).toBe(404);
  });
});

describe('DELETE /admin/faculty-links/:id', () => {
  it('elimina el link', async () => {
    const res = await adminRequest('DELETE', '/faculty-links/link-1');
    expect(res.status).toBe(204);
    expect(deletedFrom).toEqual([schema.facultyLinks]);
  });

  it('devuelve 404 si el link no existe', async () => {
    link = undefined;
    expect((await adminRequest('DELETE', '/faculty-links/nope')).status).toBe(404);
  });
});

// ─── Eliminar facultad ────────────────────────────────────────────────────────

describe('DELETE /admin/faculties/:id con secciones de links', () => {
  it('devuelve 409 y no borra nada si la facultad tiene secciones', async () => {
    counts.sections = 1;
    const res = await adminRequest('DELETE', '/faculties/fac-1');
    expect(res.status).toBe(409);
    expect(deletedFrom).toEqual([]);
  });
});

// ─── Contrato ─────────────────────────────────────────────────────────────────

describe('contrato de los links de la facultad', () => {
  it('documenta los endpoints y nombra los schemas', async () => {
    const spec = (await (await app.request('/openapi.json')).json()) as {
      paths: Record<string, Record<string, unknown>>;
      components: { schemas: Record<string, unknown> };
    };
    expect(spec.paths['/api/v1/faculties/{id}/links']?.get).toBeDefined();
    expect(spec.paths['/api/v1/admin/faculties/{id}/link-sections']?.post).toBeDefined();
    expect(spec.paths['/api/v1/admin/faculty-link-sections/{id}']?.patch).toBeDefined();
    expect(spec.paths['/api/v1/admin/faculty-link-sections/{id}']?.delete).toBeDefined();
    expect(spec.paths['/api/v1/admin/faculty-link-sections/{id}/links']?.post).toBeDefined();
    expect(spec.paths['/api/v1/admin/faculty-links/{id}']?.patch).toBeDefined();
    expect(spec.paths['/api/v1/admin/faculty-links/{id}']?.delete).toBeDefined();
    for (const name of ['FacultyLink', 'FacultyLinkSection', 'FacultyLinkSectionList']) {
      expect(spec.components.schemas[name], `falta ${name}`).toBeDefined();
    }
  });
});

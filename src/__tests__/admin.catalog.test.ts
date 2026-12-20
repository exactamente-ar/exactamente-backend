import { describe, it, expect, mock, beforeEach } from 'bun:test';
import * as schema from '@/db/schema';

/**
 * `shortName` y `slug` al crear facultades y carreras, y `shortName` al
 * editarlas. Hace falta para cargar una facultad nueva entera desde la API.
 *
 * La suite no tiene base, así que se mockea. La violación del UNIQUE la simula
 * el mock tirando el mismo error que tira `pg` (código 23505).
 */

const T0 = new Date('2026-01-01T00:00:00.000Z');

let inserted: { table: unknown; values: Record<string, unknown> } | undefined;
let updated: { table: unknown; values: Record<string, unknown> } | undefined;
let rowExists: boolean;
let failWith: unknown;

const uniqueViolation = () =>
  Object.assign(new Error('duplicate key value violates unique constraint'), { code: '23505' });

mock.module('@/db', () => ({
  db: {
    query: {
      // `requireRole` checks the token against the user row (role + tokenVersion).
      users: { findFirst: mock(async () => ({ role: 'admin', tokenVersion: 0 })) },
    },
    insert: mock((table: unknown) => ({
      values: (values: Record<string, unknown>) => {
        inserted = { table, values };
        return {
          returning: async () => {
            if (failWith) throw failWith;
            return [{ shortName: null, createdAt: T0, ...values }];
          },
        };
      },
    })),
    update: mock((table: unknown) => ({
      set: (values: Record<string, unknown>) => {
        updated = { table, values };
        return {
          where: () => ({
            returning: async () => {
              if (failWith) throw failWith;
              return rowExists ? [{ id: 'x', shortName: null, createdAt: T0, ...values }] : [];
            },
          }),
        };
      },
    })),
  },
}));

const { default: app } = await import('@/app');
const { signToken } = await import('@/services/auth.service');

async function adminRequest(method: string, path: string, body?: unknown) {
  const token = await signToken({ sub: 'u1', role: 'admin', facultyId: null, tokenVersion: 0 });
  return app.request(`/api/v1/admin${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

beforeEach(() => {
  inserted = undefined;
  updated = undefined;
  rowExists = true;
  failWith = undefined;
});

const TARGETS: {
  entity: string;
  table: unknown;
  parent: Record<string, string>;
  name: string;
  defaultSlug: string;
}[] = [
  {
    entity: 'faculties',
    table: schema.faculties,
    parent: { universityId: 'uni-1' },
    name: 'Facultad de Ciencias Económicas',
    defaultSlug: 'facultad-de-ciencias-economicas',
  },
  {
    entity: 'careers',
    table: schema.careers,
    parent: { facultyId: 'fac-1' },
    name: 'Contador Público',
    defaultSlug: 'contador-publico',
  },
];

describe.each(TARGETS)('POST /admin/$entity', ({ entity, table, parent, name, defaultSlug }) => {
  const create = (body: Record<string, unknown>) =>
    adminRequest('POST', `/${entity}`, { ...parent, name, ...body });

  it('sin slug ni shortName se comporta como siempre: slug desde el name', async () => {
    const res = await create({});
    expect(res.status).toBe(201);
    expect(inserted?.table).toBe(table);
    expect(inserted?.values.slug).toBe(defaultSlug);
    expect(inserted?.values).not.toHaveProperty('shortName');
  });

  it('guarda shortName y slug explícitos', async () => {
    const res = await create({ shortName: '  Económicas ', slug: 'economicas' });
    expect(res.status).toBe(201);
    expect(inserted?.values).toMatchObject({ shortName: 'Económicas', slug: 'economicas' });
    const body = (await res.json()) as { shortName: string; slug: string };
    expect(body.shortName).toBe('Económicas');
    expect(body.slug).toBe('economicas');
  });

  it.each(['Economicas', 'con espacios', 'trailing-', '-leading', 'doble--guion', 'á'])(
    'rechaza el slug %p: tiene que ser kebab-case en minúsculas',
    async (slug) => {
      expect((await create({ slug })).status).toBe(400);
      expect(inserted).toBeUndefined();
    },
  );

  it('rechaza un slug de más de 100 caracteres', async () => {
    expect((await create({ slug: 'a'.repeat(101) })).status).toBe(400);
  });

  it('rechaza un shortName vacío o de más de 50 caracteres', async () => {
    expect((await create({ shortName: '   ' })).status).toBe(400);
    expect((await create({ shortName: 'a'.repeat(51) })).status).toBe(400);
  });

  it('devuelve 409, no 500, si el slug ya existe dentro del padre', async () => {
    failWith = uniqueViolation();
    const res = await create({ slug: 'economicas' });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain('slug');
  });

  it('otros errores de la base siguen siendo 500', async () => {
    failWith = new Error('connection reset');
    expect((await create({})).status).toBe(500);
  });
});

describe.each(TARGETS)('PATCH /admin/$entity/:id — shortName', ({ entity, table }) => {
  const patch = (body: unknown) => adminRequest('PATCH', `/${entity}/x`, body);

  it('actualiza solo el shortName, sin tocar name ni slug', async () => {
    const res = await patch({ shortName: 'Económicas' });
    expect(res.status).toBe(200);
    expect(updated?.table).toBe(table);
    expect(updated?.values).toEqual({ shortName: 'Económicas' });
  });

  it('null lo borra', async () => {
    expect((await patch({ shortName: null })).status).toBe(200);
    expect(updated?.values).toEqual({ shortName: null });
  });

  it('cambiar el name sigue regenerando el slug', async () => {
    expect((await patch({ name: 'Contador Público Nacional' })).status).toBe(200);
    expect(updated?.values).toEqual({
      name: 'Contador Público Nacional',
      slug: 'contador-publico-nacional',
    });
  });

  it('rechaza un body vacío', async () => {
    expect((await patch({})).status).toBe(400);
  });

  it('rechaza un shortName de más de 50 caracteres', async () => {
    expect((await patch({ shortName: 'a'.repeat(51) })).status).toBe(400);
  });

  it('devuelve 409 si el slug regenerado choca con otro', async () => {
    failWith = uniqueViolation();
    expect((await patch({ name: 'Repetida' })).status).toBe(409);
  });

  it('devuelve 404 si no existe', async () => {
    rowExists = false;
    expect((await patch({ shortName: 'X' })).status).toBe(404);
  });
});

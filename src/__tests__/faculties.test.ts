import { describe, it, expect, mock, beforeEach } from 'bun:test';

/**
 * Imagen, logo y descripción de la facultad (#21, #38).
 *
 * La suite no tiene base ni R2, así que los dos se mockean: lo que se prueba es
 * el contrato de los handlers — qué validan, qué le piden a la base y a R2, y
 * qué devuelven. El SQL y la subida real a R2 se verifican a mano.
 */

type FacultyRow = {
  id: string;
  universityId: string;
  name: string;
  shortName: string | null;
  slug: string;
  imageUrl: string | null;
  logoUrl: string | null;
  description: string | null;
  createdAt: Date;
};

const baseFaculty = (): FacultyRow => ({
  id: 'fac-1',
  universityId: 'uni-1',
  name: 'Facultad de Ciencias Exactas',
  shortName: 'Exactas',
  slug: 'facultad-de-ciencias-exactas',
  imageUrl: null,
  logoUrl: null,
  description: null,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
});

// Estado controlable del mock
let faculty: FacultyRow | undefined;
let lastSet: Record<string, unknown> | undefined;
const uploadFile = mock(async (_key: string, _buffer: Buffer, _mime: string) => {});
const deleteFile = mock(async (_key: string) => {});

mock.module('@/db', () => ({
  db: {
    query: {
      // `requireRole` checks the token against the user row (role + tokenVersion).
      users: {
        findFirst: mock(async () => ({ role: 'admin', tokenVersion: 0 })),
      },
      faculties: {
        findMany: mock(async () => (faculty ? [faculty] : [])),
        findFirst: mock(async () => faculty),
      },
    },
    select: mock(() => ({
      from: () => ({ where: async () => [{ count: faculty ? 1 : 0 }] }),
    })),
    update: mock(() => ({
      set: (vals: Record<string, unknown>) => {
        lastSet = vals;
        return {
          where: () => ({
            returning: async () => {
              if (!faculty) return [];
              faculty = { ...faculty, ...vals } as FacultyRow;
              return [faculty];
            },
          }),
        };
      },
    })),
  },
}));

mock.module('@/services/storage', () => ({
  storage: {
    uploadFile,
    deleteFile,
    moveFile: mock(async () => {}),
    getSignedUrl: mock(async () => ''),
    getPublicUrl: (key: string) => `https://r2.test.invalid/${key}`,
  },
}));

const { default: app } = await import('@/app');
const { signToken } = await import('@/services/auth.service');

const ADMIN = '/api/v1/admin/faculties';

async function authHeader(role: 'user' | 'admin'): Promise<Record<string, string>> {
  return {
    Authorization: `Bearer ${await signToken({ sub: 'u1', role, facultyId: null, tokenVersion: 0 })}`,
  };
}

// Firmas mínimas de cada formato: lo que mira el sniffing.
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 0]);
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);

function imageForm(
  bytes: Uint8Array<ArrayBuffer> | string,
  type: string,
  name = 'logo.png',
): FormData {
  const form = new FormData();
  form.append('file', new File([bytes], name, { type }));
  return form;
}

type UploadTarget = 'image' | 'logo';

async function upload(
  target: UploadTarget,
  form: FormData,
  role: 'user' | 'admin' | null = 'admin',
  id = 'fac-1',
) {
  return app.request(`${ADMIN}/${id}/${target}`, {
    method: 'POST',
    headers: role ? await authHeader(role) : {},
    body: form,
  });
}

async function patchFaculty(body: unknown, id = 'fac-1') {
  return app.request(`${ADMIN}/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...(await authHeader('admin')) },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  faculty = baseFaculty();
  lastSet = undefined;
  uploadFile.mockClear();
  deleteFile.mockClear();
});

// ─── Público ──────────────────────────────────────────────────────────────────

describe('GET /faculties', () => {
  it('incluye imageUrl, logoUrl y description en cada facultad', async () => {
    faculty = {
      ...baseFaculty(),
      imageUrl: 'https://r2.test.invalid/public/faculties/fac-1/a.png',
      logoUrl: 'https://r2.test.invalid/public/faculties/fac-1/logo/b.png',
      description: 'La facultad de exactas.',
    };
    const res = await app.request('/api/v1/faculties');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: Record<string, unknown>[] };
    expect(body.data[0].imageUrl).toBe('https://r2.test.invalid/public/faculties/fac-1/a.png');
    expect(body.data[0].logoUrl).toBe('https://r2.test.invalid/public/faculties/fac-1/logo/b.png');
    expect(body.data[0].description).toBe('La facultad de exactas.');
  });

  it('devuelve null cuando la facultad no tiene imagen, logo ni descripción', async () => {
    const res = await app.request('/api/v1/faculties');
    const body = (await res.json()) as { data: Record<string, unknown>[] };
    expect(body.data[0]).toHaveProperty('imageUrl', null);
    expect(body.data[0]).toHaveProperty('logoUrl', null);
    expect(body.data[0]).toHaveProperty('description', null);
  });
});

// ─── Admin: descripción ───────────────────────────────────────────────────────

describe('PATCH /admin/faculties/:id — descripción', () => {
  it('actualiza solo la descripción sin tocar nombre ni slug', async () => {
    const res = await patchFaculty({ description: 'Nueva descripción' });
    expect(res.status).toBe(200);
    expect(lastSet).toEqual({ description: 'Nueva descripción' });
    const body = (await res.json()) as FacultyRow;
    expect(body.description).toBe('Nueva descripción');
    expect(body.name).toBe('Facultad de Ciencias Exactas');
  });

  it('acepta null para borrar la descripción', async () => {
    faculty = { ...baseFaculty(), description: 'vieja' };
    const res = await patchFaculty({ description: null });
    expect(res.status).toBe(200);
    expect(lastSet).toEqual({ description: null });
  });

  it('sigue permitiendo renombrar, y recalcula el slug', async () => {
    const res = await patchFaculty({ name: 'Ingeniería' });
    expect(res.status).toBe(200);
    expect(lastSet).toEqual({ name: 'Ingeniería', slug: 'ingenieria' });
  });

  it('rechaza un body vacío', async () => {
    expect((await patchFaculty({})).status).toBe(400);
  });

  it('rechaza una descripción de más de 2000 caracteres', async () => {
    expect((await patchFaculty({ description: 'a'.repeat(2001) })).status).toBe(400);
  });

  it('devuelve 404 si la facultad no existe', async () => {
    faculty = undefined;
    expect((await patchFaculty({ description: 'x' }, 'nope')).status).toBe(404);
  });
});

// ─── Admin: imagen y logo ─────────────────────────────────────────────────────

/**
 * Imagen (foto de fondo del hero) y logo (círculo del hero y chip del header)
 * se suben igual: mismas validaciones, mismo reemplazo. Solo cambia la columna
 * y dónde queda el archivo en R2.
 */
const UPLOAD_TARGETS: {
  target: UploadTarget;
  field: 'imageUrl' | 'logoUrl';
  dir: string;
}[] = [
  { target: 'image', field: 'imageUrl', dir: 'public/faculties/fac-1/' },
  { target: 'logo', field: 'logoUrl', dir: 'public/faculties/fac-1/logo/' },
];

describe.each(UPLOAD_TARGETS)('POST /admin/faculties/:id/$target', ({ target, field, dir }) => {
  const uploadImage = (form: FormData, role?: 'user' | 'admin' | null, id?: string) =>
    upload(target, form, role, id);
  const keyPattern = (ext: string) =>
    new RegExp(`^${dir.replaceAll('/', '\\/')}[0-9a-f-]{36}\\.${ext}$`);

  it('devuelve 401 sin token', async () => {
    expect((await uploadImage(imageForm(PNG, 'image/png'), null)).status).toBe(401);
  });

  it('devuelve 403 con rol user', async () => {
    expect((await uploadImage(imageForm(PNG, 'image/png'), 'user')).status).toBe(403);
  });

  it(`sube el archivo a R2 y deja ${field} apuntando a él`, async () => {
    const res = await uploadImage(imageForm(PNG, 'image/png'));
    expect(res.status).toBe(200);

    expect(uploadFile).toHaveBeenCalledTimes(1);
    const [key, , mime] = uploadFile.mock.calls[0];
    expect(key).toMatch(keyPattern('png'));
    expect(mime).toBe('image/png');

    const body = (await res.json()) as FacultyRow;
    expect(body[field]).toBe(`https://r2.test.invalid/${key}`);
    expect(lastSet).toEqual({ [field]: `https://r2.test.invalid/${key}` });
  });

  it('acepta JPEG y WebP con la extensión que corresponde', async () => {
    await uploadImage(imageForm(JPEG, 'image/jpeg', 'a.jpg'));
    await uploadImage(imageForm(WEBP, 'image/webp', 'a.webp'));
    expect(uploadFile.mock.calls[0][0]).toEndWith('.jpg');
    expect(uploadFile.mock.calls[1][0]).toEndWith('.webp');
  });

  it('al reemplazar, borra de R2 el archivo anterior', async () => {
    faculty = { ...baseFaculty(), [field]: `https://r2.test.invalid/${dir}old.png` };
    const res = await uploadImage(imageForm(PNG, 'image/png'));
    expect(res.status).toBe(200);
    expect(deleteFile).toHaveBeenCalledWith(`${dir}old.png`);
  });

  it('no borra nada de R2 si el archivo anterior no es nuestro', async () => {
    faculty = { ...baseFaculty(), [field]: 'https://otro-dominio.com/logo.png' };
    await uploadImage(imageForm(PNG, 'image/png'));
    expect(deleteFile).not.toHaveBeenCalled();
  });

  it('rechaza un request sin archivo', async () => {
    const res = await uploadImage(new FormData());
    expect(res.status).toBe(400);
    expect(uploadFile).not.toHaveBeenCalled();
  });

  it('rechaza un body que no es multipart', async () => {
    const res = await app.request(`${ADMIN}/fac-1/image`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(await authHeader('admin')) },
      body: JSON.stringify({ file: 'x' }),
    });
    expect(res.status).toBe(400);
  });

  it('rechaza archivos que no son imagen', async () => {
    const res = await uploadImage(imageForm('%PDF-1.7', 'application/pdf', 'a.pdf'));
    expect(res.status).toBe(400);
    expect(uploadFile).not.toHaveBeenCalled();
  });

  it('rechaza SVG: puede llevar scripts', async () => {
    const res = await uploadImage(imageForm('<svg/>', 'image/svg+xml', 'a.svg'));
    expect(res.status).toBe(400);
  });

  it('rechaza un archivo que dice ser PNG pero no lo es', async () => {
    const res = await uploadImage(imageForm('no soy un png', 'image/png'));
    expect(res.status).toBe(400);
    expect(uploadFile).not.toHaveBeenCalled();
  });

  it('rechaza imágenes de más de 2MB', async () => {
    const big = new Uint8Array(2 * 1024 * 1024 + 1);
    big.set(PNG);
    const res = await uploadImage(imageForm(big, 'image/png'));
    expect(res.status).toBe(400);
    expect(uploadFile).not.toHaveBeenCalled();
  });

  it('rechaza bodies muy por encima del límite sin leerlos enteros', async () => {
    const huge = new Uint8Array(5 * 1024 * 1024);
    huge.set(PNG);
    const res = await uploadImage(imageForm(huge, 'image/png'));
    expect(res.status).toBe(400);
    expect(uploadFile).not.toHaveBeenCalled();
  });

  it('devuelve 404 si la facultad no existe, sin subir nada', async () => {
    faculty = undefined;
    const res = await uploadImage(imageForm(PNG, 'image/png'), 'admin', 'nope');
    expect(res.status).toBe(404);
    expect(uploadFile).not.toHaveBeenCalled();
  });
});

describe('imagen y logo son independientes', () => {
  it('subir el logo no toca ni borra la imagen', async () => {
    const imageUrl = 'https://r2.test.invalid/public/faculties/fac-1/hero.png';
    faculty = { ...baseFaculty(), imageUrl };
    const res = await upload('logo', imageForm(PNG, 'image/png'));
    expect(res.status).toBe(200);
    expect(lastSet).not.toHaveProperty('imageUrl');
    expect(deleteFile).not.toHaveBeenCalled();
    expect(((await res.json()) as FacultyRow).imageUrl).toBe(imageUrl);
  });

  it('subir la imagen no toca ni borra el logo', async () => {
    const logoUrl = 'https://r2.test.invalid/public/faculties/fac-1/logo/old.png';
    faculty = { ...baseFaculty(), logoUrl };
    const res = await upload('image', imageForm(PNG, 'image/png'));
    expect(res.status).toBe(200);
    expect(lastSet).not.toHaveProperty('logoUrl');
    expect(deleteFile).not.toHaveBeenCalled();
    expect(((await res.json()) as FacultyRow).logoUrl).toBe(logoUrl);
  });
});

// ─── Contrato ─────────────────────────────────────────────────────────────────

describe('contrato de Faculty', () => {
  it('declara imageUrl, logoUrl y description como requeridos y nullable', async () => {
    const spec = (await (await app.request('/openapi.json')).json()) as {
      components: {
        schemas: Record<
          string,
          { required?: string[]; properties?: Record<string, { anyOf?: { type: string }[] }> }
        >;
      };
    };
    const faculty = spec.components.schemas.Faculty;
    expect(faculty.required).toContain('imageUrl');
    expect(faculty.required).toContain('logoUrl');
    expect(faculty.required).toContain('description');
    expect(faculty.properties?.logoUrl?.anyOf?.map((t) => t.type)).toEqual(['string', 'null']);
  });

  it.each(['image', 'logo'])('documenta POST /admin/faculties/{id}/%s', async (target) => {
    const spec = (await (await app.request('/openapi.json')).json()) as {
      paths: Record<string, Record<string, unknown>>;
    };
    expect(spec.paths[`/api/v1/admin/faculties/{id}/${target}`]?.post).toBeDefined();
  });
});

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validatePlanDirectory, validatePlanFile } from '../services/roadmap/planFile';

const SOURCE = 'https://exa.unicen.edu.ar/sistemas/#plan-2023';
const PLANS_DIR = join(import.meta.dir, '../../data/plans');

function prerequisite(subject: string, requires: string, extra: object = {}) {
  return { subject, requires, appliesTo: 'cursar', kind: 'cursada', source: SOURCE, ...extra };
}

function planFile(overrides: object = {}) {
  return {
    planId: 'plan-sistemas-2023',
    completeness: 'complete',
    rendirConfirmed: false,
    subjects: [
      { code: 'I111', subjectId: 'subject-1', name: 'Programación I' },
      { code: 'I122', subjectId: 'subject-2', name: 'Programación II' },
      { code: 'I212', subjectId: 'subject-3' },
    ],
    prerequisites: [
      prerequisite('I122', 'I111'),
      prerequisite('I122', 'I111', { appliesTo: 'rendir', kind: 'final' }),
      prerequisite('I212', 'I122'),
    ],
    blockRules: [
      { type: 'finales_previos', offset: 10, source: SOURCE },
      { type: 'porcentaje_cursadas', subject: 'I212', pct: 60, source: SOURCE },
    ],
    ...overrides,
  };
}

function errorsOf(input: unknown): string {
  const result = validatePlanFile(input);
  if (result.ok) throw new Error('se esperaba un Archivo de plan inválido');
  return result.errors.join('\n');
}

describe('validatePlanFile: formato', () => {
  test('acepta materias, correlativas, reglas, completitud y rendirConfirmed', () => {
    const result = validatePlanFile(planFile());
    expect(result).toEqual({ ok: true, plan: planFile() as never });
  });

  test.each(['year', 'quadmester'])('rechaza %s en una materia', (field) => {
    const subjects = [{ code: 'I111', subjectId: 'subject-1', [field]: 1 }];
    expect(errorsOf(planFile({ subjects, prerequisites: [], blockRules: [] }))).toContain(field);
  });

  test.each([
    ['appliesTo', 'promocionar'],
    ['kind', 'parcial'],
    ['source', ''],
  ])('rechaza una correlativa con %s inválido', (field, value) => {
    const prerequisites = [prerequisite('I122', 'I111', { [field]: value })];
    expect(errorsOf(planFile({ prerequisites }))).toContain(`prerequisites.0.${field}`);
  });

  test('rechaza un tipo de regla desconocido', () => {
    const blockRules = [{ type: 'creditos', source: SOURCE }];
    expect(errorsOf(planFile({ blockRules }))).toContain('blockRules.0.type');
  });

  test.each(['planId', 'completeness', 'rendirConfirmed', 'subjects'])('exige %s', (field) => {
    expect(errorsOf(planFile({ [field]: undefined }))).toContain(field);
  });
});

describe('validatePlanFile: consistencia', () => {
  test('rechaza un ciclo nombrando las materias', () => {
    const prerequisites = [
      prerequisite('I122', 'I111'),
      prerequisite('I212', 'I122'),
      prerequisite('I111', 'I212'),
    ];
    const errors = errorsOf(planFile({ prerequisites }));
    expect(errors).toContain('Ciclo');
    expect(errors).toContain('I111 (Programación I)');
    expect(errors).toContain('I122 (Programación II)');
    expect(errors).toContain('I212');
  });

  test('rechaza un ciclo que cruza requisitos de cursar y de rendir', () => {
    const prerequisites = [
      prerequisite('I122', 'I111'),
      prerequisite('I111', 'I122', { appliesTo: 'rendir', kind: 'final' }),
    ];
    expect(errorsOf(planFile({ prerequisites }))).toContain('Ciclo');
  });

  test('rechaza una materia que se requiere a sí misma', () => {
    const prerequisites = [prerequisite('I111', 'I111')];
    expect(errorsOf(planFile({ prerequisites }))).toContain('Ciclo');
  });

  test.each([
    ['subject', prerequisite('I999', 'I111')],
    ['requires', prerequisite('I122', 'I999')],
  ])('rechaza una referencia inexistente en %s', (_field, row) => {
    const errors = errorsOf(planFile({ prerequisites: [row] }));
    expect(errors).toContain('I999');
    expect(errors).toContain('inexistente');
  });

  test('rechaza una regla que apunta a una materia inexistente', () => {
    const blockRules = [{ type: 'porcentaje_cursadas', subject: 'I999', pct: 60, source: SOURCE }];
    expect(errorsOf(planFile({ blockRules }))).toContain('I999');
  });

  test('rechaza códigos duplicados', () => {
    const subjects = [...planFile().subjects, { code: 'I111', subjectId: 'subject-9' }];
    const errors = errorsOf(planFile({ subjects }));
    expect(errors).toContain('Código duplicado');
    expect(errors).toContain('I111');
  });

  test('rechaza dos códigos sobre el mismo subjectId', () => {
    const subjects = [...planFile().subjects, { code: 'I999', subjectId: 'subject-1' }];
    const errors = errorsOf(planFile({ subjects }));
    expect(errors).toContain('subject-1');
    expect(errors).toContain('I111');
    expect(errors).toContain('I999');
  });

  test('rechaza una correlativa repetida', () => {
    const prerequisites = [prerequisite('I122', 'I111'), prerequisite('I122', 'I111')];
    const errors = errorsOf(planFile({ prerequisites }));
    expect(errors).toContain('Correlativa duplicada');
    expect(errors).toContain('I122');
  });
});

describe('validatePlanFile: claves únicas', () => {
  test('rechaza el mismo par con dos tipos distintos para el mismo appliesTo', () => {
    const prerequisites = [
      prerequisite('I122', 'I111'),
      prerequisite('I122', 'I111', { kind: 'final' }),
    ];
    expect(errorsOf(planFile({ prerequisites }))).toContain('Correlativa duplicada');
  });

  test.each([
    { type: 'finales_previos', offset: 10, source: SOURCE },
    { type: 'porcentaje_cursadas', subject: 'I212', pct: 60, source: SOURCE },
  ])('rechaza la regla $type repetida', (rule) => {
    const blockRules = [rule, rule];
    expect(errorsOf(planFile({ blockRules }))).toContain('Regla duplicada');
  });
});

describe('validatePlanDirectory', () => {
  let dir: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'plans-'));
    await writeFile(join(dir, 'ok.json'), JSON.stringify(planFile()));
    await writeFile(join(dir, 'roto.json'), '{ no es json');
    await writeFile(
      join(dir, 'ciclo.json'),
      JSON.stringify(planFile({ prerequisites: [prerequisite('I111', 'I111')] })),
    );
    await writeFile(join(dir, 'README.md'), '# no es un plan');
  });

  afterAll(() => rm(dir, { recursive: true, force: true }));

  test('informa solo los archivos .json inválidos, con sus errores', async () => {
    const failures = await validatePlanDirectory(dir);
    expect(failures.map((f) => f.file)).toEqual(['ciclo.json', 'roto.json']);
    expect(failures[0].errors.join()).toContain('Ciclo');
    expect(failures[1].errors.join()).toContain('JSON');
  });
});

describe('validatePlanDirectory: un archivo por plan', () => {
  let dir: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'plans-'));
    await writeFile(join(dir, 'a.json'), JSON.stringify(planFile()));
    await writeFile(join(dir, 'b.json'), JSON.stringify(planFile()));
  });

  afterAll(() => rm(dir, { recursive: true, force: true }));

  // Importar el segundo pisaría los datos del primero.
  test('rechaza dos archivos con el mismo planId', async () => {
    const failures = await validatePlanDirectory(dir);
    expect(failures).toEqual([
      { file: 'b.json', errors: ['planId duplicado plan-sistemas-2023: ya está en a.json'] },
    ]);
  });
});

// Este es el gate de CI: `bun test` corre en cada PR.
describe('data/plans', () => {
  test('todos los Archivos de plan versionados son válidos', async () => {
    expect(await validatePlanDirectory(PLANS_DIR)).toEqual([]);
  });

  test('el ejemplo del README es válido', async () => {
    const readme = await Bun.file(join(PLANS_DIR, 'README.md')).text();
    const example = readme.match(/```json\n([\s\S]*?)```/)?.[1];
    expect(validatePlanFile(JSON.parse(example ?? 'null'))).toMatchObject({ ok: true });
  });
});

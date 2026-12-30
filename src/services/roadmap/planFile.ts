import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { planFileSchema, type PlanFile } from '../../validators/roadmap.validators';

export type PlanFileResult = { ok: true; plan: PlanFile } | { ok: false; errors: string[] };

export function validatePlanFile(input: unknown): PlanFileResult {
  const parsed = planFileSchema.safeParse(input);
  if (!parsed.success) {
    const errors = parsed.error.issues.map((i) => `${i.path.join('.') || '(raíz)'}: ${i.message}`);
    return { ok: false, errors };
  }

  const errors = consistencyErrors(parsed.data);
  return errors.length ? { ok: false, errors } : { ok: true, plan: parsed.data };
}

function consistencyErrors({ subjects, prerequisites, blockRules }: PlanFile): string[] {
  const errors: string[] = [];
  const names = new Map<string, string | undefined>();
  const codesBySubjectId = new Map<string, string>();
  const label = (code: string) => (names.get(code) ? `${code} (${names.get(code)})` : code);

  for (const { code, subjectId, name } of subjects) {
    if (names.has(code)) errors.push(`Código duplicado: ${label(code)}`);
    names.set(code, name);

    const other = codesBySubjectId.get(subjectId);
    if (other && other !== code) {
      errors.push(`subjectId duplicado ${subjectId}: ${label(other)} y ${label(code)}`);
    }
    codesBySubjectId.set(subjectId, code);
  }

  const seen = new Set<string>();
  const requirements = new Map<string, Set<string>>();

  for (const { subject, requires, appliesTo, kind } of prerequisites) {
    const row = `${label(subject)} requiere ${label(requires)} (${appliesTo}, ${kind})`;
    // `kind` no es parte de la clave: `final` ya implica `cursada`.
    const key = JSON.stringify([subject, requires, appliesTo]);
    if (seen.has(key)) errors.push(`Correlativa duplicada: ${row}`);
    seen.add(key);

    const unknown = [subject, requires].filter((code) => !names.has(code));
    if (unknown.length) {
      errors.push(`Referencia inexistente ${unknown.join(', ')}: ${row}`);
      continue;
    }

    const required = requirements.get(subject) ?? new Set();
    requirements.set(subject, required.add(requires));
  }

  const rules = new Set<string>();
  for (const rule of blockRules) {
    const name =
      rule.type === 'porcentaje_cursadas' ? `${rule.type} ${label(rule.subject)}` : rule.type;
    if (rules.has(name)) errors.push(`Regla duplicada: ${name}`);
    rules.add(name);

    if (rule.type === 'porcentaje_cursadas' && !names.has(rule.subject)) {
      errors.push(`Referencia inexistente ${rule.subject}: regla porcentaje_cursadas`);
    }
  }

  for (const cycle of findCycles(requirements)) {
    errors.push(`Ciclo de correlativas: ${cycle.map(label).join(' → ')}`);
  }

  return errors;
}

// El ciclo se busca sobre todas las correlativas juntas: uno que mezcle
// requisitos de cursar y de rendir traba igual.
function findCycles(requirements: Map<string, Set<string>>): string[][] {
  const cycles: string[][] = [];
  const done = new Set<string>();
  const path: string[] = [];

  function visit(code: string) {
    const start = path.indexOf(code);
    if (start !== -1) {
      cycles.push([...path.slice(start), code]);
      return;
    }
    if (done.has(code)) return;

    path.push(code);
    for (const required of requirements.get(code) ?? []) visit(required);
    path.pop();
    done.add(code);
  }

  for (const code of requirements.keys()) visit(code);
  return cycles;
}

/** Valida todos los `.json` de un directorio y devuelve solo los inválidos. */
export async function validatePlanDirectory(
  dir: string,
): Promise<{ file: string; errors: string[] }[]> {
  const files = (await readdir(dir)).filter((file) => file.endsWith('.json')).sort();

  const results = await Promise.all(
    files.map(async (file): Promise<{ file: string; errors: string[]; planId?: string }> => {
      const content = await readFile(join(dir, file), 'utf8');
      let json: unknown;
      try {
        json = JSON.parse(content);
      } catch (error) {
        return { file, errors: [`JSON inválido: ${(error as Error).message}`] };
      }
      const result = validatePlanFile(json);
      return result.ok
        ? { file, errors: [], planId: result.plan.planId }
        : { file, errors: result.errors };
    }),
  );

  // Dos archivos del mismo plan se pisarían al importar.
  const fileByPlanId = new Map<string, string>();
  for (const { file, errors, planId } of results) {
    if (!planId) continue;
    const other = fileByPlanId.get(planId);
    if (other) errors.push(`planId duplicado ${planId}: ya está en ${other}`);
    else fileByPlanId.set(planId, file);
  }

  return results
    .filter((result) => result.errors.length > 0)
    .map(({ file, errors }) => ({ file, errors }));
}

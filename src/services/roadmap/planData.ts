// Lógica pura del import: traduce un Archivo de plan ya validado a las filas que
// se guardan, y las compara con las que hay.

import type { PlanBlockRule, planPrerequisites, planRoadmapSettings } from '@/db/schema';
import type { PlanFile } from '../../validators/roadmap.validators';

export type Location = { subjectId: string; year: number; quadmester: number | null };
type Settings = typeof planRoadmapSettings.$inferSelect;
type PrerequisiteRow = typeof planPrerequisites.$inferSelect;
export type Prerequisite = Omit<PrerequisiteRow, 'planId'>;

export type PlanData = { prerequisites: Prerequisite[]; settings: Settings };

/** `null` = sin cuatrimestre fijo: dentro del mismo año no se puede ordenar. */
function isLater(a: Location, b: Location): boolean {
  if (a.year !== b.year) return a.year > b.year;
  return a.quadmester !== null && b.quadmester !== null && a.quadmester > b.quadmester;
}

export function buildPlanData(
  plan: PlanFile,
  locations: Location[],
): { ok: true; data: PlanData; warnings: string[] } | { ok: false; errors: string[] } {
  const bySubjectId = new Map(locations.map((l) => [l.subjectId, l]));
  const idByCode = new Map(plan.subjects.map((s) => [s.code, s.subjectId]));
  // El validador ya garantizó que toda referencia existe.
  const idOf = (code: string) => idByCode.get(code)!;

  const missing = plan.subjects.filter((s) => !bySubjectId.has(s.subjectId));
  if (missing.length) {
    const list = missing.map((s) => `${s.code} (${s.subjectId})`).join(', ');
    return { ok: false, errors: [`Materia que no está en el plan: ${list}`] };
  }

  const errors = plan.prerequisites
    .filter((p) => isLater(bySubjectId.get(idOf(p.requires))!, bySubjectId.get(idOf(p.subject))!))
    .map((p) => `Correlativa hacia una materia posterior: ${p.subject} requiere ${p.requires}`);
  if (errors.length) return { ok: false, errors: [...new Set(errors)] };

  const perYear = new Map<number, number>();
  for (const { subjectId } of plan.subjects) {
    const { year } = bySubjectId.get(subjectId)!;
    perYear.set(year, (perYear.get(year) ?? 0) + 1);
  }
  const warnings = [...perYear]
    .sort(([a], [b]) => a - b)
    .map(([year, count]) => `Año ${year}: ${count} ${count === 1 ? 'materia' : 'materias'}`);

  return {
    ok: true,
    warnings,
    data: {
      prerequisites: plan.prerequisites.map((p) => ({
        subjectId: idOf(p.subject),
        requiredSubjectId: idOf(p.requires),
        appliesTo: p.appliesTo,
        kind: p.kind,
      })),
      settings: {
        planId: plan.planId,
        completeness: plan.completeness,
        rendirConfirmed: plan.rendirConfirmed,
        blockRules: plan.blockRules.map((rule) =>
          rule.type === 'finales_previos'
            ? { type: rule.type, offset: rule.offset }
            : { type: rule.type, subjectId: idOf(rule.subject), pct: rule.pct },
        ),
      },
    },
  };
}

const prerequisiteKey = (p: Prerequisite) =>
  JSON.stringify([p.subjectId, p.requiredSubjectId, p.appliesTo]);

const ruleKey = (r: PlanBlockRule) =>
  r.type === 'finales_previos' ? r.type : `${r.type}:${r.subjectId}`;

type ModifiedRule = PlanBlockRule & ({ previousOffset: number } | { previousPct: number });

/** La regla con su valor anterior, o nada si no cambió. */
function ruleChange(previous: PlanBlockRule | undefined, next: PlanBlockRule): ModifiedRule[] {
  if (next.type === 'finales_previos') {
    return previous?.type === next.type && previous.offset !== next.offset
      ? [{ ...next, previousOffset: previous.offset }]
      : [];
  }
  return previous?.type === next.type && previous.pct !== next.pct
    ? [{ ...next, previousPct: previous.pct }]
    : [];
}

const asPrerequisite = ({ subjectId, requiredSubjectId, appliesTo, kind }: Prerequisite) => ({
  subjectId,
  requiredSubjectId,
  appliesTo,
  kind,
});

export function diffPlanData(
  current: { prerequisites: Prerequisite[]; settings: Settings | undefined },
  next: PlanData,
) {
  const before = new Map(current.prerequisites.map((p) => [prerequisiteKey(p), p]));
  const after = new Set(next.prerequisites.map(prerequisiteKey));
  const rulesBefore = new Map((current.settings?.blockRules ?? []).map((r) => [ruleKey(r), r]));
  const rulesAfter = new Set(next.settings.blockRules.map(ruleKey));
  const summary = (s: Settings) => ({
    completeness: s.completeness,
    rendirConfirmed: s.rendirConfirmed,
  });

  return {
    prerequisites: {
      added: next.prerequisites.filter((p) => !before.has(prerequisiteKey(p))),
      modified: next.prerequisites.flatMap((p) => {
        const previous = before.get(prerequisiteKey(p));
        return previous && previous.kind !== p.kind ? [{ ...p, previousKind: previous.kind }] : [];
      }),
      removed: current.prerequisites
        .filter((p) => !after.has(prerequisiteKey(p)))
        .map(asPrerequisite),
    },
    blockRules: {
      added: next.settings.blockRules.filter((r) => !rulesBefore.has(ruleKey(r))),
      modified: next.settings.blockRules.flatMap((r) => ruleChange(rulesBefore.get(ruleKey(r)), r)),
      removed: [...rulesBefore.values()].filter((r) => !rulesAfter.has(ruleKey(r))),
    },
    settings: {
      previous: current.settings ? summary(current.settings) : null,
      next: summary(next.settings),
    },
  };
}

import { eq } from 'drizzle-orm';
import { db } from '@/db';
import { careerPlans, careerSubjects, planPrerequisites, planRoadmapSettings } from '@/db/schema';
import type { PlanFile } from '../../validators/roadmap.validators';
import { buildPlanData, diffPlanData } from './planData';

/**
 * Único escritor de `plan_prerequisites` y `plan_roadmap_settings`. Reemplaza
 * los datos del plan en una transacción; con `dryRun` solo calcula el diff.
 */
export async function importPlan(plan: PlanFile, dryRun: boolean) {
  const { planId } = plan;

  return db.transaction(async (tx) => {
    // Serializa dos imports del mismo plan sin bloquear a quien lo referencia.
    const [found] = await tx
      .select({ id: careerPlans.id })
      .from(careerPlans)
      .where(eq(careerPlans.id, planId))
      .for('no key update');
    if (!found) return { status: 404 as const, error: 'Plan no encontrado' };

    // Los años y cuatrimestres no pueden cambiar entre el chequeo y la escritura.
    const locations = await tx
      .select({
        subjectId: careerSubjects.subjectId,
        year: careerSubjects.year,
        quadmester: careerSubjects.quadmester,
      })
      .from(careerSubjects)
      .where(eq(careerSubjects.planId, planId))
      .for('share');

    const built = buildPlanData(plan, locations);
    if (!built.ok) return { status: 400 as const, error: built.errors.join('; ') };

    const prerequisites = await tx
      .select()
      .from(planPrerequisites)
      .where(eq(planPrerequisites.planId, planId));
    const [settings] = await tx
      .select()
      .from(planRoadmapSettings)
      .where(eq(planRoadmapSettings.planId, planId));
    const diff = diffPlanData({ prerequisites, settings }, built.data);

    if (!dryRun) {
      await tx.delete(planPrerequisites).where(eq(planPrerequisites.planId, planId));
      if (built.data.prerequisites.length) {
        await tx
          .insert(planPrerequisites)
          .values(built.data.prerequisites.map((p) => ({ planId, ...p })));
      }
      await tx
        .insert(planRoadmapSettings)
        .values(built.data.settings)
        .onConflictDoUpdate({ target: planRoadmapSettings.planId, set: built.data.settings });
    }

    return { status: 200 as const, result: { dryRun, ...diff, warnings: built.warnings } };
  });
}

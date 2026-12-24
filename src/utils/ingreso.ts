/** Ingreso subjects have `year` 0. They take `parcial` and `resumen`, never `final`. */
export const INGRESO_FINAL_ERROR = 'Las materias de ingreso no tienen finales';

export const isIngresoFinal = (subject: { year: number } | undefined, type: string) =>
  subject?.year === 0 && type === 'final';

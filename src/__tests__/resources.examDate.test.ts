import { describe, expect, it } from 'bun:test';
import { uploadResourceSchema } from '@/validators/resource.validators';
import { buildResourceTitle } from '@/routes/resources';

const exam = { subjectId: 's1', type: 'parcial' as const, subtype: 'parcial' as const };
const final = { subjectId: 's1', type: 'final' as const };

describe('uploadResourceSchema exam date', () => {
  it('accepts an exam with no date', () => {
    expect(uploadResourceSchema.safeParse(exam).success).toBe(true);
    expect(uploadResourceSchema.safeParse(final).success).toBe(true);
  });

  it('accepts a resumen with no date', () => {
    const resumen = { subjectId: 's1', type: 'resumen', title: 'Unit 1' };
    expect(uploadResourceSchema.safeParse(resumen).success).toBe(true);
  });

  it('accepts a year alone and year plus month', () => {
    expect(uploadResourceSchema.safeParse({ ...exam, examYear: '2020' }).success).toBe(true);
    expect(uploadResourceSchema.safeParse({ ...final, examYear: 2020, examMonth: 3 }).success).toBe(
      true,
    );
  });

  it('rejects a month without year', () => {
    expect(uploadResourceSchema.safeParse({ ...exam, examMonth: 3 }).success).toBe(false);
  });

  it('rejects a day without month', () => {
    expect(uploadResourceSchema.safeParse({ ...final, examYear: 2020, examDay: 5 }).success).toBe(
      false,
    );
  });
});

describe('buildResourceTitle exam date', () => {
  it('omits the date when there is none', () => {
    expect(buildResourceTitle('final', 'Math', { topic: 2 })).toBe('Final - Math (Tema 2)');
  });

  it('keeps the year when the month is unknown', () => {
    expect(buildResourceTitle('final', 'Math', { examYear: 2020 })).toBe('Final - Math - 2020');
  });

  it('keeps the full date', () => {
    const title = buildResourceTitle('final', 'Math', {
      examYear: 2020,
      examMonth: 2,
      examDay: 5,
    });
    expect(title).toBe('Final - Math - 5 Feb 2020');
  });
});

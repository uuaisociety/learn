/** Shared by the hosted tutor and both Course selector views. */
export type Hours = [number, number];
export interface CourseBudget {
  hours: Hours | null;
  estimate: number;
  goal: string;
  setAt: string;
}

export function validHours(value: unknown): value is Hours {
  return Array.isArray(value) && value.length === 2 && value.every(Number.isFinite)
    && value[0] > 0 && value[0] <= value[1] && value[1] <= 500;
}

export function budgetRanges(estimate: number): Hours[] {
  return [estimate < 5 ? [2, 5] : [5, 10], [10, 20], [20, 40], [40, 500]];
}

export function recommendedHours(estimate: number): Hours {
  const ranges = budgetRanges(estimate);
  return ranges.find(([, max]) => estimate < max) ?? ranges[ranges.length - 1]!;
}

export function formatHours([min, max]: Hours): string {
  if (min === max) return `${min} h`;
  return min === 40 && max === 500 ? "40 h+" : `${min}–${max} h`;
}

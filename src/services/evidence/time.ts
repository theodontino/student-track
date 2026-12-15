const dayPattern = /^\d{4}-\d{2}-\d{2}$/;
const instantPattern =
  /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

export function validEvidenceDay(value: string): boolean {
  if (!dayPattern.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

/** A day-only value is usable only once the entire UTC day has elapsed. */
export function evidenceTimeAtOrBefore(value: string, asOf: Date): boolean {
  const day = value.slice(0, 10);
  if (!validEvidenceDay(day)) return false;
  if (value === day) return day < asOf.toISOString().slice(0, 10);
  if (!instantPattern.test(value)) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && time <= asOf.valueOf();
}

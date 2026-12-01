import { createHash } from "node:crypto";

function hash(fields: unknown[]) {
  return createHash("sha256").update(JSON.stringify(fields)).digest("hex");
}

export function semesterProfileFingerprint(semester: { id: string; name: string; startDate: string; endDate: string }) {
  return hash(["semester", semester.id, semester.name, semester.startDate, semester.endDate]);
}

export function classProfileFingerprint(klass: { id: string; semesterId: string; code: string; name: string | null }) {
  return hash(["class", klass.id, klass.semesterId, klass.code, klass.name]);
}

export function recycleImpactFingerprint(impact: object) {
  return hash(["recycle-impact", impact]);
}

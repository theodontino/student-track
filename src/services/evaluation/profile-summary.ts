import { FORMAL_DIMENSION_META } from "@/lib/b4-ui/catalog";
import type { PrismaClient } from "@/generated/prisma/client";
import type { DimensionEntry } from "@/lib/b4-ui/catalog";
import { queryEffectiveStudentDimensions } from "./formal-assessment-service";

export type ProfileSummary = {
  ruleVersion: string | null;
  dimensions: DimensionEntry[];
};

// Callers supply IDs from the selected semester's non-deleted enrollments.
// The profile is longitudinal. The semester selects the roster, not a new scoring window.
export async function readProfiles(db: PrismaClient, ids: string[]) {
  const asOfMs = Date.now();
  const profiles = new Map<string, ProfileSummary>();
  if (!ids.length) return profiles;
  const first = await queryEffectiveStudentDimensions(db, { studentId: ids[0], asOfMs });
  const { dimensions, ruleVersion, rulesId } = first;
  profiles.set(ids[0], { dimensions, ruleVersion });
  if (!rulesId) {
    // The engine returns the same six unknown entries for everyone without a rule.
    for (const id of ids.slice(1)) profiles.set(id, { dimensions, ruleVersion });
    return profiles;
  }
  for (let i = 1; i < ids.length; i += 6) {
    await Promise.all(ids.slice(i, i + 6).map(async studentId => {
      const result = await queryEffectiveStudentDimensions(db, { studentId, rulesId, asOfMs });
      profiles.set(studentId, { dimensions: result.dimensions, ruleVersion });
    }));
  }
  return profiles;
}

export function summarizeDimensions(students: { dimensions: DimensionEntry[] }[]) {
  const keys = Object.keys(FORMAL_DIMENSION_META) as DimensionEntry["key"][];
  return keys.map(key => {
    const values = students.flatMap(student => student.dimensions.flatMap(d =>
      d.key === key && d.status === "published" && d.score !== null ? [d.score] : []
    )).sort((a, b) => a - b);
    const quantile = (p: number) => {
      if (!values.length) return null;
      const pos = (values.length - 1) * p;
      const lo = Math.floor(pos);
      const hi = Math.ceil(pos);
      return values[lo] + (values[hi] - values[lo]) * (pos - lo);
    };
    return {
      key, eligible: students.length, covered: values.length,
      mean: values.length ? values.reduce((a, b) => a + b, 0) / values.length : null,
      median: quantile(.5), q1: quantile(.25), q3: quantile(.75),
      distribution: [0, 20, 40, 60, 80].map(lo => ({ lo, count: values.filter(v => v >= lo && v < lo + 20).length })),
    };
  });
}

export async function readClassProfiles(db: PrismaClient, semesterId: string, classIds: string[]) {
  const roster = await db.studentClassEnrollment.findMany({
    where: { semesterId, classId: { in: classIds }, rosterStatus: "ACTIVE",
      class: { deletedAt: null }, semester: { deletedAt: null } },
    select: { classId: true, studentId: true },
  });
  const profiles = await readProfiles(db, roster.map(row => row.studentId));
  return new Map(classIds.map(id => {
    const students = roster.filter(row => row.classId === id).map(row => profiles.get(row.studentId)!);
    return [id, { ruleVersion: students[0]?.ruleVersion ?? null, dimensions: summarizeDimensions(students) }];
  }));
}

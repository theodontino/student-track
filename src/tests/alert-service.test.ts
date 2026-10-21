import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { getAlertDashboard } from "@/services/alert-service";

const marker = "VITEST-DASHBOARD-SCOPE";
let currentSemesterId = "";
let oldSemesterId = "";
let currentClassId = "";
let oldClassId = "";
let currentStudentIds: string[] = [];

beforeAll(async () => {
  const oldSemester = await prisma.semester.create({
    data: { name: `${marker} 往期`, startDate: "2099-01-01", endDate: "2099-08-31" },
  });
  const currentSemester = await prisma.semester.create({
    data: { name: `${marker} 当前`, startDate: "2099-07-01", endDate: "2099-08-31" },
  });
  oldSemesterId = oldSemester.id;
  currentSemesterId = currentSemester.id;
  const oldClass = await prisma.class.create({ data: { semesterId: oldSemester.id, code: `${marker}-OLD`, name: `${marker} 往期班` } });
  const currentClass = await prisma.class.create({ data: { semesterId: currentSemester.id, code: `${marker}-NOW`, name: `${marker} 当前班` } });
  oldClassId = oldClass.id;
  currentClassId = currentClass.id;

  const oldStudent = await prisma.student.create({
    data: { name: `${marker} 往期学生`, studentId: `${marker}-S0`, gender: "男", enrollments: { create: { semesterId: oldSemester.id, classId: oldClass.id } } },
  });
  const currentStudents = await Promise.all([
    prisma.student.create({ data: { name: `${marker} 甲`, studentId: `${marker}-S1`, gender: "男", enrollments: { create: { semesterId: currentSemester.id, classId: currentClass.id } } } }),
    prisma.student.create({ data: { name: `${marker} 乙`, studentId: `${marker}-S2`, gender: "女", enrollments: { create: { semesterId: currentSemester.id, classId: currentClass.id } } } }),
    prisma.student.create({ data: { name: `${marker} 丙`, studentId: `${marker}-S3`, gender: "男", enrollments: { create: { semesterId: currentSemester.id, classId: currentClass.id } } } }),
    prisma.student.create({ data: { name: `${marker} 考勤学生`, studentId: `${marker}-S-ATT`, gender: "女", enrollments: { create: { semesterId: currentSemester.id, classId: currentClass.id } } } }),
  ]);
  currentStudentIds = currentStudents.map((student) => student.id);
  const futureOnlyStudent = await prisma.student.create({
    data: { name: `${marker} 未来学生`, studentId: `${marker}-S4`, gender: "女", enrollments: { create: { semesterId: currentSemester.id, classId: currentClass.id } } },
  });
  const attentionLabel = await prisma.label.upsert({ where: { name: "AI内部关注：成绩表现" }, create: { name: "AI内部关注：成绩表现" }, update: {} });
  await prisma.studentLabel.create({ data: { studentId: currentStudents[0].id, labelId: attentionLabel.id } });

  const oldSession = await prisma.classSession.create({
    data: { code: "2099070101", semesterId: oldSemester.id, semesterNumber: 1, date: "2099-07-01", classId: oldClass.id },
  });
  const currentSession = await prisma.classSession.create({
    data: { code: "2099071001", semesterId: currentSemester.id, semesterNumber: 1, date: "2099-07-10", classId: currentClass.id },
  });
  const earlierCurrentSession = await prisma.classSession.create({
    data: { code: "2099070501", semesterId: currentSemester.id, semesterNumber: 2, date: "2099-07-05", classId: currentClass.id },
  });
  const futureSession = await prisma.classSession.create({
    data: { code: "2099073001", semesterId: currentSemester.id, semesterNumber: 2, date: "2099-07-30", classId: currentClass.id },
  });

  await prisma.attendance.create({ data: { sessionId: oldSession.id, studentId: oldStudent.id, present: true } });
  await prisma.sessionMetric.create({
    data: { sessionId: oldSession.id, studentId: oldStudent.id, date: oldSession.date, scoreA: 1, scoreB: 1, scoreC: 1, scoreD: 5, operator: "teacher" },
  });
  await prisma.attendance.createMany({
    data: currentStudents.map((student, index) => ({ sessionId: currentSession.id, studentId: student.id, present: index !== 3 })),
  });
  await prisma.attendance.create({ data: { sessionId: earlierCurrentSession.id, studentId: currentStudents[3].id, present: false } });
  await prisma.attendance.create({ data: { sessionId: futureSession.id, studentId: futureOnlyStudent.id, present: false } });
  await prisma.sessionMetric.create({
    data: { sessionId: futureSession.id, studentId: futureOnlyStudent.id, date: futureSession.date, scoreA: 1, scoreB: 1, scoreC: 1, scoreD: 0, operator: "teacher" },
  });
  const scores = [[1, 1, 1], [2, 2, 2], [5, 5, 5], [1, 1, 1]];
  for (let index = 0; index < currentStudents.length; index++) {
    await prisma.sessionMetric.create({
      data: {
        sessionId: currentSession.id,
        studentId: currentStudents[index].id,
        date: currentSession.date,
        scoreA: scores[index][0],
        scoreB: scores[index][1],
        scoreC: scores[index][2],
        scoreD: 5,
        operator: "teacher",
      },
    });
  }
  await prisma.communication.create({
    data: {
      sessionId: currentSession.id,
      studentId: currentStudents[0].id,
      target: "母亲",
      summary: "用于验证最近活动排序",
      createdAt: new Date("2099-07-20T00:00:00.000Z"),
    },
  });
});

afterAll(async () => {
  await prisma.classSession.deleteMany({ where: { semesterId: { in: [currentSemesterId, oldSemesterId] } } });
  await prisma.student.deleteMany({ where: { studentId: { startsWith: marker } } });
  await prisma.class.deleteMany({ where: { id: { in: [currentClassId, oldClassId] } } });
  await prisma.semester.deleteMany({ where: { id: { in: [currentSemesterId, oldSemesterId] } } });
  await prisma.label.deleteMany({ where: { name: "AI内部关注：成绩表现", students: { none: {} } } });
});

describe("semester-isolated alert dashboard", () => {
  it("selects the newer overlapping semester and excludes previous students", async () => {
    const dashboard = await getAlertDashboard({ now: new Date("2099-07-15T12:00:00.000Z") });
    expect(dashboard.semester?.id).toBe(currentSemesterId);
    expect(dashboard.totalStudents).toBe(4);
    expect(dashboard.studentRisks.every((risk) => !risk.studentName.includes("未来学生"))).toBe(true);
    expect(dashboard.attendanceReminders.every((reminder) => !reminder.studentName.includes("未来学生"))).toBe(true);
    expect(dashboard.classOverview).toEqual([
      expect.objectContaining({ name: `${marker} 当前班`, studentCount: 4 }),
    ]);
    expect(dashboard.studentAlerts.every((alert) => !alert.studentName.includes("往期学生"))).toBe(true);
    expect(dashboard.studentAlerts[0]).toMatchObject({
      studentId: currentStudentIds[0],
      class: `${marker} 当前班`,
    });
    expect(dashboard.studentRisks[0]).toMatchObject({
      studentId: currentStudentIds[0],
      level: "warning",
      qualitativeReasons: ["academic-performance"],
    });
    expect(dashboard.studentRisks[0].signals).toHaveLength(2);
    expect(dashboard.studentRisks.some((risk) => risk.studentId === currentStudentIds[3])).toBe(false);
    expect(dashboard.attendanceReminders).toEqual(expect.arrayContaining([
      expect.objectContaining({ studentId: currentStudentIds[3], absenceCount: 2, level: "attention" }),
    ]));
  });

  it("does not let a classroom-disabled node consume performance-risk coverage", async () => {
    const disabledSession = await prisma.classSession.create({
      data: {
        code: "2099070901",
        semesterId: currentSemesterId,
        semesterNumber: 3,
        date: "2099-07-09",
        classId: currentClassId,
        disabledMetrics: JSON.stringify(["A", "B", "C"]),
      },
    });
    const eligibleSessions = await Promise.all([
      prisma.classSession.create({
        data: { code: "2099071101", semesterId: currentSemesterId, semesterNumber: 4, date: "2099-07-11", classId: currentClassId },
      }),
      prisma.classSession.create({
        data: { code: "2099071201", semesterId: currentSemesterId, semesterNumber: 5, date: "2099-07-12", classId: currentClassId },
      }),
    ]);
    try {
      await prisma.sessionMetric.create({
        data: {
          sessionId: disabledSession.id,
          studentId: currentStudentIds[0],
          date: disabledSession.date,
          scoreA: null,
          scoreB: null,
          scoreC: null,
          scoreD: 5,
          operator: "teacher",
        },
      });
      for (const session of eligibleSessions) {
        await prisma.sessionMetric.createMany({
          data: currentStudentIds.map((studentId, index) => ({
            sessionId: session.id,
            studentId,
            date: session.date,
            scoreA: index === 0 ? 1 : 4,
            scoreB: index === 0 ? 1 : 4,
            scoreC: index === 0 ? 1 : 4,
            scoreD: 5,
            operator: "teacher" as const,
          })),
        });
      }

      const dashboard = await getAlertDashboard({
        semesterId: currentSemesterId,
        now: new Date("2099-07-15T12:00:00.000Z"),
      });
      const studentRisk = dashboard.studentRisks.find((risk) => risk.studentId === currentStudentIds[0]);
      expect(studentRisk?.signals.map((signal) => signal.type)).toContain("early-relative-performance");
    } finally {
      await prisma.classSession.deleteMany({ where: { id: { in: [disabledSession.id, ...eligibleSessions.map((session) => session.id)] } } });
    }
  });

  it("keeps enabled class dimensions when a record is unsuitable for composite risk", async () => {
    const before = await getAlertDashboard({ semesterId: currentSemesterId, now: new Date("2099-07-20T12:00:00Z") });
    const session = await prisma.classSession.create({ data: {
      code: "2099071601", semesterId: currentSemesterId, classId: currentClassId,
      semesterNumber: 6, date: "2099-07-16", disabledMetrics: '["B"]',
    } });
    try {
      await prisma.sessionMetric.createMany({ data: currentStudentIds.map((studentId) => ({
        studentId, sessionId: session.id, date: session.date,
        scoreA: 4, scoreB: 1, scoreC: 4, operator: "teacher",
      })) });
      const dashboard = await getAlertDashboard({ semesterId: currentSemesterId, now: new Date("2099-07-20T12:00:00Z") });
      expect(dashboard.classOverview.find((entry) => entry.classId === currentClassId)).toMatchObject({ avgA: 4, avgB: null, avgC: 4 });
      expect(dashboard.studentRisks.find((risk) => risk.studentId === currentStudentIds[0])?.signals)
        .toEqual(before.studentRisks.find((risk) => risk.studentId === currentStudentIds[0])?.signals);
    } finally {
      await prisma.classSession.delete({ where: { id: session.id } });
    }
  });

  it("uses an explicit past semester without current-student leakage", async () => {
    const dashboard = await getAlertDashboard({ semesterId: oldSemesterId, now: new Date("2099-07-15T12:00:00.000Z") });
    expect(dashboard.semester?.id).toBe(oldSemesterId);
    expect(dashboard.totalStudents).toBe(1);
    expect(dashboard.classOverview).toEqual([
      expect.objectContaining({ name: `${marker} 往期班`, studentCount: 1 }),
    ]);
    expect(dashboard.studentRisks).toEqual([]);
  });

  it("falls back to the semester containing the latest session between terms", async () => {
    const dashboard = await getAlertDashboard({ now: new Date("2100-01-01T12:00:00.000Z") });
    expect(dashboard.semester?.id).toBe(currentSemesterId);
  });

  it("does not expose a recycled class through the dashboard", async () => {
    await prisma.class.update({ where: { id: currentClassId }, data: { deletedAt: new Date() } });
    try {
      const dashboard = await getAlertDashboard({
        semesterId: currentSemesterId,
        now: new Date("2099-07-15T12:00:00.000Z"),
      });
      expect(dashboard.classOverview).toEqual([]);
      expect(dashboard.totalStudents).toBe(0);
      expect(dashboard.studentAlerts).toEqual([]);
    } finally {
      await prisma.class.update({ where: { id: currentClassId }, data: { deletedAt: null } });
    }
  });
});

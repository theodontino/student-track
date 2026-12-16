import { readPaperCatalogSummary } from "@/services/paper-catalog-service";
import { prisma } from "@/lib/prisma";
import { resolveLocalTeacherB4Authorization } from "./report-query-registry";
import { latestRenewals, renewalTotals } from "@/services/evaluation/business-workflows";
import { evidenceTimeAtOrBefore } from "@/services/evidence/time";
import { ServiceError } from "@/services/service-error";

type Attempt = {
  studentId: string;
  questionId: string;
  classId: string | null;
  sessionId: string | null;
  submissionStatus: string;
  classification: string;
  occurredAt: string;
  session: {
    classId: string | null;
    date: string;
    code: string;
    class: { name: string | null; code: string } | null;
  } | null;
};

// Same grain and ordering as the matrix. A later missing submission must also supersede an earlier answer.
function latestAttempts<T extends Attempt>(rows:T[], now: Date) {
  const latest = new Map<string, T>();
  for (const row of rows) {
    if (
      !row.sessionId ||
      !row.classId ||
      row.session?.classId !== row.classId ||
      !evidenceTimeAtOrBefore(row.occurredAt, now)
    )
      continue;
    latest.set(JSON.stringify([row.classId, row.sessionId, row.studentId, row.questionId]), row);
  }
  return Array.from(latest.values()).filter(row => row.submissionStatus === "submitted");
}

export function lessonSeries(rows: Attempt[], now: Date) {
  const latest = latestAttempts(rows, now);
  type Point = {
    id: string;
    classId: string;
    name: string;
    date: string;
    code: string;
    correct: number;
    submitted: number;
    prompted: number;
    incorrect: number;
    unknown: number;
  };
  const lessons = new Map<string, Point>();
  for (const row of latest.values()) {
    if (!row.sessionId || !row.classId || !row.session?.class || row.submissionStatus !== "submitted") continue;
    const point = lessons.get(row.sessionId) ?? {
      id: row.sessionId,
      classId: row.classId,
      name: row.session.class.name || row.session.class.code,
      date: row.session.date,
      code: row.session.code,
      correct: 0,
      submitted: 0,
      prompted: 0, incorrect: 0, unknown: 0,
    };
    point.submitted++;
    if (row.classification === "independent_correct") point.correct++;
    else if (row.classification === "prompted_correct") point.prompted++;
    else if (row.classification === "independent_wrong" || row.classification === "prompted_wrong") point.incorrect++;
    else point.unknown++;
    lessons.set(row.sessionId, point);
  }
  const series = new Map<string, Point[]>();
  for (const point of [...lessons.values()].sort(
    (a, b) => b.date.localeCompare(a.date) || b.code.localeCompare(a.code) || b.id.localeCompare(a.id),
  )) {
    const group = series.get(point.classId) ?? [];
    if (group.length < 8) group.push(point);
    series.set(point.classId, group);
  }
  return [...series.values()].map((points) => points.reverse());
}

export async function readDashboardReports(semesterId: string) {
  const semester = await prisma.semester.findFirst({
    where: { id: semesterId, deletedAt: null },
    select: { id: true },
  });
  if (!semester) throw new ServiceError("学期不可用", 404);
  const auth = await resolveLocalTeacherB4Authorization(semesterId);
  const [rows, cycles, catalog, marks, tasks, feedback] = await Promise.all([
    prisma.studentQuestionResponse.findMany({
      where: {
        classId: { in: auth.classIds },
        studentId: { in: auth.studentIds },
        session: {
          semesterId,
          classId: { in: auth.classIds },
          semester: { deletedAt: null },
          class: { deletedAt: null },
        },
      },
      orderBy: [{ occurredAt: "asc" }, { createdAt: "asc" }, { id: "asc" }],
      select: {
        studentId: true,
        student: { select: { name:true } },
        questionId: true,
        questionVersionId:true,
        classId: true,
        sessionId: true,
        submissionStatus: true,
        classification: true,
        occurredAt: true,
        session: { select: { classId: true, date: true, code: true, class: { select: { name: true, code: true } } } },
      },
    }),
    prisma.renewalCycle.findMany({
      where: { semesterId },
      orderBy: [{ confirmedAt: "desc" }, { id: "asc" }],
      select: {
        id: true,
        name: true,
        targetCount: true,
        scopeJson: true,
        targetRevisions: { orderBy: { revision: "desc" }, take: 1, select: { targetCount: true } },
        records: {
          select: {
            studentId: true,
            classId: true,
            revision: true,
            included: true,
            paymentStatus: true,
            intent: true,
          },
        },
      },
    }),
    readPaperCatalogSummary(),
    prisma.stepElementEncounter.count({
      where: {
        deletedAt: null,
        action: "marked",
        studentId: { in: auth.studentIds },
        session: { semesterId, classId: { in: auth.classIds } },
      },
    }),
    prisma.teacherTask.groupBy({
      by: ["status"],
      where: { classId: { in: auth.classIds }, plan: { semesterId } },
      _count: true,
    }),
    prisma.feedbackPlanItem.count({
      where: {
        plan: { semesterId, archivedAt: null, OR: [{ batchId: null }, { batch: { archivedAt: null } }] },
        classId: { in: auth.classIds },
        approvedAt: null,
        exportedAt: null,
        studentId: { in: auth.studentIds },
      },
    }),
  ]);
  const classes = new Set(auth.classIds);
  const renewal = cycles.flatMap((c) => {
    const ids: string[] = JSON.parse(c.scopeJson);
    if (!ids.length || !ids.every((id) => classes.has(id)) || c.records.some((r) => !classes.has(r.classId)))
      return [];
    const { paid, eligible } = renewalTotals(latestRenewals(c.records));
    return [
      {
        id: c.id,
        name: c.name,
        classId: ids[0],
        target: c.targetRevisions[0]?.targetCount ?? c.targetCount,
        paid,
        eligible,
      },
    ];
  });
  const tags = catalog.capability.map(({ tag, count }) => ({ tag, count })).sort((a, b) => b.count - a.count);
  const now = new Date();
  const series = lessonSeries(rows, now);
  const active = new Set(series.flat().map(point=>point.id));
  const answers = latestAttempts(rows, now).filter(row=>row.sessionId && active.has(row.sessionId));
  const questionIds = [...new Set(answers.map(row => row.questionId))];
  const tagsByQuestion = new Map<string, {dimension:string; tag:string; questionVersionId:string|null}[]>();
  for(let i=0; i<questionIds.length; i+=400) {
    const annotations = await prisma.questionAnnotation.findMany({
      where: {questionId:{in:questionIds.slice(i,i+400)},isActive:true,dimension:{in:["knowledge_point","capability"]}},
      select:{questionId:true,questionVersionId:true,dimension:true,tag:true},
    });
    for (const tag of annotations) {
      const group = tagsByQuestion.get(tag.questionId) ?? [];
      group.push(tag);
      tagsByQuestion.set(tag.questionId,group);
    }
  }
  const people = new Map<string,{id:string; name:string; sessionId:string; correct:number; count:number}>();
  const pairs = new Map<string,{sessionId:string; knowledge:string; capability:string; wrong:number; count:number}>();
  for (const row of answers) {
    const sessionId=row.sessionId!;
    const key=JSON.stringify([row.studentId,sessionId]);
    const person=people.get(key) ?? {id:row.studentId,name:row.student.name,sessionId,count:0,correct:0};
    person.count++;
    if(row.classification==="independent_correct") person.correct++;
    people.set(key,person);
    if(!["independent_correct","prompted_correct","independent_wrong","prompted_wrong"].includes(row.classification)) continue;
    const tags = tagsByQuestion.get(row.questionId)?.filter(a=>!a.questionVersionId || a.questionVersionId===row.questionVersionId) ?? [];
    const labels = (dim:string)=>new Set(tags.filter(a=>a.dimension===dim).map(a=>a.tag));
    for(const knowledge of labels("knowledge_point")) for(const capability of labels("capability")){
      const pairKey=JSON.stringify([sessionId,knowledge,capability]);
      const pair=pairs.get(pairKey) ?? {sessionId,knowledge,capability,wrong:0,count:0};
      pair.count++;
      if(row.classification==="independent_wrong" || row.classification==="prompted_wrong") pair.wrong++;
      pairs.set(pairKey,pair);
    }
  }
  return {
    research:{people:[...people.values()],pairs:[...pairs.values()]},
    series,
    renewal,
    tags,
    questionCount: catalog.nominal,
    verified: catalog.verified,
    newQuestions: catalog.newLast30Days,
    marks,
    feedback,
    pending: tasks.find((t) => t.status === "pending")?._count ?? 0,
    completed: tasks.find((t) => t.status === "completed")?._count ?? 0,
    annotated: catalog.annotated,
    teacherAnnotated: catalog.teacherAnnotated,
  };
}
export type DashboardReports = Awaited<ReturnType<typeof readDashboardReports>>;

import { NextRequest, NextResponse } from "next/server";
import { apiErrorBody, safeApiError } from "@/lib/api-errors";
import { prisma } from "@/lib/prisma";

// GET /api/semesters - list all semesters
export async function GET() {
  try {
    const semesters = await prisma.semester.findMany({
      where: { deletedAt: null },
      include: { sessions: { where: { OR: [{ classId: null }, { class: { deletedAt: null } }] }, orderBy: { date: "desc" } } },
      orderBy: { createdAt: "desc" },
    });
    return NextResponse.json(
      semesters.map((sem) => ({
        ...sem,
        sessionCount: sem.sessions.filter((session) => session.type === "REGULAR").length,
        checkpointCount: sem.sessions.filter((session) => session.type === "CHECKPOINT").length,
        sessions: undefined,
      }))
    );
  } catch (error) {
    console.error("[/api/semesters] error:", error);
    const failure = safeApiError(error, "获取学期列表失败");
    return NextResponse.json(apiErrorBody(failure), { status: failure.status });
  }
}

// POST /api/semesters - create a new semester
export async function POST(request: NextRequest) {
  try {
    const { name, startDate, endDate } = await request.json();
    if (!name || !startDate || !endDate) {
      return NextResponse.json({ error: "学期名称、起止日期为必填项" }, { status: 400 });
    }
    const semester = await prisma.semester.create({
      data: { name, startDate, endDate },
    });
    return NextResponse.json(semester, { status: 201 });
  } catch (error) {
    console.error("[/api/semesters] error:", error);
    const failure = safeApiError(error, "创建学期失败");
    return NextResponse.json(apiErrorBody(failure), { status: failure.status });
  }
}

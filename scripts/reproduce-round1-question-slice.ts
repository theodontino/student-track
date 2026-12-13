import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import process from "node:process";
import { sqliteFileUrl } from "../src/lib/sqlite-file-url";

const PROJECT_ROOT = process.cwd();
const ST_AGENT_BIN = path.join(PROJECT_ROOT, "bin", "st-agent.mjs");
const DEMO_TOKEN = "demo-round1-question-token-0123456789abcdef";

function runCliCall(agentUrl: string, payload: unknown): Promise<{ operation: string; state: string; resource: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [ST_AGENT_BIN, "call"], {
      cwd: PROJECT_ROOT,
      env: {
        ...process.env,
        STUDENT_TRACK_AGENT_URL: agentUrl,
        STUDENT_TRACK_AGENT_TOKEN: DEMO_TOKEN,
        STUDENT_TRACK_AGENT_DATA_DISCLOSURE_ACKNOWLEDGED: "1",
      },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.stdin.end(JSON.stringify(payload));
    child.once("close", (code) => {
      if (code !== 0) {
        reject(new Error(`st-agent call 失败 (code=${code}): ${stderr || stdout}`));
        return;
      }
      resolve(JSON.parse(stdout) as { operation: string; state: string; resource: Record<string, unknown> });
    });
  });
}

async function main() {
  const demoRoot = path.join("/tmp", `st-round1-demo-${Date.now()}`);
  const dbPath = path.join(demoRoot, "demo.db");
  fs.mkdirSync(demoRoot, { recursive: true, mode: 0o700 });
  fs.closeSync(fs.openSync(dbPath, "wx", 0o600));

  process.env.DATABASE_URL = sqliteFileUrl(dbPath);
  process.env.STUDENT_TRACK_RUNTIME_ROOT = demoRoot;
  process.env.STUDENT_TRACK_DATA_ROOT = path.join(demoRoot, "data");
  process.env.STUDENT_TRACK_ARCHIVES_ROOT = path.join(demoRoot, "archives");
  process.env.STUDENT_TRACK_MEDIA_ROOT = path.join(demoRoot, "student-media");
  process.env.STUDENT_TRACK_AGENT_ENABLED = "1";
  process.env.STUDENT_TRACK_AGENT_TOKEN = DEMO_TOKEN;

  const prismaCli = path.join(PROJECT_ROOT, "node_modules", "prisma", "build", "index.js");
  const migrate = spawnSync(process.execPath, [prismaCli, "migrate", "deploy"], {
    cwd: PROJECT_ROOT,
    env: process.env,
    encoding: "utf8",
  });
  if (migrate.status !== 0) {
    throw new Error(`prisma migrate deploy 失败: ${migrate.stderr || migrate.stdout}`);
  }

  const { prisma } = await import("../src/lib/prisma");
  const { agentAccessState } = await import("../src/lib/agent-access");
  const { agentCapabilities, AgentOperationSchema } = await import("../src/lib/agent-operations");
  const { runAgentOperation } = await import("../src/services/agent-workflow-service");
  const { buildQuestionResponseMatrix } = await import("../src/services/question-matrix-service");
  const {
    buildRound1ZhangSanAndLiSiResponses,
    buildSection5ResponseItems,
    buildSyntheticChemistryAssets,
    seedRound1QuestionWorkspace,
    seedSection5RegressionWorkspace,
  } = await import("../src/lib/question-bank/synthetic-chemistry-fixture");

  const server = createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
      res.setHeader("Content-Type", "application/json");
      if (reqUrl.pathname === "/api/questions/matrix" && req.method === "GET") {
        const classIds = reqUrl.searchParams.getAll("classIds").flatMap((v) => v.split(",")).filter(Boolean);
        const questionIds = reqUrl.searchParams.getAll("questionIds").flatMap((v) => v.split(",")).filter(Boolean);
        res.end(JSON.stringify(await buildQuestionResponseMatrix({ classIds, questionIds })));
        return;
      }
      const access = agentAccessState(req.headers.authorization ?? null);
      if (access !== "allowed") {
        res.statusCode = access === "disabled" ? 404 : 401;
        res.end(JSON.stringify({ state: "blocked", error: { code: access } }));
        return;
      }
      if (req.method === "GET") {
        res.end(JSON.stringify(agentCapabilities));
        return;
      }
      if (req.headers["x-st-agent-data-disclosure"] !== "acknowledged") {
        res.statusCode = 400;
        res.end(JSON.stringify({ state: "blocked", error: { code: "disclosure_required" } }));
        return;
      }
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const parsed = AgentOperationSchema.parse(JSON.parse(raw));
      res.end(JSON.stringify(await runAgentOperation(parsed)));
    } catch (err) {
      res.statusCode = 400;
      res.end(JSON.stringify({ state: "blocked", error: { message: err instanceof Error ? err.message : String(err) } }));
    }
  });

  server.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("未获取到本地演示端口");
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const agentUrl = `${baseUrl}/api/agent/v1`;

  try {
    const suffix = randomUUID().slice(0, 6);
    const assets = await buildSyntheticChemistryAssets();
    const r1 = await seedRound1QuestionWorkspace(prisma, suffix);

    // 1. 收题
    const ing = await runCliCall(agentUrl, {
      operation: "ingest_source_material",
      title: `合成化学试卷-${suffix}`,
      mimeType: "application/pdf",
      contentBase64: assets.pdfBuffer.toString("base64"),
      pageImagesBase64: [assets.page1PngBuffer.toString("base64"), assets.page2PngBuffer.toString("base64")],
    });
    const material = ing.resource.material as { id: string; sha256: string };
    const { storeQuestionAsset } = await import("../src/services/question-asset-storage");
    const diagram = await storeQuestionAsset(assets.apparatusPngBuffer, "diagram_crop", "image/png");
    const cap = await runCliCall(agentUrl, { operation: "capture_question", diagramAssetIds: [diagram.id], materialId: material.id, questionNo: "第 3 题", subject: "chemistry", level: "L2" });
    const q3 = cap.resource.question as { id: string };
    const v1 = cap.resource.version as { id: string; stemText: string; analysisStatus: string };
    const app = cap.resource.appearance as { id: string; hasCrossPage: boolean; hasSharedStem: boolean };
    assert.equal(app.hasCrossPage, true);
    assert.equal(app.hasSharedStem, true);
    assert.equal(v1.analysisStatus, "pending_supplement");

    // 2. 连作答
    await runCliCall(agentUrl, {
      operation: "record_question_responses",
      items: buildRound1ZhangSanAndLiSiResponses({
        workspace: r1, questionId: q3.id, questionVersionId: v1.id, sourceAppearanceId: app.id, assets, suffix,
      }),
    });

    // 3. 查证据 (0 FeedbackPlan)
    const feedbackPlanCount = await prisma.feedbackPlan.count();
    assert.equal(feedbackPlanCount, 0);
    const queried = await runCliCall(agentUrl, { operation: "query_questions", questionId: q3.id, classification: "prompted_correct" });
    assert.equal((queried.resource.items as unknown[]).length, 1);

    // 4. 留给下节课 (+0 使用次数, 未查到记录) & 撤销
    const sl = await runCliCall(agentUrl, { operation: "shortlist_question", targetSessionId: r1.futureSessionId, questionId: q3.id });
    assert.equal(sl.resource.actualUsageCount, 0);
    const usageCount = await prisma.questionUsageRecord.count({ where: { questionId: q3.id } });
    assert.equal(usageCount, 0);
    await runCliCall(agentUrl, { operation: "remove_shortlist_item", targetSessionId: r1.futureSessionId, questionId: q3.id });

    // 5. 幂等 + v1->v2 + 前后端矩阵一致
    const dupCap = await runCliCall(agentUrl, { operation: "capture_question", materialId: material.id, questionNo: "3" });
    assert.equal(dupCap.resource.deduplicated, true);
    const rev = await runCliCall(agentUrl, {
      operation: "revise_question_version",
      expectedVersionId: v1.id,
      questionId: q3.id,
      changeKind: "ocr_correction",
      stemText: v1.stemText.replaceAll("品红溶夜", "品红溶液"),
    });
    const v2 = rev.resource.version as { versionNumber: number };
    assert.equal(v2.versionNumber, 2);

    const cliMatrix = await runCliCall(agentUrl, { operation: "get_question_matrix", classIds: [r1.classId], questionIds: [q3.id] });
    const httpMatrix = await (await fetch(`${baseUrl}/api/questions/matrix?classIds=${r1.classId}&questionIds=${q3.id}`)).json();
    assert.deepEqual(cliMatrix.resource, httpMatrix);

    // §5 手算回归样本
    const s5 = await seedSection5RegressionWorkspace(prisma, suffix);
    await runCliCall(agentUrl, {
      operation: "record_question_responses",
      items: buildSection5ResponseItems({ workspace: s5, questionId: q3.id, questionVersionId: v1.id, sourceAppearanceId: app.id, suffix }),
    });
    const s5Matrix = await runCliCall(agentUrl, { operation: "get_question_matrix", classIds: [s5.classAId, s5.classBId], questionIds: [q3.id] });
    const s5Summary = s5Matrix.resource.summary as {
      independentCorrectRateBySubmitted: { display: string };
      independentCorrectRateByAssigned: { display: string };
      classificationCounts: Record<string, number>;
    };
    assert.equal(s5Summary.independentCorrectRateBySubmitted.display, "16/24");
    assert.equal(s5Summary.independentCorrectRateByAssigned.display, "16/26");
    assert.equal(s5Summary.classificationCounts.prompted_correct, 6);

    const sel = await runCliCall(agentUrl, {
      operation: "create_report_selection",
      filters: { classIds: [s5.classAId, s5.classBId], questionIds: [q3.id] },
      denominatorMode: "submitted",
    });
    const selectionId = sel.resource.selectionId as string;
    await runCliCall(agentUrl, {
      operation: "record_question_responses",
      items: [{
        idempotencyKey: `demo-late-${suffix}`,
        questionId: q3.id,
        questionVersionId: v1.id,
        sourceAppearanceId: app.id,
        studentId: s5.classBStudents[19]!.id,
        classId: s5.classBId,
        sessionId: s5.pastSessionBId,
        occurredAt: "2099-03-12",
        submissionStatus: "submitted",
        assistLevel: "independent",
        outcome: "correct",
        initialAnswerText: "补交：可逆化合漂白",
        score: 4,
        maxScore: 4,
      }],
    });
    const resolved = await runCliCall(agentUrl, { operation: "resolve_report_selection", selectionId });
    assert.equal(resolved.resource.dataChangedSinceSnapshot, true);

    console.log("ST 2.0 首轮闭环与 §5 回归复现成功：");
    console.log(`- 隔离运行目录: ${demoRoot}`);
    console.log(`- 原卷 SHA-256: ${assets.pdfSha256}`);
    console.log(`- 第 3 题 ID: ${q3.id} (版本 v1 -> v${v2.versionNumber})`);
    console.log(`- FeedbackPlan 数量: ${feedbackPlanCount}`);
    console.log(`- QuestionUsageRecord 增量: +${usageCount}`);
    console.log(`- §5 口径校验: 已交分母 ${s5Summary.independentCorrectRateBySubmitted.display} vs 已布置分母 ${s5Summary.independentCorrectRateByAssigned.display}, prompted_correct=${s5Summary.classificationCounts.prompted_correct}`);
    console.log(`- 选区快照引用: ${selectionId} (dataChangedSinceSnapshot=${String(resolved.resource.dataChangedSinceSnapshot)})`);
  } finally {
    await prisma.$disconnect();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (process.env.KEEP_DEMO_DIR !== "1") {
      fs.rmSync(demoRoot, { recursive: true, force: true });
      console.log(`- 已清理隔离目录: ${demoRoot}`);
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

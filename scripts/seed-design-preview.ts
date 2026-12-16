import { createHash } from "node:crypto";
import { lstat, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { PrismaLibSql } from "@prisma/adapter-libsql";
import sharp from "sharp";
import { productionCalibrationCandidate } from "../src/config/evaluation";
import { experimentalCreditFaceValues } from "../src/config/credit-rules";
import { PrismaClient, type Prisma } from "../src/generated/prisma/client";
import { PrepareLessonSchema } from "../src/lib/contracts/lesson-preparation";
import { canonicalJson, canonicalSha256 } from "../src/services/evaluation/canonical-hash";
import { readIdentityFact } from "../src/services/evaluation/episode-identity";
import { buildCuSulfuricAcidApparatusSvg } from "../src/lib/question-bank/synthetic-chemistry-assets";

const prefix = "example-preview-";
const semesterId = prefix + "semester";
const teacher = prefix + "teacher";
const now = new Date();
const day = (date: Date) => date.toISOString().slice(0, 10);
const offset = (days: number) => day(new Date(+now + days * 86_400_000));
const at = (date: string) => new Date(date + "T12:00:00.000Z");
const num = (i: number) => String(i).padStart(2, "0");
const hash = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex");
const json = JSON.stringify;
const factHash = (value: unknown) => canonicalSha256(JSON.parse(json(value)));

const classes = [
  { name: "高一化学·实验探究班", rates: [61, 77, 69, 80, 74, 88, 75, 91], size: 10 },
  { name: "高一化学·基础巩固班", rates: [72, 58, 81, 64, 87, 69, 83, 79], size: 9 },
  { name: "高一化学·思维进阶班", rates: [54, 67, 62, 78, 68, 82, 89, 84], size: 11 },
].map((klass, i) => ({ ...klass, id: prefix + "class-" + (i + 1), index: i + 1 }));

const names = [
  "张三", "李四", "王五", "赵六", "孙七", "周八", "吴九", "郑十", "钱一", "冯二",
  "陈三", "褚四", "卫五", "蒋六", "沈七", "韩八", "杨九", "朱十", "秦一",
  "许二", "何三", "吕四", "施五", "孔六", "曹七", "严八", "华九", "金十", "魏一", "陶二",
];
const topics = [
  "物质的量与溶液配制", "离子共存与离子方程式", "氧化还原与电子转移",
  "钠及其化合物", "氯及其化合物", "铁及其化合物",
  "硫及其化合物", "反应速率与实验探究", "证据推理与实验复盘",
];
const observations = [
  ["主动对比容量瓶与量筒的用途，并补记冷却至室温这一步。", "能用溶液体积解释浓度变化。", "整理了配制步骤，漏掉装液后的洗涤转移。"],
  ["独立列出两种检验方案，指出酸化试剂可能造成的干扰。", "先保留原液，再用对照管排查共存离子。", "能写出沉淀现象，方程式电荷仍需核对。"],
  ["用双线桥标出电子转移，并主动检查两端数字。", "能从氧化数变化找到氧化剂。", "先列半反应，再用电荷守恒核对。"],
  ["主动区分过氧化钠的供氧现象与反应中的电子转移。", "按顺序记录了温度、气泡与溶液颜色。", "能提出用带火星的木条检验气体。"],
  ["独立比较新制氯水与久置氯水，能指出光照变量。", "用干湿两种试纸设置一组清楚的对照。", "补出了稀释后指示剂颜色变化的条件。"],
  ["主动用空白对照排查铁离子检验中的试剂干扰。", "区分了实验现象和对现象的推断。", "根据颜色变化订正了铁的价态判断。"],
  ["用加热复色区分两种漂白机理，并写出观察顺序。", "在尾气吸收装置中指出了倒吸风险。", "完整复述了检验硫酸根前的酸化步骤。"],
  ["独立列出两种检验方案，指出酸化试剂可能造成的干扰。", "比较两组速率数据时主动核对温度和颗粒大小。", "复测时先写控制变量，再解释斜率差异。"],
];

type PreviewQuestion = {
  topic: number;
  level: string;
  kind: string;
  knowledge: string;
  capability: string;
  stemText: string;
  answerText: string;
  analysisText: string;
  options?: string[];
  diagram?: boolean;
};
function question(topic: number, level: string, kind: string, knowledge: string, capability: string, stemText: string, answerText: string, analysisText: string, options?: string[]): PreviewQuestion {
  return { topic, level, kind, knowledge: topics[topic] + " / " + knowledge, capability, stemText, answerText, analysisText, options };
}

const questions = [
  question(0,"L0","单选题","物质的量","模型认知","标准状况下，11.2 L 的 CO₂ 约含有多少摩尔二氧化碳分子？","B","标准状况下气体摩尔体积约为 22.4 L·mol⁻¹，物质的量为 11.2/22.4 mol。",["A. 0.25 mol","B. 0.50 mol","C. 1.00 mol","D. 2.00 mol"]),
  question(0,"L1","填空题","溶液配制","定量计算","配制 250.0 mL 0.200 mol·L⁻¹ 的 NaCl 溶液，需要称取多少克 NaCl？摩尔质量取 58.5 g·mol⁻¹。","2.93 g","n＝cV＝0.0500 mol，m＝nM＝2.925 g，按有效数字取 2.93 g。"),
  question(0,"L2","实验题","误差分析","证据推理","定容时俯视刻度线，最终的 NaCl 浓度偏高还是偏低？从溶质和总体积两方面解释。","偏高。溶质物质的量不变，实际体积偏小。","俯视时实际液面低于刻度线，物质的量不变，c＝n/V 增大。"),
  question(1,"L1","单选题","离子共存","证据推理","下列各组离子在无色透明水溶液中能大量共存的是哪一组？","C","Fe³⁺ 呈黄色，CO₃²⁻ 与 Ca²⁺ 产生沉淀，H⁺ 与 HCO₃⁻ 反应。",["A. Fe³⁺、K⁺、Cl⁻","B. Ca²⁺、Na⁺、CO₃²⁻","C. Na⁺、K⁺、NO₃⁻","D. H⁺、Cl⁻、HCO₃⁻"]),
  question(1,"L1","填空题","离子方程式","符号表达","将足量稀盐酸滴入 Na₂CO₃ 溶液。写出离子方程式。","CO₃²⁻ + 2H⁺ → CO₂↑ + H₂O","Na⁺ 和 Cl⁻ 是旁观离子，离子方程式两侧原子和电荷均守恒。"),
  question(1,"L2","实验题","离子检验","实验探究","某无色溶液含 Cl⁻，并可能含 SO₄²⁻。设计一组操作检验 SO₄²⁻，说明为何不适合先加稀硫酸酸化。","取样，用稀盐酸酸化后加 BaCl₂，出现白色沉淀说明含 SO₄²⁻。硫酸会引入待检离子。","稀盐酸用于排除碳酸根等干扰，Ba²⁺ 与 SO₄²⁻ 生成难溶 BaSO₄。"),
  question(2,"L0","单选题","氧化数","模型认知","KMnO₄ 中锰元素的氧化数是多少？","D","K 为 +1，O 为 −2，由化合物总体电中性得到 Mn 为 +7。",["A. +2","B. +4","C. +6","D. +7"]),
  question(2,"L1","多选题","氧化剂与还原剂","证据推理","在 2FeCl₂ + Cl₂ → 2FeCl₃ 中，下列说法正确的是哪些？","A、C","Fe 从 +2 升至 +3，Cl₂ 的 Cl 从 0 降至 −1。",["A. Fe²⁺ 被氧化","B. FeCl₂ 是氧化剂","C. Cl₂ 被还原","D. 每个 Fe²⁺ 得到 1 个电子"]),
  question(2,"L2","填空题","配平","符号表达","酸性溶液中 MnO₄⁻ 与 Fe²⁺ 反应，生成 Mn²⁺ 与 Fe³⁺。写出配平后的离子方程式。","MnO₄⁻ + 5Fe²⁺ + 8H⁺ → Mn²⁺ + 5Fe³⁺ + 4H₂O","Mn 从 +7 降至 +2，需 5 个 Fe²⁺ 各提供一个电子，最后配平氧、氢及电荷。"),
  question(3,"L0","单选题","钠的性质","宏微结合","钠投入少量水中，可观察到它浮在水面并熔成小球。下列解释符合观察的是哪一项？","B","钠密度比水小，反应放热且钠的熔点较低。",["A. 钠密度比水大","B. 钠与水反应放热","C. 生成的氢气使钠溶于水","D. 水在室温下电离完全"]),
  question(3,"L1","填空题","过氧化钠","符号表达","写出 Na₂O₂ 与 CO₂ 反应的化学方程式。","2Na₂O₂ + 2CO₂ → 2Na₂CO₃ + O₂","按钠、碳、氧三种元素的原子数守恒配平。"),
  question(3,"L2","实验题","焰色试验","实验探究","比较 NaCl 和 KCl 的焰色。如何减少上一次试验留下的离子对观察的干扰？","试验之间用盐酸清洗铂丝，再灼烧至火焰无色。钾可透过蓝色钴玻璃观察。","先验证空白铂丝无焰色，再蘸取样品。钴玻璃削弱黄色钠光对钾焰色的干扰。"),
  question(4,"L0","单选题","氯水成分","模型认知","新制氯水中使有色物质褪色的主要微粒是哪一种？","C","Cl₂ + H₂O ⇌ HCl + HClO，其中 HClO 具有强氧化性。",["A. Cl⁻","B. H⁺","C. HClO","D. H₂O"]),
  question(4,"L1","实验题","漂白对照","实验探究","同一氯气环境中，湿润有色试纸褪色而干燥有色试纸颜色基本不变。这一对照支持什么结论？","水参与产生显著漂白作用的过程。","两组只改变试纸的湿润程度，支持氯气需与水反应生成具有漂白作用的 HClO。"),
  question(4,"L2","推断题","氯水平衡","证据推理","同体积新制氯水分别在避光与光照条件下储存，光照组有效氯下降更快。写出相关变化并解释。","光照加快 HClO 分解：2HClO → 2HCl + O₂↑。","消耗 HClO 会影响氯气与水的平衡，故氯水应避光保存。"),
  question(5,"L0","单选题","价态检验","模型认知","向待测液滴加 KSCN 后出现血红色，说明溶液中存在何种离子？","D","SCN⁻ 与 Fe³⁺ 形成红色配合物。",["A. Na⁺","B. Mg²⁺","C. Fe²⁺","D. Fe³⁺"]),
  question(5,"L1","填空题","价态转化","符号表达","将过量铁粉加入 FeCl₃ 溶液，写出主要反应的离子方程式。","Fe + 2Fe³⁺ → 3Fe²⁺","单质铁失去两个电子，两个 Fe³⁺ 各得到一个电子。"),
  question(5,"L2","实验题","检验顺序","证据推理","某溶液可能同时含 Fe²⁺ 与 Fe³⁺。为了检验 Fe²⁺，为什么只测加氯水后是否出现红色不足以得出结论？","样品本身可能已经含有 Fe³⁺。须对原样和处理后分别测量，或改用能专门检验 Fe²⁺ 的方法。","加氯水后 Fe²⁺ 被氧化，但原有 Fe³⁺ 也会与 SCN⁻ 显色，应保留对照。"),
  question(6,"L1","单选题","二氧化硫性质","证据推理","SO₂ 使品红溶液褪色，轻微加热后可观察到什么现象？","A","SO₂ 与有色物质形成不稳定的无色物质，加热后分解，恢复红色。",["A. 恢复红色","B. 始终无色","C. 出现棕色沉淀","D. 立即变蓝"]),
  { ...question(6,"L2","图示实验题","二氧化硫制备与检验","图表解读","图示为铜与热浓硫酸反应及气体检验装置。指出 B 中可用于检验 SO₂ 漂白性的试剂，并写出实验室制取 SO₂ 的方程式。","B 中加入品红溶液。Cu + 2H₂SO₄（浓） → CuSO₄ + SO₂↑ + 2H₂O（加热）。","品红褪色且加热可复色；尾气中的 SO₂ 应进行吸收。"), diagram: true },
  question(6,"L3","推断题","硫的转化","综合分析","SO₂ 通入含碘的酸性水溶液后颜色变浅。若只根据褪色，能否认定属于 SO₂ 的可逆漂白？写出检验思路。","不能。碘被还原成 I⁻；可检验反应前后碘和碘离子的变化。","SO₂ 与碘发生氧化还原，其褪色机理区别于与品红暂时结合。"),
  question(7,"L0","单选题","速率影响因素","模型认知","其余条件相同，将同质量同纯度的 CaCO₃ 由块状换成粉末并加入足量盐酸。反应的初始速率怎么变化？","A","粉末有更大的总表面积，增大固液接触面积，初始速率增大。",["A. 增大","B. 减小","C. 不变","D. 无法比较"]),
  question(7,"L2","数据表题","数据解释","图表解读",[
    "两组反应仅改变反应温度，收集相同类型气体。根据前 30 s 的数据，哪组平均速率较快？",
    "",
    "| 组别 | 温度 / °C | 30 s 收集体积 / mL |",
    "| --- | --- | --- |",
    "| 甲 | 20 | 16 |",
    "| 乙 | 35 | 28 |",
  ].join("\n"),"乙组较快，前 30 s 平均速率约为 0.93 mL·s⁻¹。","乙为 28/30 mL·s⁻¹，甲为 16/30 mL·s⁻¹。这里只能比较该时间段的平均速率。"),
  question(7,"L3","实验题","控制变量","实验探究","设计实验验证温度对盐酸与碳酸钙反应速率的影响。写出自变量、两个控制变量及可量化的观测量。","自变量为温度。控制盐酸浓度和 CaCO₃ 的质量、颗粒大小，记录达到一定 CO₂ 体积所需的时间。","需在相同测量与气压条件下比较；可用恒温水浴稳定两组反应温度。"),
].map((q, i) => ({ ...q, id: prefix + "question-" + num(i + 1), versionId: prefix + "version-" + num(i + 1), appearanceId: prefix + "appearance-" + num(i + 1) }));

async function guardedTarget() {
  const databaseUrl = process.env.DATABASE_URL ?? "";
  const filename = databaseUrl.slice(5);
  const directory = path.dirname(filename);
  if (!databaseUrl.startsWith("file:") || path.basename(filename) !== "preview.db" ||
      !/^st-research-[A-Za-z0-9_.-]+$/.test(path.basename(directory)) ||
      path.dirname(directory) !== await realpath(tmpdir())) {
    throw new Error("Use a fresh st-research-*/preview.db directly under the resolved system temp directory.");
  }
  const file = await lstat(filename);
  if (await realpath(directory) !== directory || await realpath(filename) !== filename || !file.isFile() || file.nlink !== 1) {
    throw new Error("The preview must use its own physical directory and SQLite file.");
  }
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    const existing = await lstat(filename + suffix).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (existing) throw new Error("Close all connections and use a fresh migrated preview database.");
  }
  return { databaseUrl, mediaRoot: path.join(directory, "media") };
}

async function assertEmpty(db: Prisma.TransactionClient) {
  const tables = await db.$queryRaw<Array<{ name: string }>>`SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT GLOB 'sqlite_*'`;
  if (!tables.some((table) => table.name === "_prisma_migrations") || !tables.some((table) => table.name === "Student")) {
    throw new Error("Run prisma migrate deploy against the empty preview database first.");
  }
  for (const { name } of tables) {
    if (name === "_prisma_migrations") continue;
    if (!/^[a-zA-Z_][a-zA-Z_0-9]*$/.test(name)) throw new Error("Unexpected table name in preview database.");
    const [row] = await db.$queryRawUnsafe<Array<{ n: number }>>('SELECT EXISTS (SELECT 1 FROM "' + name + '") AS n');
    if (Number(row.n)) throw new Error("The preview database already contains application data.");
  }
}

async function seedBank(db: Prisma.TransactionClient, mediaRoot: string) {
  const assetFolder = path.join(mediaRoot, "question-assets");
  await mkdir(assetFolder, { mode: 0o700 });
  async function asset(id: string, bytes: Buffer, extension: string, kind: string, mimeType: string) {
    const metadata = extension === "png" ? await sharp(bytes).metadata() : null;
    await writeFile(path.join(assetFolder, id + "." + extension), bytes, { flag: "wx", mode: 0o600 });
    await db.questionAsset.create({ data: {
      id, assetKind: kind, mimeType, sizeBytes: bytes.length, sha256: hash(bytes),
      relativeLocator: "question-assets/" + id + "." + extension, width: metadata?.width, height: metadata?.height,
    } });
  }

  const diagramId = prefix + "diagram-sulfur";
  const apparatus = buildCuSulfuricAcidApparatusSvg()
    .replace("品红溶液</text>", "B</text>").replace("NaOH尾气吸收</text>", "C</text>");
  await asset(diagramId, await sharp(Buffer.from(apparatus)).png().toBuffer(), "png", "diagram_crop", "image/png");
  const materials = ["秋季讲义·基础概念", "课堂实验·现象与证据", "阶段测评·化学推理"];
  for (const [i, title] of materials.entries()) {
    const materialId = prefix + "material-" + (i + 1);
    const fileAssetId = prefix + "asset-source-" + (i + 1);
    const bytes = Buffer.from(json({ title, questions: questions.filter((_, j) => j % 3 === i).map((q) => ({ prompt: q.stemText, options: q.options ?? [] })) }));
    await asset(fileAssetId, bytes, "json", "source_material", "application/json");
    await db.sourceMaterial.create({ data: {
      id: materialId, fileAssetId, sha256: hash(bytes), title, sourceKind: "chem_qb_import", mimeType: "application/json", originNote: "固定合成演示题",
    } });
  }

  for (const [i, q] of questions.entries()) {
    const createdAt = at(offset(-2 - (i * 7) % 56));
    const source = i === 23 ? "ai" : "teacher";
    const analysisStatus = i === 23 ? "pending_supplement" : "complete";
    await db.question.create({ data: {
      id: q.id, currentVersionId: q.versionId, level: q.level, analysisStatus, createdAt, updatedAt: createdAt,
      versions: { create: {
        id: q.versionId, versionNumber: 1, changeKind: "initial_capture", createdBy: "teacher", stemText: q.stemText, optionsJson: json(q.options ?? []),
        answerText: q.answerText, analysisText: i === 23 ? null : q.analysisText, analysisStatus, diagramAssetIdsJson: json(q.diagram ? [diagramId] : []), createdAt,
      } },
      appearances: { create: {
        id: q.appearanceId, materialId: prefix + "material-" + (i % 3 + 1), locatorFingerprint: hash(q.id),
        questionNo: num(i + 1), sectionTitle: q.kind, maxScore: 4, createdAt,
      } },
    } });
    const tags = [
      { dimension: "knowledge_point", tag: q.knowledge },
      { dimension: "capability", tag: q.capability },
      { dimension: "question_type", tag: q.kind },
      { dimension: "difficulty", tag: ["基础", "常规", "综合", "拔高"][Number(q.level.slice(1))] },
      { dimension: "prerequisite_check", tag: "checked_none" },
    ];
    if (q.diagram) tags.push({ dimension: "image_semantics", tag: "verified_diagram" });
    await db.questionAnnotation.createMany({
      data: tags.map((item) => ({
        ...item, questionId: q.id, questionVersionId: q.versionId, source, createdAt,
        ...(item.dimension === "image_semantics" ? { targetPart: diagramId, description: "A 为铜与浓硫酸反应容器，B 为气体性质检验装置，C 吸收尾气。" } : {}),
      })),
    });
  }
}

const firstAnswers = [
  "C", "11.7 g", "偏低，溶质减少了。", "A", "CO₃²⁻ + H⁺ → CO₂ + H₂O", "先加稀硫酸，再加 BaCl₂。",
  "C", "A、D", "MnO₄⁻ + Fe²⁺ → Mn²⁺ + Fe³⁺", "D", "Na₂O₂ + CO₂ → Na₂CO₃", "直接换盐即可，无需清洗。",
  "A", "干燥空气使氯气失效。", "光照越强，氯水越稳定。", "C", "Fe + Fe³⁺ → Fe²⁺", "加氯水后红色就说明原样有 Fe²⁺。",
  "B", "B 中加入石灰水。", "能，所有褪色都是漂白。", "C", "甲，温度较低所以总量更大。", "温度和盐酸浓度同时改变。",
];

const sessionId = (c: number, lesson: number) => prefix + "session-" + c + "-" + num(lesson + 1);
const sessionDate = (lesson: number) => offset(lesson === 8 ? 3 : -52 + 7 * lesson);

const scoringRules = {
  ...productionCalibrationCandidate,
  version: prefix + "scoring-v1",
  policies: {
    ...productionCalibrationCandidate.policies,
    ability: { ...productionCalibrationCandidate.policies.ability, gain: 1.3 },
    relationship: { ...productionCalibrationCandidate.policies.relationship, gain: 1.4 },
  },
};
const scoringId = prefix + "rules";
const schoolId = prefix + "school";
const activationAt = at(offset(-54));
type ScoredDimension = "initiative" | "compliance" | "internal" | "ability";
const algorithmVersion = "b4-replay-v2";
const sessionSealSelection = {
  id: true, date: true, code: true, type: true, displayLabel: true, classId: true, semesterId: true,
} as const;
type PreviewStudent = { id: string; studentId: string; name: string };

async function seedProfiles(db: Prisma.TransactionClient, klass: typeof classes[number], students: PreviewStudent[]) {
  const sessions = await db.classSession.findMany({
    where: { classId: klass.id, semesterId, date: { lte: sessionDate(7) } },
    select: sessionSealSelection, orderBy: [{ date: "asc" }, { id: "asc" }],
  });
  for (const [studentIndex, student] of students.entries()) {
    const identityId = student.id + "-school";
    await db.studentSchoolIdentity.create({ data: {
      id: identityId, schoolId, studentId: student.id, grade: "高一", administrativeClass: "合成 " + klass.index + " 班",
      effectiveFrom: offset(-70), effectiveThrough: offset(53), evidenceRef: prefix + "school-roster", confirmedBy: teacher, confirmedAt: at(offset(-55)),
    } });
    await db.schoolExamResult.createMany({
      data: [0, 1, 2].map((exam, i) => {
        const examDate = sessions[exam * 3 + 1].date;
        const groupIndex = studentIndex * 3 + klass.index - 1;
        const rank = 29 + groupIndex * 5 + (i === 0 ? 47 - groupIndex : i === 1 ? 18 : (studentIndex % 5) * 4);
        return {
          id: student.id + "-exam-" + i, identityId, studentId: student.id, examKey: prefix + "chemistry-exam-" + i, revision: 1,
          status: "confirmed", examDate, examType: "校内阶段检测", subject: "化学", cohortScope: "school_grade",
          cohortKey: prefix + "school-grade-one", rankConvention: "competition", rank, participantCount: 260,
          rawScore: Math.round(95 - rank * .24), rawMaxScore: 100, evidenceRef: prefix + "exam-result-" + i,
          confirmedBy: teacher, confirmedAt: at(day(new Date(+at(examDate) + 86_400_000))),
        };
      }),
    });

    const scores: Prisma.EventAssessmentCreateManyInput[] = [];
    type ManifestEntry = {
      sessionId: string; sessionDate: string; state: "observed" | "unobserved" | "not_assigned";
      episodeKeys: string[]; sourceSeals: Record<string, string>;
      basicFulfilled?: boolean; basicCriteriaRef?: string; specialReviewComplete: boolean;
      specialTasks?: { taskKey: string; criteria: string; dueOn: string; state: "fulfilled" | "unfulfilled"; episodeKeys: string[]; evidenceRef: string }[];
    };
    const manifests: Record<"ability" | "relationship", ManifestEntry[]> = { ability: [], relationship: [] };
    const events = await db.event.findMany({ where: { studentId: student.id, session: { classId: klass.id, semesterId } } });
    const responses = await db.studentQuestionResponse.findMany({
      where: { studentId: student.id, classId: klass.id, session: { semesterId }, submissionStatus: "submitted" },
    });

    for (const [lesson, session] of sessions.entries()) {
      const createdAt = at(session.date);
      const event = events.find((item) => item.sessionId === session.id);
      const response = responses.find((item) => item.sessionId === session.id && item.assistLevel === "independent");
      const variation = (studentIndex * 5 + lesson * 3 + klass.index) % 7;
      function addScore(dimension: ScoredDimension, grade: number, kind: "event" | "question_response", row: typeof event | typeof response) {
        if (!row) return;
        const sessionFields = {
          id: session.id, classId: session.classId, semesterId: session.semesterId, date: session.date, semester: { deletedAt: null },
        };
        const source = {
          ...row, session: sessionFields, ...(kind === "question_response" ? { questionVersion: { questionId: (row as NonNullable<typeof response>).questionId } } : {}),
        };
        scores.push({
          studentId: student.id, episodeKey: kind + ":" + row.id, revision: 1, rulesId: scoringId,
          sourceHash: factHash({ kind, semesterId, row: source }),
          sourceVersion: kind === "event" ? row.createdAt.toISOString() : (row as NonNullable<typeof response>).questionVersionId + ":" + (row as NonNullable<typeof response>).updatedAt.toISOString(),
          eventId: kind === "event" ? row.id : null, responseId: kind === "question_response" ? row.id : null,
          dimension, rubricVersion: scoringRules.version, signedGrade: grade, assessorKind: "simulation",
          status: "pending", createdAt: BigInt(+createdAt),
        });
      }
      addScore("initiative", [3, 2, 1, 3, 4, 2, 3][variation], "event", event);
      addScore("compliance", [1, 2, 1, 3, 2, 0, 2][variation], "event", event);
      addScore("ability", [2, 4, 3, 2, 4, 1, 3][variation], "event", event);
      if (response) addScore("internal", response.outcome === "correct" ? 2 + variation % 3 : -1, "question_response", response);

      const abilityKey = event ? "event:" + event.id : null;
      const didFollow = variation !== 5;
      manifests.ability.push({
        sessionId: session.id, sessionDate: session.date, state: abilityKey ? "observed" : "unobserved",
        episodeKeys: abilityKey ? [abilityKey] : [], sourceSeals: abilityKey ? { [abilityKey]: factHash(event) } : {},
        basicFulfilled: Boolean(abilityKey) && didFollow, basicCriteriaRef: "能解释关键步骤并保留过程记录", specialReviewComplete: true,
        ...(lesson === 7 && abilityKey ? { specialTasks: [{
          taskKey: student.id + "-verify-variables", criteria: "复测能写明控制变量并解释差异", dueOn: session.date,
          state: didFollow ? "fulfilled" : "unfulfilled",
          episodeKeys: didFollow ? [abilityKey] : [], evidenceRef: prefix + "variable-review",
        }] } : {}),
      });

      const relationshipEntry: ManifestEntry = {
        sessionId: session.id, sessionDate: session.date, state: "not_assigned", episodeKeys: [], sourceSeals: {}, specialReviewComplete: true,
      };
      if ([0, 1, 3, 5, 7].includes(lesson)) {
        const message = [
          "家长确认收到错题建议，学生下一次能在复测题中独立说明订正过程。",
          "家长反馈已同学生核对本周计划，学生现场补记了尚未完成的二次练习。",
          "家庭确认收到实验复盘，并约定先由学生复述检验顺序再核对答案。",
          "家庭回访确认已按约定查看订正，下一次仍需追踪仪器选择的理由。",
        ][Math.floor(lesson / 2)];
        const communication = await db.communication.create({ data: {
          id: student.id + "-communication-" + lesson, studentId: student.id, sessionId: session.id,
          target: "家长", summary: message, occurredAt: session.date, createdAt,
        } });
        const fact = await readIdentityFact(db, { kind: "communication", id: communication.id }, now);
        if (!fact) throw new Error("Could not seal preview communication.");
        await db.communicationAssessment.create({ data: {
          studentId: student.id, communicationId: communication.id, rulesId: scoringId, revision: 1,
          status: "confirmed", grade: 1 + (variation % 4), sourceHash: fact.hash, evidenceRef: prefix + "communication-review",
          confirmedBy: teacher, confirmedAt: createdAt,
        } });
        Object.assign(relationshipEntry, {
          state: "observed", episodeKeys: [fact.key], sourceSeals: { [fact.key]: fact.hash },
          basicFulfilled: didFollow, basicCriteriaRef: "确认已收到反馈并核对上次约定",
        });
      }
      manifests.relationship.push(relationshipEntry);
    }

    await db.eventAssessment.createMany({ data: scores });
    await db.$executeRaw`
      UPDATE EventAssessment
      SET status = 'effective', effectiveAt = createdAt + 3600000, effectiveMultiplier = 1, approvalRef = ${prefix + "teacher-confirmed"}
      WHERE studentId = ${student.id} AND rulesId = ${scoringId} AND status = 'pending'
    `;
    for (const dimension of ["ability", "relationship"] as const) {
      for (const [windowIndex, start] of [0, 4].entries()) {
        const windowSessions = sessions.slice(start, start + 4);
        await db.evaluationOpportunityWindow.create({ data: {
          id: student.id + "-window-" + dimension + "-" + windowIndex, studentId: student.id, dimension,
          revision: windowIndex + 1, status: "confirmed", semesterId, classId: klass.id,
          from: windowSessions[0].date, through: windowSessions[3].date, scopeFingerprint: canonicalSha256(windowSessions),
          manifestJson: json(manifests[dimension].slice(start, start + 4)), evidenceRef: prefix + "opportunity-reviewed",
          confirmedBy: teacher, confirmedAt: at(offset(windowIndex === 0 ? -30 : -2)),
        } });
      }
    }
  }
}

async function seedClass(db: Prisma.TransactionClient, klass: typeof classes[number], students: PreviewStudent[]) {
  const { id: classId, index } = klass;
  await db.class.create({ data: { id: classId, semesterId, name: klass.name, code: "EXAMPLE-CHEM-" + index, nextLessonNumber: 10 } });
  await db.student.createMany({ data: students.map((student) => ({ ...student, gender: "未知" })) });
  await db.studentClassEnrollment.createMany({ data: students.map((student) => ({ semesterId, classId, studentId: student.id })) });

  for (const [lesson, topic] of topics.entries()) {
    await db.classSession.create({ data: {
      id: sessionId(index, lesson), classId, semesterId, semesterNumber: lesson * 3 + index, lessonNumber: lesson + 1,
      date: sessionDate(lesson), code: sessionDate(lesson).replaceAll("-", "") + num(index),
      displayLabel: "第" + (lesson + 1) + "讲 · " + topic, createdAt: at(offset(-54)),
    } });
  }

  const absences = new Map<string, number>();
  for (const [lesson, rate] of klass.rates.entries()) {
    const date = sessionDate(lesson);
    const id = sessionId(index, lesson);
    const createdAt = at(date);
    const bank = questions.filter((question) => question.topic === lesson);
    const roster = students.map((student, i) => ({ ...student, i, present: (i + lesson * 2 + index * 3) % 23 !== 22 }));
    const entries = roster.flatMap((student) => bank.map((question, qIndex) => {
      const rank = (student.i * 31 + lesson * 11 + qIndex * 23 + index * 7) % 53;
      return { student, question, qIndex, rank, missing: !student.present || (student.i * 5 + lesson + qIndex * 2 + index) % 61 === 35 };
    }));
    const ordered = entries.filter(({ missing }) => !missing).sort((a, b) => a.rank - b.rank);
    const correctId = new Set(ordered.slice(0, Math.round(ordered.length * rate / 100)).map(({ student, question }) => student.id + question.id));

    await db.attendance.createMany({ data: roster.map(({ id: studentId, present }) => ({ studentId, sessionId: id, present })) });
    await db.sessionMetric.createMany({ data: roster.map(({ id: studentId, i, present }) => {
      const missCount = (absences.get(studentId) ?? 0) + Number(!present);
      absences.set(studentId, missCount);
      const individual = entries.filter((row) => row.student.id === studentId && !row.missing);
      const successes = individual.filter(({ question }) => correctId.has(studentId + question.id)).length;
      return {
        studentId, sessionId: id, date, scoreA: present && individual.length ? Math.round(50 * successes / individual.length) / 10 : null,
        scoreB: present ? 3 + (i + lesson) % 3 : null, scoreC: present ? 3 + (i * 2 + lesson) % 3 : null,
        scoreD: Math.round(5 * (lesson + 1 - missCount) / (lesson + 1)), operator: "teacher", createdAt,
      };
    }) });
    await db.event.createMany({ data: roster.filter(({ present }) => present).map((student) => {
      const description = observations[lesson][student.i % 3];
      return {
        id: student.id + "-walk-" + lesson, studentId: student.id, sessionId: id,
        type: "课堂表现", description, rawText: description, createdAt,
      };
    }) });
    await db.studentQuestionResponse.createMany({ data: entries.map(({ student, question, qIndex, rank, missing }) => {
      const isCorrect = correctId.has(student.id + question.id);
      const prompted = !missing && !isCorrect && rank % 4 === 0;
      const effectiveCorrect = isCorrect || (prompted && rank % 8 === 0);
      const responseId = student.id + "-response-" + lesson + "-" + qIndex;
      const wrong = firstAnswers[questions.findIndex((q) => q.id === question.id)];
      return {
        id: responseId, idempotencyKey: responseId, questionId: question.id, questionVersionId: question.versionId,
        sourceAppearanceId: question.appearanceId, studentId: student.id, classId, sessionId: id, occurredAt: date,
        submissionStatus: missing ? "missing" : "submitted", assistLevel: missing ? "unknown" : prompted ? "prompted" : "independent",
        outcome: missing ? "ungraded" : effectiveCorrect ? "correct" : "wrong",
        classification: missing ? "missing" : prompted ? effectiveCorrect ? "prompted_correct" : "prompted_wrong" : isCorrect ? "independent_correct" : "independent_wrong",
        initialAnswerText: missing ? null : isCorrect ? question.answerText : wrong,
        revisedAnswerText: prompted && effectiveCorrect ? question.answerText : null,
        promptsJson: json(prompted ? [{ step: 1, promptText: "先回到题干核对实验条件，再用证据检查结论。", hintType: "reasoning_hint" }] : []),
        score: missing ? null : isCorrect ? 4 : effectiveCorrect ? 3 : 0, maxScore: 4,
        teacherComment: prompted ? "核对实验条件后再独立复测。" : null, createdAt, updatedAt: createdAt,
      };
    }) });
    await db.questionUsageRecord.createMany({ data: bank.map((q) => ({
      questionId: q.id, questionVersionId: q.versionId, sessionId: id, usageKind: lesson % 3 === 0 ? "retested" : "assigned", occurredAt: date, createdAt,
    })) });

    const elements = [[8, "O", "氧"], [17, "Cl", "氯"], [26, "Fe", "铁"], [16, "S", "硫"]] as const;
    await db.stepElementEncounter.createMany({ data: roster.filter((student) => student.present && (student.i + lesson) % 3 === 0).map((student) => {
      const [elementNumber, elementSymbol, elementName] = elements[(student.i + lesson) % elements.length];
      return {
        id: student.id + "-mark-" + lesson, encounterId: student.id + "-mark-" + lesson, sessionId: id,
        studentId: student.id, studentNumber: student.studentId, studentName: student.name,
        elementNumber, elementSymbol, elementName, action: "marked", occurredAt: createdAt.toISOString(), knowledgePointName: topics[lesson], createdAt,
      };
    }) });
  }

  const latest = sessionId(index, 7);
  const next = sessionId(index, 8);
  const lessonQuestions = [questions[2], questions[7], questions[17], questions[18]];
  const lessonInstructions = ["复测定容误差", "核对价态", "检验顺序", "迁移到褪色现象"];
  await db.lessonQuestionShortlistItem.createMany({ data: lessonQuestions.map((q, i) => ({
    id: next + "-shortlist-" + i, targetSessionId: next, questionId: q.id, pinnedVersionId: q.versionId, sortOrder: i,
    selectionReason: lessonInstructions[i],
  })) });
  const studentIds = students.map((s) => s.id).sort();
  const brief = PrepareLessonSchema.parse({
    operation: "prepare_lesson", targetSessionId: next, semesterGoal: "根据实验条件、观察现象和复测数据提出解释。",
    focusTags: ["证据推理"], studentIds,
    coveredPrerequisites: lessonQuestions.map(q=>q.knowledge), minutes: 90, targetCount: lessonQuestions.length, excludeSeen: false,
  });
  const lessonPlan = {
    title: "实验复盘与证据推理", brief, classId, semesterId, studentIds,
    walkMinutes: 18, carryMinutes: 8,
    activities: lessonQuestions.map((q, i) => ({
      questionId: q.id, versionId: q.versionId, role: ["入门诊断", "推理练习", "实验讲解", "出门测"][i],
      instruction: lessonInstructions[i], minutes: [10, 14, 24, 16][i], lock: "none",
    })),
    evidenceIds: [], memoryIds: [], annotationIds: {}, issues: [], entryOptions: [], backupCandidates: [], staleSlots: [],
    backupCandidatesSource: "recomputed_from_current_pool",
    origin: { selectionSnapshotId: null, responseId: null, sourceResponseIds: [], denominatorMode: null },
  };
  await db.agentCheckpoint.create({
    data: {
      jobId: "lesson:" + next, revision: 1, requestKey: next + "-checkpoint",
      snapshot: json({ lesson: lessonPlan, hash: factHash(lessonPlan) }),
    },
  });

  const dueDate = offset(3 + index);
  const lex = [
    ["核对两份硫酸根检验订正，记录酸化条件", "安排一次 5 分钟控制变量复测", "整理前后两次实验观察，补充教师短评"],
    ["确认氯水对照实验的记录顺序", "复核氧化数计算中的常见失误", "回收已完成的晚间练习"],
    ["复算表格题前 30 秒的平均速率", "准备两道解释反应条件的巩固题", "核查图示装置的尾气处理表达"],
  ][index - 1];
  const planId = klass.id + "-feedback";
  const feedbackAt = at(offset(-2));
  await db.feedbackPlan.create({ data: {
    id: planId, structureVersion:2, generationApproach:"restricted", displayName: "阶段反馈 · 实验数据与证据", type: "stage_trend", outputRequirement: "用课堂观察与复测记录说明一项进步、一个待核对点。",
    status: "reviewing", semesterId, classId, sessionId: latest, rangeStartSessionId: sessionId(index, 4),
    rangeEndSessionId: latest, inputFingerprint: hash(planId), createdAt: feedbackAt, updatedAt: feedbackAt,
    items: { create: students.slice(0, 4).map((student, i) => {
      const finalText = "本阶段能从现象和数据中提取关键信息。下次会复测酸化和对照顺序，并一起核对解释是否完整。";
      return {
        id: planId + "-item-" + i, studentId: student.id, classId, sessionId: latest, finalText, finalTextHash: hash(finalText),
        status: i === 3 ? "approved" : "needs_review", approvedAt: i === 3 ? feedbackAt : null, reviewMode: "teacher_edited",
        createdAt: feedbackAt, updatedAt: feedbackAt,
      };
    }) },
  } });
  await db.agentCheckpoint.create({data:{
    jobId:prefix+"after-class-"+klass.index,revision:1,requestKey:planId+"-handoff",
    snapshot:json({goal:klass.name+" · 课堂复盘与反馈",sessionIds:[latest],studentIds:students.map(s=>s.id),planIds:[planId],
      questions:klass.index===1?["实验复测需优先核对控制变量，是否按同题复测？"]:[],
      next:["核对反馈草稿与事实，等待教师确认。"],
      results:[0,1,2,3].map(i=>({kind:"feedback_item",ref:planId+"-item-"+i,version:"1",status:!i&&klass.index===1?"pending":"completed"}))})
  }});
  await db.teacherTask.createMany({ data: lex.map((action, i) => ({
    id: klass.id + "-task-" + i, planId, studentId: students[i].id, classId, action,
    dueType: "date", dueDate: i === 2 ? offset(-2) : dueDate, estimatedMinutes: 5 + i * 4,
    status: i === 2 ? "completed" : "pending", completedAt: i === 2 ? feedbackAt : null, approvedAt: feedbackAt, createdAt: feedbackAt,
  })) });
  for (const [i, title] of ["安排实验探究复测", "核对错题订正依据"].entries()) {
    const workKey = klass.id + "-intervention-" + i;
    await db.teachingWorkRecord.create({ data: {
      id: workKey, workKey, revision: 1, semesterId, studentId: students[i].id, kind: "intervention", status: i === 0 ? "planned" : "candidate",
      title, plan: "用同一评分标准核对一次独立作答，并记录学生对控制变量的解释。", changeReason: "本周实验复盘后的跟进安排",
      dueAt: at(dueDate), actorKind: i === 0 ? "teacher" : "agent", actorId: i === 0 ? teacher : prefix + "agent", recordedAt: feedbackAt,
    } });
  }

  const rosterSnapshot = students.map(({ id: studentId }) => ({ studentId, classId }));
  const cycleId = klass.id + "-renewal";
  const targetCount = [9, 7, 10][index - 1];
  const confirmedPaid = [6, 5, 8][index - 1];
  await db.renewalCycle.create({ data: {
    id: cycleId, requestKey: cycleId, requestHash: hash(cycleId), semesterId, name: klass.name + " · 寒假续班",
    startsOn: offset(-14), endsOn: offset(22), targetCount, scopeJson: json([classId]), rosterFingerprint: canonicalSha256(rosterSnapshot),
    confirmedBy: teacher, confirmedAt: at(offset(-14)),
  } });
  await db.renewalRecord.createMany({ data: students.map((student, i) => ({
    cycleId, studentId: student.id, classId, revision: 1, included: true, intent: i < confirmedPaid ? "intends_to_renew" : "unknown",
    paymentStatus: i < confirmedPaid ? "confirmed_paid" : i % 2 ? "not_paid" : "unknown",
    intentRef: i < confirmedPaid ? prefix + "parent-intent" : null, paymentRef: i < confirmedPaid || i % 2 ? prefix + "confirmed-payment-check" : null,
    changeReason: "教师核实当前进度（固定合成）", confirmedBy: teacher, confirmedAt: feedbackAt,
  })) });
  await db.renewalTargetRevision.create({ data: {
    cycleId, revision: 1, targetCount, reason: "本期冻结目标", confirmedBy: teacher, confirmedAt: at(offset(-14)),
  } });

  for (const [i, student] of students.entries()) {
    const month = sessionDate(7).slice(0, 7);
    const rewardSource = student.id + "-walk-7";
    const event = await db.event.findUnique({ where: { id: rewardSource }, select: { id: true } });
    if (event) await db.rewardEntry.create({ data: {
      studentId: student.id, period: month, sourceKey: rewardSource, sourceEventId: event.id,
      ruleSnapshot: json({ version: prefix + "element-awards", eventType: "课堂表现" }), points: 4 + (i * 3 + index) % 14,
      createdAt: feedbackAt,
    } });
    const commitmentId = student.id + "-commitment";
    const delivered = i % 3 !== 2;
    const deliveredAt = at(offset(-3 - i % 4));
    const effectiveDueAt = at(offset(delivered ? -2 : i % 2 ? 4 : -4));
    const deliverableKind = (["targeted_practice", "personalized_feedback", "simple_material_qa"] as const)[i % 3];
    const faceValue = experimentalCreditFaceValues.values[deliverableKind];
    const ruleVersion = experimentalCreditFaceValues.version;
    await db.teachingCommitment.create({ data: {
      id: commitmentId, sourceKey: commitmentId, studentId: student.id, action: lex[i % lex.length],
      dueDate: day(effectiveDueAt), effectiveDueAt, status: delivered ? "fulfilled" : effectiveDueAt < now ? "overdue" : "active",
      faceValue, deliverableKind, recipientKind: "student",
      promisedAt: at(offset(-14)), promiseConfirmedAt: at(offset(-14)), promiseConfirmedBy: teacher, promiseEvidenceRef: prefix + "promise-review",
      deliveryEvidenceRef: delivered ? prefix + "delivery-review" : null, deliveredAt: delivered ? deliveredAt : null,
      confirmedAt: delivered ? deliveredAt : null, confirmedBy: delivered ? teacher : null, ruleVersion, createdAt: at(offset(-14)),
    } });
    if (delivered) await db.creditLedgerEntry.create({ data: {
      studentId: student.id, commitmentId, entryKind: "delivery_settlement", delta: faceValue, faceValue,
      ruleVersion, idempotencyKey: commitmentId + "-settlement", occurredAt: deliveredAt, confirmedBy: teacher, confirmedAt: deliveredAt,
    } });
  }
  await seedProfiles(db, klass, students);
}

async function main() {
  const { databaseUrl, mediaRoot } = await guardedTarget();
  const db = new PrismaClient({ adapter: new PrismaLibSql({ url: databaseUrl }) });
  let ownsMedia = false;
  try {
    await db.$transaction(async (tx) => {
      await assertEmpty(tx);
      await mkdir(mediaRoot, { mode: 0o700 });
      ownsMedia = true;
      const year = now.getUTCFullYear();
      const season = now.getUTCMonth() > 6 || now.getUTCMonth() === 0 ? "秋季" : "春季";
      await tx.semester.create({ data: { id: semesterId, name: year + " " + season + "学期", startDate: offset(-70), endDate: offset(51) } });
      await tx.school.create({ data: { id: schoolId, name: "示例中学", region: "合成示例" } });
      await tx.scoringRuleVersion.create({ data: {
        id: scoringId, version: scoringRules.version, algorithmVersion, configJson: json(scoringRules),
        contentHash: hash(algorithmVersion + "\n" + canonicalJson(scoringRules)), createdAt: activationAt,
        activations: { create: { scopeKey: "global", activatedBy: teacher, activatedAt: activationAt, note: "固定合成演示规则" } },
      } });
      await seedBank(tx, mediaRoot);
      let start = 0;
      for (const klass of classes) {
        const students = names.slice(start, start + klass.size).map((name, i) => ({
          id: prefix + "student-" + klass.index + "-" + num(i + 1), name,
          studentId: "EXAMPLE-" + klass.index + num(i + 1),
        }));
        await seedClass(tx, klass, students);
        start += klass.size;
      }
    }, { timeout: 90_000 });
  } catch (error) {
    if (ownsMedia) await rm(mediaRoot, { recursive: true, force: true });
    throw error;
  } finally {
    await db.$disconnect();
  }
  console.log("Preview seeded: 3 classes, 30 students, 27 sessions and 24 questions.");
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});

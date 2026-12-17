import { afterEach, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { prisma } from "@/lib/prisma";
import {
  importTeachingFile,
  saveSection,
  teachingOutline,
  sectionHistory,
} from "@/services/teaching-documents";
import {
  importWebArchive,
  parseWebArchive,
} from "@/services/webarchive-intake";
import { network, editNetwork } from "@/services/question-network";
import {
  compareBudget,
  suggestions,
  calibrate,
} from "@/services/bank-planning";
import { examReport } from "@/services/question-exam-report";
import { libraryList, libraryWrite } from "@/services/bank-library";

const p = "test-network-rc-";
const term = (i: number) => ({ dimension: "knowledge_point", tag: p + i });
async function question(i: number) {
  const id = p + i,
    versionId = id + "v";
  await prisma.question.create({ data: { id, currentVersionId: versionId } });
  await prisma.questionVersion.create({
    data: {
      id: versionId,
      questionId: id,
      versionNumber: 1,
      changeKind: "initial_capture",
      stemText: p + i + " 解释实验方案中 SO₂ 的作用",
      answerText: "合成",
      analysisText: "元素守恒",
      createdBy: "teacher",
    },
  });
  await prisma.questionAnnotation.createMany({
    data: [
      term(i),
      { dimension: "prerequisite_check", tag: "checked_none" },
    ].map((t) => ({
      ...t,
      questionId: id,
      questionVersionId: versionId,
      source: "teacher",
    })),
  });
  return { questionId: id, versionId };
}
afterEach(async () => {
  await prisma.teachingDocument.deleteMany({
    where: { title: { startsWith: p } },
  });
  await prisma.questionResearchLink.deleteMany({
    where: { leftKey: { contains: p } },
  });
  await prisma.question.deleteMany({ where: { id: { startsWith: p } } });
});
it("stores directed concept links with cycle and concurrency checks; pins variants", async () => {
  const a = await question(1),
    b = await question(2);
  const command = {
    action: "link",
    active: true,
    note: "",
    revision: 0,
    relation: {
      type: "concept",
      kind: "requires",
      left: term(1),
      right: term(2),
    },
  };
  await editNetwork(command);
  await expect(editNetwork(command)).rejects.toMatchObject({ status: 409 });
  await expect(
    editNetwork({
      ...command,
      relation: { ...command.relation, left: term(2), right: term(1) },
    }),
  ).rejects.toMatchObject({ status: 409 });
  expect((await network({ terms: [term(2)] })).connections[0]).toMatchObject({
    direct: false,
    active: true,
  });
  await editNetwork({ ...command, active: false, revision: 1 });
  expect((await network({ terms: [term(1)] })).connections[0].active).toBe(
    false,
  );
  await editNetwork({
    ...command,
    relation: {
      type: "question",
      kind: "variant",
      left: [a.questionId, a.versionId],
      right: [b.questionId, b.versionId],
    },
  });
  expect((await network({ similarTo: a.questionId })).ids).toContain(
    b.questionId,
  );
  await prisma.question.update({
    where: { id: b.questionId },
    data: { currentVersionId: null },
  });
  expect((await network({ similarTo: a.questionId })).ids).not.toContain(
    b.questionId,
  );
});
it("indexes current full text, including short words, formula normalization and literal query syntax", async () => {
  const a = await question(1);
  for (const fullText of ["SO2", "解释", "实验方案"]) {
    expect((await network({ questionId: a.questionId, fullText })).total).toBe(
      1,
    );
  }
  expect(
    (await network({ questionId: a.questionId, fullText: '" OR "' })).total,
  ).toBe(0);
});
it("reports known whole-item marks only once per paper number and counts zero-hit papers", () => {
  const place = (v: string) => ({
    questionId: v,
    questionNo: "14",
    maxScore: 5,
    examHistory: [
      {
        versionId: v,
        paperKey: v,
        school: "test",
        district: p,
        year: 2025,
        kind: "月考",
      },
    ],
  });
  expect(
    examReport(
      new Map([
        ["a", [place("a"), place("a")]],
        ["b", [place("b")]],
      ]),
      new Map([
        ["a", "a"],
        ["b", "b"],
      ]),
      new Set(["a"]),
    )[0],
  ).toMatchObject({ points: 5, hits: 1, papers: 2, positions: 1 });
});
it("does not trim by topic alone, locks pinned items and identifies a true profile overlap", async () => {
  const a = await question(1),
    b = await question(2);
  const items = [
    { ...a, minutes: 6, locked: true },
    { ...b, minutes: 10 },
  ];
  const plan = { items, minutes: 9 };
  expect((await compareBudget(plan)).remaining).toBe(16);
  const ideas = await suggestions({ items: [a, b] });
  const picks = ideas
    .filter((i) => i.dimension === "exam_pattern")
    .map((i) => ({ ...i, index: undefined }))
    .map((i) => ({
      questionId: i.questionId,
      versionId: i.versionId,
      dimension: i.dimension,
      tag: i.tag,
      original: i.original,
      evidence: i.evidence,
    }));
  expect(picks.length).toBeGreaterThan(1);
  await calibrate({ action: "calibrate", items: picks });
  for (const q of [a, b]) {
    await prisma.questionAnnotation.updateMany({
      where: { questionId: q.questionId, dimension: "knowledge_point" },
      data: { tag: p + "shared" },
    });
    for (const dimension of [
      "integration",
      "response_format",
      "cognitive_level",
    ])
      await editNetwork({
        ...q,
        action: "annotate",
        dimension,
        part: "",
        tag: "合成",
      });
  }
  const result = await compareBudget(plan);
  expect(result.remaining).toBe(6);
  expect(result.rows[1]).toMatchObject({ compareWith: 1, merge: true });
  await editNetwork({
    ...b,
    action: "annotate",
    dimension: "cognitive_level",
    part: "",
    tag: "分析",
  });
  expect((await compareBudget(plan)).remaining).toBe(16);
});
it("keeps the original document, binds a version, handles stale edits and revokes sharing immediately", async () => {
  const a = await question(1);
  const bytes = Buffer.from("# 章\n原文\n## 节\n练习");
  const doc = await importTeachingFile(p + ".md", bytes, "outline");
  expect((await importTeachingFile(p + ".md", bytes, "outline")).reused).toBe(
    true,
  );
  const query = {
    operation: "get_teaching_outline" as const,
    documentId: doc.id,
  };
  const { sections } = await teachingOutline(query, true);
  expect(sections.map((s) => s.depth)).toEqual([1, 2]);
  expect(sections[1].ancestry[0].id).toBe(sections[0].sectionId);
  expect((await teachingOutline(query)).total).toBe(0);
  const edit = {
    sectionId: sections[0].sectionId,
    revision: 1,
    title: "test",
    body: "改稿",
    tags: ["test"],
    questions: [a],
    depth: 1,
    share: true,
  };
  await saveSection(edit);
  await expect(saveSection(edit)).rejects.toMatchObject({ status: 409 });
  expect(
    (await teachingOutline({ ...query, questionId: a.questionId })).sections[0]
      .body,
  ).toBeUndefined();
  expect(
    (await teachingOutline({ ...query, sectionId: edit.sectionId })).sections[0]
      .body,
  ).toBe("改稿");
  await saveSection({ ...edit, share: false, revision: 2 });
  expect((await teachingOutline(query)).total).toBe(0);
  await saveSection({ ...edit, sectionId: sections[1].sectionId, depth: 2 });
  expect((await teachingOutline(query)).sections[0].ancestry).toEqual([]);
  expect((await sectionHistory(edit.sectionId)).original).toContain("原文");
});
it("imports an offline card once, keeps scripts and user chrome out, and blocks missing images", async () => {
  const html =
    '<div>private-navigation</div><div class="animated-element"><span class="question-num">1</span><div class="stem">合成题<script>private-script</script><img src="https://example.invalid/x"></div><span class="option-info">甲</span><span class="option-info">乙</span></div>';
  const bytes = execFileSync(
    "python3",
    [
      "-c",
      "import sys,plistlib;sys.stdout.buffer.write(plistlib.dumps({'WebMainResource':{'WebResourceData':sys.stdin.buffer.read()}},fmt=plistlib.FMT_BINARY))",
    ],
    { input: html },
  );
  const [card] = await parseWebArchive(bytes);
  expect(JSON.stringify(card)).not.toContain("private-");
  expect(card.stem).toContain("[缺图]");
  const result = await importWebArchive(bytes);
  try {
    expect(result.added).toBe(1);
    expect((await importWebArchive(bytes)).added).toBe(0);
    const pending = await libraryList("pending", result.material.title, 0);
    const row = pending.items[0];
    await expect(
      libraryWrite({
        action: "publish",
        id: row.id,
        revision: 0,
        stem: card.stem,
        options: card.options,
        answer: "甲",
        analysis: "",
      }),
    ).rejects.toMatchObject({ status: 400 });
  } finally {
    await prisma.bankIntake.deleteMany({
      where: { materialId: result.material.id },
    });
    await prisma.sourceMaterial.delete({ where: { id: result.material.id } });
  }
});

it("isolates pending versioned tags, deduplicates and requires explicit atomic review", async () => {
  const { proposeTags, reviewTags, reviewQueue, readAnnotationBatch } =
    await import("@/services/tag-proposals");
  const pin = await question(90);
  try {
    const item = {
      ...pin,
      dimension: "exam_pattern",
      tag: "方法分析",
      targetPart: "(1)",
      evidence: "解释实验方案",
    };
    const input = {
      operation: "submit_annotation_candidates",
      items: [item, item, { ...item, dimension: "question_type" }],
    };
    await expect(
      proposeTags({ ...input, items: [{ ...item, source: "teacher" }] }),
    ).rejects.toThrow();
    expect((await proposeTags(input)).created).toBe(2);
    expect((await proposeTags(input)).created).toBe(0);
    const queue = (await reviewQueue()).filter(
      (r) => r.questionId === pin.questionId,
    );
    const id = queue.find((r) => r.dimension === "exam_pattern")!.id;
    const read = () =>
      readAnnotationBatch({
        operation: "read_annotation_batch",
        questionIds: [pin.questionId],
      });
    expect(JSON.stringify(await read())).not.toContain("方法分析");
    const accept = { id, decision: "accept", tag: "实验方案评价" };
    await expect(reviewTags([accept, accept])).rejects.toThrow();
    expect(JSON.stringify(await read())).not.toContain("实验方案评价");
    await reviewTags([accept]);
    const detail = (await read())[0];
    expect("annotations" in detail && detail.annotations).toContainEqual([
      "exam_pattern",
      "实验方案评价",
      "(1)",
      "teacher",
    ]);
    const second = queue.find((r) => r.id !== id)!.id;
    await prisma.question.update({
      where: { id: pin.questionId },
      data: { currentVersionId: null },
    });
    await expect(reviewTags([{ ...accept, id: second }])).rejects.toThrow();
    await reviewTags([{ id: second, decision: "reject" }]);
  } finally {
    await prisma.questionTagProposal.deleteMany({
      where: { questionId: pin.questionId },
    });
  }
});

it("reviews a pinned progression atomically and exposes teacher calibration for reuse", async () => {
  const {
    lookupTerms,
    proposeTags,
    proposeRelations,
    reviewQueue,
    reviewTags,
  } = await import("@/services/tag-proposals");
  const a = await question(91),
    b = await question(92);
  try {
    const pair = {
      ...a,
      peerQuestionId: b.questionId,
      peerVersionId: b.versionId,
      kind: "progression",
      evidence: "增加独立分析",
    };
    const send = (item: typeof pair) =>
      proposeRelations({
        operation: "submit_question_relations",
        items: [item],
      });
    await expect(
      send({ ...pair, peerVersionId: a.versionId }),
    ).rejects.toThrow();
    expect((await send(pair)).created).toBe(1);
    await proposeTags({
      operation: "submit_annotation_candidates",
      items: [
        {
          ...a,
          tag: "测试归并",
          dimension: "solution_method",
          evidence: "依据",
        },
      ],
    });
    const rows = (await reviewQueue()).filter(
      (r) => r.questionId === a.questionId,
    );
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.peer)?.category).toBe("题间关系");
    const accepted = rows.map((r) => ({
      decision: "accept",
      id: r.id,
      tag: r.peer ? r.tag : p + "守恒",
    }));
    await reviewTags(accepted);
    expect(
      (
        await lookupTerms({
          operation: "find_annotation_terms",
          search: p + "守恒",
        })
      ).terms[0].correctedFrom,
    ).toContain("测试归并");
    expect(
      await prisma.questionResearchLink.count({
        where: { kind: "progression", leftKey: { contains: a.questionId } },
      }),
    ).toBe(1);
    await send({
      ...b,
      peerQuestionId: a.questionId,
      peerVersionId: a.versionId,
      kind: "progression",
      evidence: "反向",
    });
    const reverse = (await reviewQueue()).find(
      (r) => r.questionId === b.questionId,
    )!;
    await expect(
      reviewTags([{ decision: "accept", id: reverse.id, tag: "progression" }]),
    ).rejects.toThrow(/循环/);
  } finally {
    await prisma.questionTagProposal.deleteMany({
      where: { questionId: { in: [a.questionId, b.questionId] } },
    });
  }
});

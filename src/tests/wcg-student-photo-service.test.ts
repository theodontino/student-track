import { getProductEdition } from "@/lib/product-edition";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import {
  importWcgStudentPhotoCandidate,
  listWcgStudentPhotoCandidates,
} from "@/services/wcg-student-photo-service";
import { TEST_FIXTURE } from "../../scripts/test-fixture-data";

let root = "";

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "student-track-wcg-photo-"));
  vi.stubEnv("STUDENT_TRACK_MEDIA_ROOT", root);
  vi.stubEnv("WECOMCATCH_API_BASE_URL", "http://127.0.0.1:3210");
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await prisma.studentPhoto.deleteMany({ where: { sourceId: "student-photo-synthetic" } });
  await fs.rm(root, { recursive: true, force: true });
});

it.runIf(getProductEdition() === "core")("Core blocks WCG student photo pull before accessing data", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  await expect(listWcgStudentPhotoCandidates()).rejects.toMatchObject({ code: "feature_unavailable" });
  expect(fetch).not.toHaveBeenCalled();
});

describe.runIf(getProductEdition() === "full")("WCG student photo pull", () => {
  it("lists teacher-selected candidates and imports one as a pending ST photo", async () => {
    const bytes = await sharp({
      create: { width: 240, height: 180, channels: 3, background: { r: 40, g: 90, b: 160 } },
    }).png().toBuffer();
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const handoff = {
      id: "student-photo-synthetic",
      fileId: "file:synthetic",
      studentId: TEST_FIXTURE.students[0].id,
      title: "synthetic-student.png",
      mimeType: "image/png",
      sizeBytes: bytes.byteLength,
      sha256,
      createdAt: "2099-12-02T00:00:00+00:00",
      state: "ready_for_student_track" as const,
    };
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      return new Response(JSON.stringify(url.endsWith("/content")
        ? { ...handoff, imageBase64: bytes.toString("base64") }
        : { items: [handoff], total: 1 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(listWcgStudentPhotoCandidates()).resolves.toMatchObject({ items: [handoff], total: 1 });
    const imported = await importWcgStudentPhotoCandidate({
      handoffId: handoff.id,
      studentId: handoff.studentId,
      expectedSha256: handoff.sha256,
    });
    expect(imported.photo).toMatchObject({
      studentId: handoff.studentId,
      sourceType: "wcg",
      sourceId: handoff.id,
      status: "pending",
    });
    expect(fetchMock).toHaveBeenCalledWith(
      expect.objectContaining({ hostname: "127.0.0.1", pathname: expect.stringContaining(handoff.id) }),
      expect.objectContaining({ method: "GET", redirect: "error" }),
    );
  });

  it("rejects a changed WCG student binding before writing", async () => {
    const handoff = {
      id: "student-photo-synthetic",
      fileId: "file:synthetic",
      studentId: "another-student",
      title: "synthetic-student.png",
      mimeType: "image/png",
      sizeBytes: 4,
      sha256: "a".repeat(64),
      createdAt: "2099-12-02T00:00:00+00:00",
      state: "ready_for_student_track",
      imageBase64: Buffer.from("test").toString("base64"),
    };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(handoff), {
      status: 200, headers: { "Content-Type": "application/json" },
    })));
    await expect(importWcgStudentPhotoCandidate({
      handoffId: handoff.id,
      studentId: TEST_FIXTURE.students[0].id,
      expectedSha256: handoff.sha256,
    })).rejects.toThrow("绑定已变化");
  });
});

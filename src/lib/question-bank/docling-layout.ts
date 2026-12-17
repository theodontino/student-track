import {getProductEdition} from "@/lib/product-edition";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";

const lineSchema = z.object({
  text: z.string(), page: z.number().int().positive(),
  x: z.number().finite(), y: z.number().finite(),
  width: z.number().finite().positive(), height: z.number().finite().positive(),
  kind: z.string(),
});
export const resultSchema = z.object({
  status: z.string(),
  pages: z.array(z.object({
    pageNumber: z.number().int().positive(),
    width: z.number().finite().positive(),
    height: z.number().finite().positive(),
  })).min(1),
  lines: z.array(lineSchema),
  visuals: z.array(lineSchema.omit({ text: true })),
  pageImages: z.array(z.string()).optional(),
});

export type DoclingLayout = z.infer<typeof resultSchema>;

function doclingHome(): string {
  return process.env.ST_DOCLING_HOME || path.join(os.homedir(), "Library", "Application Support", "Student Track", "Tools", "docling");
}

export function doclingAvailable(): boolean {
  if (getProductEdition()==="core"||process.env.STUDENT_TRACK_EDITION==="core"||process.env.NODE_ENV === "test") return false;
  const home = doclingHome();
  return existsSync(path.join(home, "venv", "bin", "python"))
    && existsSync(path.join(home, "cache", "models"));
}

export async function extractDoclingLayout(buffer: Buffer, renderPages: boolean): Promise<DoclingLayout> {
  const root = process.cwd();
  const home = doclingHome();
  const python = path.join(home, "venv", "bin", "python");
  const script = path.join(root, "scripts", "question-intake-docling.py");
  const models = path.join(home, "cache", "models");
  const child = spawn(python, [script], {
    cwd: root,
    env: {
      ...process.env,
      ST_DOCLING_MODELS: models,
      ST_DOCLING_RENDER: renderPages ? "1" : "0",
      HF_HOME: path.join(home, "cache", "huggingface"),
      HF_HUB_OFFLINE: "1",
      TRANSFORMERS_OFFLINE: "1",
    },
    stdio: ["pipe", "pipe", "ignore"],
  });
  const chunks: Buffer[] = [];
  let size = 0;
  let failed = false;
  const done = new Promise<DoclingLayout>((resolve, reject) => {
    const timeout = setTimeout(() => { failed = true; child.kill(); }, 120_000);
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > 60_000_000) { failed = true; child.kill(); return; }
      chunks.push(chunk);
    });
    child.once("error", () => { clearTimeout(timeout); reject(new Error("本机版面解析无法启动")); });
    child.once("close", (code) => {
      clearTimeout(timeout);
      if (failed || code !== 0) { reject(new Error("本机版面解析未完成")); return; }
      try { resolve(resultSchema.parse(JSON.parse(Buffer.concat(chunks).toString("utf8")))); }
      catch { reject(new Error("本机版面解析结果无效")); }
    });
  });
  child.stdin.on("error", () => undefined);
  child.stdin.end(buffer);
  return done;
}

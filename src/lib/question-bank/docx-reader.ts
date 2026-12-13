import path from "node:path";
import { inflateRawSync } from "node:zlib";

export interface DocxEmbeddedImage {
  key: string;
  filename: string;
  mimeType: string;
  buffer: Buffer;
}

export interface DocxLine {
  text: string;
  isTable: boolean;
}

export interface DocxReadResult {
  lines: DocxLine[];
  embeddedImages: DocxEmbeddedImage[];
  unsupportedMedia: string[];
}

interface XmlNode {
  tag: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  text: string;
}

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
};

const SUBSCRIPT_MAP: Record<string, string> = {
  "0": "₀", "1": "₁", "2": "₂", "3": "₃", "4": "₄",
  "5": "₅", "6": "₆", "7": "₇", "8": "₈", "9": "₉",
  "+": "₊", "-": "₋", "=": "₌", "(": "₍", ")": "₎",
};

const SUPERSCRIPT_MAP: Record<string, string> = {
  "0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴",
  "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹",
  "+": "⁺", "-": "⁻", "=": "⁼", "(": "⁽", ")": "⁾",
  "n": "ⁿ", "i": "ⁱ",
};

function toScriptText(value: string, map: Record<string, string>, fallbackPrefix: string): string {
  if (!value) return "";
  const chars = [...value];
  if (chars.every((ch) => ch in map)) {
    return chars.map((ch) => map[ch]).join("");
  }
  return `${fallbackPrefix}{${value}}`;
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&amp;/g, "&");
}

function localName(tag: string): string {
  const idx = tag.indexOf(":");
  return idx >= 0 ? tag.slice(idx + 1) : tag;
}

function attrByLocal(attrs: Record<string, string>, local: string): string | undefined {
  if (local in attrs) return attrs[local];
  for (const [k, v] of Object.entries(attrs)) {
    if (localName(k) === local) return v;
  }
  return undefined;
}

function parseAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  for (const match of raw.matchAll(attrRe)) {
    attrs[match[1]] = decodeXmlEntities(match[2] ?? match[3] ?? "");
  }
  return attrs;
}

function parseXml(xml: string): XmlNode {
  const root: XmlNode = { tag: "__root__", attrs: {}, children: [], text: "" };
  const stack: XmlNode[] = [root];
  const tokenRe = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<\/([A-Za-z_][\w:.-]*)\s*>|<([A-Za-z_][\w:.-]*)((?:\s+[A-Za-z_][\w:.-]*\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;

  for (const match of xml.matchAll(tokenRe)) {
    const parent = stack[stack.length - 1];
    if (match[1] !== undefined) {
      parent.children.push({ tag: "#text", attrs: {}, children: [], text: match[1] });
    } else if (match[2]) {
      for (let i = stack.length - 1; i > 0; i -= 1) {
        if (stack[i].tag === match[2]) {
          stack.length = i;
          break;
        }
      }
    } else if (match[3]) {
      const node: XmlNode = { tag: match[3], attrs: parseAttributes(match[4] ?? ""), children: [], text: "" };
      parent.children.push(node);
      if (match[5] !== "/") stack.push(node);
    } else if (match[6]) {
      parent.children.push({ tag: "#text", attrs: {}, children: [], text: decodeXmlEntities(match[6]) });
    }
  }
  return root;
}

export function extractZipEntries(buffer: Buffer): Map<string, Buffer> {
  let eocdOffset = -1;
  const minOffset = Math.max(0, buffer.length - 65_557);
  for (let i = buffer.length - 22; i >= minOffset; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) throw new Error("Invalid DOCX archive: missing EOCD");

  const entryCount = buffer.readUInt16LE(eocdOffset + 10);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);
  const entries = new Map<string, Buffer>();
  let cursor = cdOffset;

  for (let idx = 0; idx < entryCount && idx < 4000; idx += 1) {
    if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== 0x02014b50) break;
    const method = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const entryName = buffer.toString("utf8", cursor + 46, cursor + 46 + nameLen);
    cursor += 46 + nameLen + extraLen + commentLen;

    if (!entryName || entryName.includes("..") || uncompressedSize > 50 * 1024 * 1024) continue;
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== 0x04034b50) continue;
    const localNameLen = buffer.readUInt16LE(localOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const slice = buffer.subarray(dataStart, dataStart + compressedSize);
    if (method === 0) {
      entries.set(entryName, Buffer.from(slice));
    } else if (method === 8) {
      entries.set(entryName, inflateRawSync(slice));
    }
  }
  return entries;
}

function findFirst(node: XmlNode, targetLocal: string): XmlNode | null {
  for (const child of node.children) {
    if (localName(child.tag) === targetLocal) return child;
    const nested = findFirst(child, targetLocal);
    if (nested) return nested;
  }
  return null;
}

function collectText(node: XmlNode): string {
  if (node.tag === "#text") return node.text;
  return node.children.map(collectText).join("");
}

function renderOmml(node: XmlNode): string {
  const name = localName(node.tag);
  if (node.tag === "#text") return node.text;
  if (name === "t") return collectText(node);
  if (name === "sSub") {
    const base = node.children.find((c) => localName(c.tag) === "e");
    const sub = node.children.find((c) => localName(c.tag) === "sub");
    return `${base ? renderOmml(base) : ""}${toScriptText(sub ? renderOmml(sub) : "", SUBSCRIPT_MAP, "_")}`;
  }
  if (name === "sSup") {
    const base = node.children.find((c) => localName(c.tag) === "e");
    const sup = node.children.find((c) => localName(c.tag) === "sup");
    return `${base ? renderOmml(base) : ""}${toScriptText(sup ? renderOmml(sup) : "", SUPERSCRIPT_MAP, "^")}`;
  }
  if (name === "sSubSup") {
    const base = node.children.find((c) => localName(c.tag) === "e");
    const sub = node.children.find((c) => localName(c.tag) === "sub");
    const sup = node.children.find((c) => localName(c.tag) === "sup");
    return `${base ? renderOmml(base) : ""}${toScriptText(sub ? renderOmml(sub) : "", SUBSCRIPT_MAP, "_")}${toScriptText(sup ? renderOmml(sup) : "", SUPERSCRIPT_MAP, "^")}`;
  }
  if (name === "f") {
    const num = node.children.find((c) => localName(c.tag) === "num");
    const den = node.children.find((c) => localName(c.tag) === "den");
    return `(${num ? renderOmml(num) : ""})/(${den ? renderOmml(den) : ""})`;
  }
  if (name === "rad") {
    const base = node.children.find((c) => localName(c.tag) === "e");
    return `√(${base ? renderOmml(base) : ""})`;
  }
  return node.children.map(renderOmml).join("");
}

export function readDocxBuffer(buffer: Buffer): DocxReadResult {
  const entries = extractZipEntries(buffer);
  const docXml = entries.get("word/document.xml");
  if (!docXml) throw new Error("DOCX missing word/document.xml");

  const relsMap = new Map<string, string>();
  const relsXml = entries.get("word/_rels/document.xml.rels");
  if (relsXml) {
    const relsTree = parseXml(relsXml.toString("utf8"));
    const relRoot = findFirst(relsTree, "Relationships");
    for (const rel of relRoot?.children ?? []) {
      if (localName(rel.tag) === "Relationship" && rel.attrs.Id && rel.attrs.Target && rel.attrs.TargetMode !== "External") {
        const normalized = path.posix.normalize(path.posix.join("word", rel.attrs.Target));
        relsMap.set(rel.attrs.Id, normalized);
      }
    }
  }

  const embeddedImages: DocxEmbeddedImage[] = [];
  const imageCache = new Map<string, string>();
  const unsupportedMedia: string[] = [];

  const registerImage = (rId: string | undefined): string => {
    if (!rId) return "![缺图](docx-missing)";
    const cached = imageCache.get(rId);
    if (cached) return cached;
    const entryPath = relsMap.get(rId);
    const imgBuf = entryPath ? entries.get(entryPath) : undefined;
    if (!entryPath || !imgBuf) return `![缺图](docx-missing-${rId})`;
    const ext = path.posix.extname(entryPath).toLowerCase();
    const mimeType = IMAGE_MIME_BY_EXT[ext];
    if (!mimeType) {
      unsupportedMedia.push(entryPath);
      return `![缺图](docx-missing-${rId})`;
    }
    const key = `docx-img-${embeddedImages.length + 1}`;
    embeddedImages.push({ key, filename: path.posix.basename(entryPath), mimeType, buffer: imgBuf });
    const marker = `![图${embeddedImages.length}](${key})`;
    imageCache.set(rId, marker);
    return marker;
  };

  const renderNode = (node: XmlNode, vertAlign: "baseline" | "subscript" | "superscript"): string => {
    const name = localName(node.tag);
    if (name === "oMath" || name === "oMathPara") return renderOmml(node);
    if (name === "drawing" || name === "pict") {
      const blip = findFirst(node, "blip");
      const imgData = findFirst(node, "imagedata");
      const rId = attrByLocal(blip?.attrs ?? {}, "embed")
        ?? attrByLocal(blip?.attrs ?? {}, "link")
        ?? attrByLocal(imgData?.attrs ?? {}, "id");
      return registerImage(rId);
    }
    if (name === "t") {
      const raw = collectText(node);
      if (vertAlign === "subscript") return toScriptText(raw, SUBSCRIPT_MAP, "_");
      if (vertAlign === "superscript") return toScriptText(raw, SUPERSCRIPT_MAP, "^");
      return raw;
    }
    if (name === "tab") return "\t";
    if (name === "br" || name === "cr") return "\n";
    let nextAlign = vertAlign;
    if (name === "r") {
      const rPr = node.children.find((c) => localName(c.tag) === "rPr");
      const vertNode = rPr?.children.find((c) => localName(c.tag) === "vertAlign");
      const va = vertNode ? attrByLocal(vertNode.attrs, "val") : undefined;
      if (va === "subscript") nextAlign = "subscript";
      else if (va === "superscript") nextAlign = "superscript";
    }
    return node.children.map((c) => renderNode(c, nextAlign)).join("");
  };

  const docTree = parseXml(docXml.toString("utf8"));
  const body = findFirst(docTree, "body");
  const lines: DocxLine[] = [];
  for (const child of body?.children ?? []) {
    const name = localName(child.tag);
    if (name === "p") {
      lines.push({ text: renderNode(child, "baseline"), isTable: false });
    } else if (name === "tbl") {
      const rows = child.children
        .filter((c) => localName(c.tag) === "tr")
        .map((tr) => tr.children
          .filter((c) => localName(c.tag) === "tc")
          .map((tc) => tc.children.filter((c) => localName(c.tag) === "p").map((p) => renderNode(p, "baseline").trim()).filter(Boolean).join(" "))
          .join(" | "))
        .filter(Boolean);
      if (rows.length > 0) lines.push({ text: rows.join("\n"), isTable: true });
    }
  }
  return { lines, embeddedImages, unsupportedMedia };
}

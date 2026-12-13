import { createHash } from "node:crypto";
import sharp from "sharp";

export interface SyntheticChemistryAssets {
  apparatusSvgBuffer: Buffer;
  apparatusPngBuffer: Buffer;
  page1PngBuffer: Buffer;
  page2PngBuffer: Buffer;
  pdfBuffer: Buffer;
  pdfSha256: string;
  manualFallbackPngBuffer: Buffer;
  zhangSanAnswerPngBuffer: Buffer;
  liSiInitialAnswerPngBuffer: Buffer;
  liSiRevisedAnswerPngBuffer: Buffer;
}

export function buildCuSulfuricAcidApparatusSvg(): string {
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" width="520" height="220" viewBox="0 0 520 220">',
    '<rect width="520" height="220" fill="#ffffff" stroke="#cbd5e1" stroke-width="2" rx="8"/>',
    '<text x="16" y="24" font-family="sans-serif" font-size="14" font-weight="bold" fill="#0f172a">图1 Cu + 浓H₂SO₄ → SO₂ 发生与性质检验装置</text>',
    '<circle cx="95" cy="128" r="34" fill="#e0f2fe" stroke="#0369a1" stroke-width="2.5"/>',
    '<rect x="85" y="72" width="20" height="28" fill="#e0f2fe" stroke="#0369a1" stroke-width="2"/>',
    '<text x="64" y="132" font-family="sans-serif" font-size="12" fill="#0c4a6e">Cu+浓H₂SO₄</text>',
    '<polygon points="80,192 110,192 100,172 90,172" fill="#fb923c" stroke="#c2410c" stroke-width="1.5"/>',
    '<text x="68" y="208" font-family="sans-serif" font-size="11" fill="#7c2d12">加热 △</text>',
    '<polyline points="95,72 95,52 230,52 230,86" fill="none" stroke="#334155" stroke-width="2.5"/>',
    '<rect x="210" y="86" width="40" height="92" rx="14" fill="#fce7f3" stroke="#be185d" stroke-width="2"/>',
    '<text x="198" y="198" font-family="sans-serif" font-size="12" fill="#831843">品红溶液</text>',
    '<polyline points="242,86 242,52 385,52 385,86" fill="none" stroke="#334155" stroke-width="2.5"/>',
    '<rect x="365" y="86" width="40" height="92" rx="14" fill="#dcfce7" stroke="#15803d" stroke-width="2"/>',
    '<text x="348" y="198" font-family="sans-serif" font-size="12" fill="#14532d">NaOH尾气吸收</text>',
    '</svg>',
  ].join("");
}

async function svgToPng(svg: string): Promise<Buffer> {
  return sharp(Buffer.from(svg, "utf8")).png().toBuffer();
}

function encodePdfHexUtf16(text: string): string {
  const bytes: number[] = [];
  for (const ch of text) {
    const code = ch.charCodeAt(0);
    bytes.push((code >> 8) & 0xff, code & 0xff);
  }
  return `<${Buffer.from(bytes).toString("hex")}>`;
}

function buildMultipageChemPdf(pages: Array<Array<{ x: number; y: number; text: string }>>): Buffer {
  const chars = new Set<number>();
  for (const p of pages) {
    for (const ln of p) {
      for (const ch of ln.text) chars.add(ch.charCodeAt(0));
    }
  }
  const bfEntries = [...chars]
    .sort((a, b) => a - b)
    .map((code) => {
      const hex = code.toString(16).padStart(4, "0");
      return `<${hex}> <${hex}>`;
    });
  const cmap = [
    "/CIDInit /ProcSet findresource begin",
    "12 dict begin begincmap",
    "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
    "/CMapName /Adobe-Identity-UCS def",
    "/CMapType 2 def",
    "1 begincodespacerange",
    "<0000> <FFFF>",
    "endcodespacerange",
    `${bfEntries.length} beginbfchar`,
    ...bfEntries,
    "endbfchar",
    "endcmap CMapName currentdict /CMap defineresource pop end end",
  ].join("\n");

  const objects: string[] = [];
  const pageObjNums: number[] = [];
  const pageBaseObj = 6;
  for (let i = 0; i < pages.length; i += 1) pageObjNums.push(pageBaseObj + i * 2);

  objects.push("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
  objects.push(`2 0 obj\n<< /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(" ")}] /Count ${pages.length} >>\nendobj\n`);
  objects.push("3 0 obj\n<< /Type /Font /Subtype /Type0 /BaseFont /CustomFont /Encoding /Identity-H /DescendantFonts [5 0 R] /ToUnicode 4 0 R >>\nendobj\n");
  objects.push(`4 0 obj\n<< /Length ${Buffer.byteLength(cmap, "utf8")} >>\nstream\n${cmap}\nendstream\nendobj\n`);
  objects.push("5 0 obj\n<< /Type /Font /Subtype /CIDFontType0 /BaseFont /CustomFont /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 500 >>\nendobj\n");

  for (let i = 0; i < pages.length; i += 1) {
    const pObj = pageBaseObj + i * 2;
    const cObj = pObj + 1;
    const ops = pages[i]
      .map((ln) => `BT /F1 12 Tf 1 0 0 1 ${ln.x} ${ln.y} Tm ${encodePdfHexUtf16(ln.text)} Tj ET`)
      .join("\n");
    objects.push(`${pObj} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 3 0 R >> >> /Contents ${cObj} 0 R >>\nendobj\n`);
    objects.push(`${cObj} 0 obj\n<< /Length ${Buffer.byteLength(ops, "utf8")} >>\nstream\n${ops}\nendstream\nendobj\n`);
  }

  let out = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(out, "utf8"));
    out += obj;
  }
  const xrefOffset = Buffer.byteLength(out, "utf8");
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i += 1) {
    out += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(out, "utf8");
}

function buildExamPage1Svg(): string {
  const inner = buildCuSulfuricAcidApparatusSvg().replace(/^<svg[^>]*>|<\/svg>$/g, "");
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="1600" viewBox="0 0 1200 1600">',
    '<rect width="1200" height="1600" fill="#f8fafc"/>',
    '<text x="80" y="90" font-family="sans-serif" font-size="28" font-weight="bold" fill="#0f172a">合成化学试卷（SO₂ 制备与性质探究） 第1页</text>',
    '<text x="80" y="160" font-family="sans-serif" font-size="20" fill="#1e293b">1. 下列气体中属于酸性氧化物的是 SO₂。</text>',
    '<rect x="70" y="210" width="1060" height="320" fill="#ffffff" stroke="#94a3b8" rx="8"/>',
    '<text x="90" y="250" font-family="sans-serif" font-size="18" fill="#0f172a">【阅读】阅读下列材料回答第 2-3 题：某小组用 Cu 与浓 H₂SO₄ 共热制备 SO₂ 并利用如图1装置检验性质。</text>',
    `<g transform="translate(120,275)">${inner}</g>`,
    '<text x="80" y="610" font-family="sans-serif" font-size="20" fill="#1e293b">2. 写出反应方程式：Cu + 2H₂SO₄(浓) = CuSO₄ + SO₂↑ + 2H₂O。</text>',
    '<rect x="70" y="1180" width="1060" height="300" fill="#fffbeb" stroke="#d97706" stroke-dasharray="6,4" rx="8"/>',
    '<text x="90" y="1240" font-family="sans-serif" font-size="22" font-weight="bold" fill="#92400e">第 3 题：将生成的 SO₂ 气体通入品红溶夜中，如图1所示观察实验现象。</text>',
    '<text x="90" y="1310" font-family="sans-serif" font-size="20" fill="#1e293b">(1) 写出品红溶夜中观察到的现象，并说明原因。</text>',
    '</svg>',
  ].join("");
}

function buildExamPage2Svg(): string {
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="1600" viewBox="0 0 1200 1600">',
    '<rect width="1200" height="1600" fill="#f8fafc"/>',
    '<text x="80" y="80" font-family="sans-serif" font-size="24" font-weight="bold" fill="#0f172a">合成化学试卷 第2页（续第3题）</text>',
    '<rect x="70" y="120" width="1060" height="240" fill="#fffbeb" stroke="#d97706" stroke-dasharray="6,4" rx="8"/>',
    '<text x="90" y="180" font-family="sans-serif" font-size="20" fill="#1e293b">(2) 加热褪色后的溶液，颜色是否恢复？写出对应原理。</text>',
    '<text x="90" y="240" font-family="sans-serif" font-size="20" fill="#166534">【答案】品红褪色；加热后恢复红色，SO₂ 与有色物质化合生成不稳定无色物质。</text>',
    '</svg>',
  ].join("");
}

function buildSimpleLabelPngSvg(title: string, line1: string, line2: string, bg: string): string {
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="360" viewBox="0 0 800 360">',
    `<rect width="800" height="360" fill="${bg}" stroke="#64748b" stroke-width="2" rx="10"/>`,
    `<text x="36" y="68" font-family="sans-serif" font-size="24" font-weight="bold" fill="#0f172a">${title}</text>`,
    `<text x="36" y="140" font-family="sans-serif" font-size="20" fill="#1e293b">${line1}</text>`,
    `<text x="36" y="210" font-family="sans-serif" font-size="18" fill="#334155">${line2}</text>`,
    '</svg>',
  ].join("");
}

export async function buildSyntheticChemistryAssets(): Promise<SyntheticChemistryAssets> {
  const apparatusSvg = buildCuSulfuricAcidApparatusSvg();
  const apparatusSvgBuffer = Buffer.from(apparatusSvg, "utf8");
  const [
    apparatusPngBuffer,
    page1PngBuffer,
    page2PngBuffer,
    manualFallbackPngBuffer,
    zhangSanAnswerPngBuffer,
    liSiInitialAnswerPngBuffer,
    liSiRevisedAnswerPngBuffer,
  ] = await Promise.all([
    svgToPng(apparatusSvg),
    svgToPng(buildExamPage1Svg()),
    svgToPng(buildExamPage2Svg()),
    svgToPng(buildSimpleLabelPngSvg("拍照化学卷（无坐标兜底）", "4. 检验 SO₂ 气体应选用哪种试剂？", "A. 澄清石灰水  B. 品红溶液", "#fefce8")),
    svgToPng(buildSimpleLabelPngSvg("张三-第3题独立作答", "品红褪色；加热后恢复红色。", "机理：SO₂ 与品红化合生成不稳定无色物质，受热分解恢复。", "#ecfdf5")),
    svgToPng(buildSimpleLabelPngSvg("李四-第3题首次作答（有误）", "褪色直接解释为漂白，加热不恢复。", "（误将 SO₂ 化合漂白等同于 HClO 强氧化永久漂白）", "#fef2f2")),
    svgToPng(buildSimpleLabelPngSvg("李四-第3题提示后修订", "修订：SO₂ 为可逆化合漂白，加热恢复红色。", "（经教师提示后区分化合漂白与氧化漂白）", "#eff6ff")),
  ]);

  const pdfBuffer = buildMultipageChemPdf([
    [
      { x: 60, y: 740, text: "1. 下列气体中属于酸性氧化物的是 SO₂" },
      { x: 60, y: 690, text: "【阅读】阅读下列材料回答第 2-3 题：某小组用 Cu 与浓 H₂SO₄ 共热制备 SO₂，如图1所示。" },
      { x: 60, y: 640, text: "2. 写出反应的化学方程式：Cu + 2H₂SO₄(浓) = CuSO₄ + SO₂↑ + 2H₂O" },
      { x: 60, y: 180, text: "第 3 题：将生成的 SO₂ 气体通入品红溶夜中，如图1所示观察现象。" },
      { x: 60, y: 140, text: "(1) 写出品红溶夜中的颜色变化。" },
    ],
    [
      { x: 60, y: 740, text: "(2) 加热褪色后的溶液，颜色是否恢复？说明原因。" },
      { x: 60, y: 700, text: "【答案】品红褪色；加热后恢复红色，SO₂ 与有色物质化合生成不稳定无色物质。" },
    ],
  ]);

  return {
    apparatusSvgBuffer,
    apparatusPngBuffer,
    page1PngBuffer,
    page2PngBuffer,
    pdfBuffer,
    pdfSha256: createHash("sha256").update(pdfBuffer).digest("hex"),
    manualFallbackPngBuffer,
    zhangSanAnswerPngBuffer,
    liSiInitialAnswerPngBuffer,
    liSiRevisedAnswerPngBuffer,
  };
}

"""ST 本地 Word 排版。只读标准输入中的题面，不访问数据库或文件路径。"""
from __future__ import annotations
import base64, json, re, sys
from io import BytesIO
from typing import Optional
from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml.ns import qn
from docx.shared import Cm, Mm, Pt, RGBColor
MAX_IMG_WIDTH_CM = 13.5   # A4 版心约 17cm，留出边距与装订位
MAX_IMG_HEIGHT_CM = 16.0
SCREEN_DPI = 96.0         # PNG 无 dpi 信息时按屏幕 96dpi 折算物理尺寸

IMG_RE = re.compile(r"!\[[^\]]*\]\(([^)\s]+)\)")
LEADING_NUM_RE = re.compile(r"^\s*\d{1,3}\s*[．.、]\s*")
OPT_LINE_RE_TPL = r"(?:^|\n)\s*{k}\s*[．.、)）]"
_CN_FONT, _EN_FONT = "宋体", "Times New Roman"
def _init_document(title: str) -> Document:
    doc = Document()
    sec = doc.sections[0]
    sec.page_width, sec.page_height = Mm(210), Mm(297)          # A4
    sec.top_margin = sec.bottom_margin = Mm(20)
    sec.left_margin = sec.right_margin = Mm(18)
    style = doc.styles["Normal"]
    style.font.name, style.font.size = _EN_FONT, Pt(10.5)
    rpr = style.element.get_or_add_rPr()
    rfonts = rpr.get_or_add_rFonts()
    rfonts.set(qn("w:ascii"), _EN_FONT)      # 英文/数字走 Times New Roman
    rfonts.set(qn("w:hAnsi"), _EN_FONT)
    rfonts.set(qn("w:eastAsia"), _CN_FONT)   # 中文走宋体

    head = doc.add_paragraph()
    head.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run = head.add_run(title)
    run.font.size, run.font.bold, run.font.name = Pt(16), True, _CN_FONT
    run._element.rPr.rFonts.set(qn("w:eastAsia"), _CN_FONT)
    return doc



def _img_width_cm(path: BytesIO) -> Optional[float]:
    """按原始像素折算物理宽度，并夹在最大宽高之内（只缩小，不放大）。"""
    try:
        from PIL import Image
        with Image.open(path) as im:
            w_px, h_px = im.size
    except Exception:
        return None
    if not w_px or not h_px:
        return None
    w = min(w_px / SCREEN_DPI * 2.54, MAX_IMG_WIDTH_CM)
    return round(min(w, MAX_IMG_HEIGHT_CM * w_px / h_px), 2)


def _options_in_stem(stem: str, options: list[dict]) -> bool:
    """集合对齐：选项已在题干正文里就不要再单独排一遍，避免整页重复。"""
    keys = [str(o.get("key", "")).strip() for o in options if o.get("key")]
    if not keys:
        return False
    hits = sum(1 for k in keys if re.search(OPT_LINE_RE_TPL.format(k=re.escape(k)), stem))
    return hits >= max(1, len(keys) // 2)


# --- 正文渲染 ---
def _write_plain(par, text: str, size: float, bold: bool = False) -> None:
    for i, seg in enumerate(text.split("\n")):
        if i:
            par.add_run().add_break()
        if seg:
            r = par.add_run(seg)
            r.font.size, r.font.bold = Pt(size), bold


def _write_rich(par, text: str, size: float, bold: bool, stats: dict) -> None:
    """把 Markdown 图片标记就地换成真实位图；同一张图在本题内只嵌一次。"""
    pos = 0
    for m in IMG_RE.finditer(text or ""):
        _write_plain(par, text[pos:m.start()], size, bold)
        _embed_image(par, m.group(1), stats)
        pos = m.end()
    _write_plain(par, text[pos:], size, bold)


def _embed_image(par, rel: str, stats: dict) -> None:
    path = BytesIO(base64.b64decode(images[rel])) if rel in images else None
    if path is None:                      # 文件不在 assets 里：显式标注，不静默丢图
        stats["missing"].append(rel)
        return _write_plain(par, f"[图缺失 {rel}]", 9)
    if rel in stats["embedded"]:
        return _write_plain(par, "（图同上）", 9)
    width = _img_width_cm(path) or 8.0
    try:
        par.add_run().add_picture(path, width=Cm(min(width, MAX_IMG_WIDTH_CM)))
    except Exception:
        stats["missing"].append(rel)
        _write_plain(par, f"[图损坏 {rel}]", 9)
        return
    stats["embedded"].add(rel)


def _question_block(doc: Document, q: dict, no: int, mode: str, stats: dict) -> None:
    stem = LEADING_NUM_RE.sub("", q["stem"] or "")
    head = doc.add_paragraph()
    tag = head.add_run(f"{no}．{q['q_type'] or '未知'}")
    tag.font.size, tag.font.bold = Pt(11), True
    if q.get("section_title"):
        src = head.add_run(f"　[{q['section_title']}]")
        src.font.size, src.font.color.rgb = Pt(8.5), RGBColor(0x88, 0x88, 0x88)
    body = doc.add_paragraph()
    body.paragraph_format.space_after = Pt(2)
    _write_rich(body, stem, 10.5, False, stats)

    if (opts := q.get("options") or []) and not _options_in_stem(stem, opts):
        for o in opts:
            line = f"{o.get('key', '')}．{o.get('text', '')}"
            p = doc.add_paragraph()
            p.paragraph_format.left_indent = Cm(0.6)
            p.paragraph_format.space_after = Pt(0)
            _write_rich(p, line, 10.5, False, stats)

    if mode == "teacher":
        _answer_block(doc, q, stats)

    for _ in range(3 if mode == "student" else 1):   # 答题空行，方便手写
        doc.add_paragraph()


def _answer_block(doc: Document, q: dict, stats: dict) -> None:
    answer = (q.get("answer") or "").strip() or "（库中暂无答案）"
    tags = "、".join(q.get("tags") or [])
    for label, text in (("【答案】", answer), ("【解析】", (q.get("analysis") or "").strip() or "（无）"),
                        ("【知识点】", tags or "（无）")):
        p = doc.add_paragraph()
        p.paragraph_format.space_after = Pt(1)
        r = p.add_run(label)
        r.font.size, r.font.bold = Pt(10), True
        r.font.color.rgb = RGBColor(0x1F, 0x4E, 0x79)
        _write_rich(p, text, 9.5, False, stats)


data = json.load(sys.stdin)
mode = data["mode"]
doc = _init_document("化学练习" if mode == "student" else "化学练习（教师版）")
for n, q in enumerate(data["items"], 1):
    images = q["images"]
    stats = {"embedded": set(), "missing": []}
    _question_block(doc, q, n, mode, stats)
    if stats["missing"]:
        raise ValueError("missing diagram")
doc.save(sys.stdout.buffer)

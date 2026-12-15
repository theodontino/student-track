"""ST 本地 Word 排版。只读标准输入中的题面，不访问数据库或文件路径。"""
from __future__ import annotations
import base64, json, re, sys
from io import BytesIO
from pathlib import Path
from typing import Optional
from docx import Document
from docx.text.paragraph import Paragraph
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Mm, Pt, RGBColor

_HERE = str(Path(__file__).resolve().parent)
if _HERE not in sys.path:
    sys.path.insert(0, _HERE)
from bank_word_formula import write_formatted_text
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
    """把 Markdown 图片标记就地换成真实位图，并把公式转为 Word 上下标/符号；同一张图在本题内只嵌一次。"""
    pos = 0
    for m in IMG_RE.finditer(text or ""):
        write_formatted_text(par, text[pos:m.start()], size, bold, stats)
        _embed_image(par, m.group(1), stats)
        pos = m.end()
    write_formatted_text(par, text[pos:], size, bold, stats)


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


def _lesson_stem(doc, stem, stats):
    # Convert only rectangular pipe tables with an explicit delimiter row.
    lines = stem.split("\n")
    pos = 0
    while pos < len(lines):
        end = pos
        while end < len(lines) and re.fullmatch(r"\s*\|.*\|\s*", lines[end]) and "\\|" not in lines[end]:
            end += 1
        rows = [[cell.strip() for cell in row.strip()[1:-1].split("|")] for row in lines[pos:end]]
        if (len(rows) >= 3 and 1 < len(rows[0]) <= 8
                and all(len(row) == len(rows[0]) for row in rows)
                and all(re.fullmatch(r":?-{3,}:?", cell) for cell in rows[1])
                and not any(IMG_RE.search(row) for row in lines[pos:end])):
            table = doc.add_table(rows=0, cols=len(rows[0]))
            table.style = "Table Grid"
            for index, values in enumerate([rows[0], *rows[2:]]):
                row = table.add_row()
                tr_pr = row._tr.get_or_add_trPr()
                tr_pr.append(OxmlElement("w:cantSplit"))
                if index == 0:
                    tr_pr.append(OxmlElement("w:tblHeader"))
                for cell, value in zip(row.cells, values):
                    par = cell.paragraphs[0]
                    par.paragraph_format.keep_with_next = True
                    par.paragraph_format.space_after = Pt(2)
                    _write_rich(par, value, 10, index == 0, stats)
        else:
            end = max(pos + 1, end)
            par = doc.add_paragraph()
            par.paragraph_format.space_after = Pt(2)
            _write_rich(par, "\n".join(lines[pos:end]), 10.5, False, stats)
        pos = end


def _question_block(doc: Document, q: dict, no: int, mode: str, stats: dict, is_lesson=False) -> None:
    stem = LEADING_NUM_RE.sub("", q["stem"] or "")
    head = doc.add_paragraph()
    activity = q.get("activity") if mode == "teacher" else None
    if activity:
        head.paragraph_format.keep_with_next = True
    tag = head.add_run(f"{no}．{q['q_type'] or '未知'}")
    tag.font.size, tag.font.bold = Pt(11), True
    if activity:
        label = head.add_run(f"　{activity['role']} · {activity['minutes']} 分钟")
        label.font.bold = True
        label.font.color.rgb = RGBColor(0x1F, 0x4E, 0x79)
    if q.get("section_title"):
        src = head.add_run(f"　[{q['section_title']}]")
        src.font.size, src.font.color.rgb = Pt(8.5), RGBColor(0x88, 0x88, 0x88)
    if is_lesson:
        _lesson_stem(doc, stem, stats)
    else:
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
        if activity and activity["instruction"]:
            hint = doc.add_paragraph()
            hint.paragraph_format.keep_with_next = True
            _write_plain(hint, "【教学提示】", 10, True)
            _write_plain(hint, activity["instruction"], 10)
        _answer_block(doc, q, stats)

    student_lines = 4 if is_lesson else 3
    for _ in range(student_lines if mode == "student" else 1):   # 答题空行，方便手写
        doc.add_paragraph()

    if is_lesson:
        # Keep the prompt, answer space and guidance together where they fit.
        group = [head, *(Paragraph(el, doc) for el in head._p.itersiblings(qn("w:p")))]
        for par in group[:-1]:
            par.paragraph_format.keep_with_next = True


def _answer_block(doc: Document, q: dict, stats: dict) -> None:
    answer = (q.get("answer") or "").strip() or "（库中暂无答案）"
    tags = "、".join(q.get("tags") or [])
    for label, text in (("【答案】", answer), ("【解析】", (q.get("analysis") or "").strip() or "（无）"),
                        ("【知识点】", tags or "（无）")):
        if q.get("activity") and label == "【知识点】" and not tags:
            continue
        p = doc.add_paragraph()
        p.paragraph_format.space_after = Pt(1)
        r = p.add_run(label)
        r.font.size, r.font.bold = Pt(10), True
        r.font.color.rgb = RGBColor(0x1F, 0x4E, 0x79)
        _write_rich(p, text, 9.5, False, stats)


data = json.load(sys.stdin)
mode = data["mode"]
lesson = data.get("lesson")
title = lesson["title"] if lesson else (data.get("paperTitle") or "化学练习")
doc = _init_document(title if mode == "student" else title + "（教师版）")
if lesson and mode == "teacher":
    goal = doc.add_paragraph()
    goal.paragraph_format.keep_with_next = True
    _write_plain(goal, "【教学目标】", 11, True)
    _write_plain(goal, lesson["goal"], 11)
    times = [f"第{i}题 {a['minutes']} 分" for i, a in enumerate(lesson["activities"], 1)]
    total = sum(a["minutes"] for a in lesson["activities"])
    for key, name in (("walkMinutes", "巡堂"), ("carryMinutes", "处理遗留")):
        if key in lesson:
            times.append(f"{name} {lesson[key]} 分")
            total += lesson[key]
    schedule = doc.add_paragraph()
    schedule.paragraph_format.keep_with_next = True
    _write_plain(schedule, f"【课堂安排 · {total} 分钟】", 10.5, True)
    chunks = ["　".join(times[k:k + 4]) for k in range(0, len(times), 4)]
    _write_plain(schedule, "\n".join(chunks), 10)
for n, q in enumerate(data["items"], 1):
    if lesson and mode == "teacher":
        q = {**q, "activity": lesson["activities"][n - 1]}
    images = q["images"]
    stats = {"embedded": set(), "missing": [], "unrendered_formulas": []}
    _question_block(doc, q, n, mode, stats, bool(lesson or data.get("paperTitle")))
    if stats["missing"] or stats.get("unrendered_formulas"):
        parts = []
        if stats["missing"]:
            parts.append(f"missing/corrupt images: {', '.join(stats['missing'])}")
        if stats.get("unrendered_formulas"):
            parts.append(f"unrendered formulas: {', '.join(stats['unrendered_formulas'])}")
        sys.stderr.write(f"Question {n}: " + "; ".join(parts) + "\n")
        sys.exit(1)
doc.save(sys.stdout.buffer)

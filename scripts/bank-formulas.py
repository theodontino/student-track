"""Offline MathType recovery: require agreement between OLE and WMF.
No write access. Emit an internal plan on stdout for bank-formulas.ts.
"""

from __future__ import annotations
import collections, hashlib, json, re, sqlite3, struct, subprocess, sys, tempfile, zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import xml.etree.ElementTree as ET

NS = {
    "w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
    "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
    "v": "urn:schemas-microsoft-com:vml",
    "o": "urn:schemas-microsoft-com:office:office",
}
W_P = "{%s}p" % NS["w"]
W_OBJ = "{%s}object" % NS["w"]
W_T = "{%s}t" % NS["w"]

CONVERT_TIMEOUT = 15


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def load_rels(z: zipfile.ZipFile) -> dict[str, str]:
    root = ET.fromstring(z.read("word/_rels/document.xml.rels"))
    return {rel.get("Id"): rel.get("Target") for rel in root}


def scan_objects(z: zipfile.ZipFile) -> list[dict]:
    """按 body 顺序返回公式对象引用清单（不转换，纯定位）。"""
    rels = load_rels(z)
    root = ET.fromstring(z.read("word/document.xml"))
    body = root.find("w:body", NS)
    out: list[dict] = []
    for para_idx, p in enumerate(body.iter(W_P)):
        ctx = "".join(t.text or "" for t in p.iter(W_T))
        ctx = re.sub(r"\s+", " ", ctx).strip()[:120]
        for obj in p.iter(W_OBJ):
            img = obj.find(".//v:imagedata", NS)
            ole = obj.find(".//o:OLEObject", NS)
            out.append(
                {
                    "para_index": para_idx,
                    "obj_index": len(out),
                    "ole_part": rels.get(ole.get("{%s}id" % NS["r"]))
                    if ole is not None
                    else None,
                    "prog_id": ole.get("ProgID") if ole is not None else None,
                    "wmf_part": rels.get(img.get("{%s}id" % NS["r"]))
                    if img is not None
                    else None,
                    "context": ctx,
                }
            )
    return out


def convert_one(
    binary: Path, bin_bytes: bytes, tmp: Path, seq: int
) -> tuple[str | None, str | None]:
    """返回 (latex, error)。latex 为 None 时 error 必非 None。"""
    bin_path = tmp / f"obj{seq:06d}.bin"
    bin_path.write_bytes(bin_bytes)
    try:
        r = subprocess.run(
            [str(binary), "-f", str(bin_path)],
            check=False,
            capture_output=True,
            text=True,
            timeout=CONVERT_TIMEOUT,
        )
    except subprocess.TimeoutExpired:
        return None, f"timeout>{CONVERT_TIMEOUT}s"
    finally:
        bin_path.unlink(missing_ok=True)
    if r.returncode != 0:
        err = re.sub(r"\s+", " ", r.stderr).strip()[:200]
        return None, f"exit={r.returncode}: {err or '(no stderr)'}"
    latex = " ".join(r.stdout.split()).strip()
    if not latex:
        return None, "empty stdout"
    return latex, None


def records(buf):
    pos = 40 if buf.startswith(b"\xd7\xcd") else 18
    while pos + 6 <= len(buf):
        n, op = struct.unpack_from("<IH", buf, pos)
        if n < 3 or pos + 2 * n > len(buf):
            raise ValueError("Invalid WMF record size")
        yield op, buf[pos + 6 : pos + 2 * n]
        pos += 2 * n


def stream(z):
    rel = load_rels(z)
    out = []

    def walk(node):
        t = node.tag.split("}")[-1]
        if t == "object":
            out.append("§")
        elif t == "t":
            out.append(node.text or "")
        elif t in ("drawing", "pict"):
            for c in node.iter():
                if c.tag.split("}")[-1] not in ["blip", "imagedata"]:
                    continue
                rid = c.get("{%s}embed" % NS["r"]) or c.get("{%s}id" % NS["r"])
                ext = Path(rel.get(rid, "")).suffix.lower()
                if ext in [".wmf", ".emf"]:
                    out.append("¤")
                else:
                    out.append("◆")
                break
            else:
                out.append("◆")
        elif t == "tbl":
            for tr in node:
                if tr.tag.endswith("}tr"):
                    for i, tc in enumerate(tr.findall("w:tc", NS)):
                        if i:
                            out.append("|")
                        walk(tc)
        else:
            for c in node:
                walk(c)

    for child in ET.fromstring(z.read("word/document.xml")).find("w:body", NS):
        if child.tag.split("}")[-1] in ["p", "tbl"]:
            walk(child)
    return re.sub(r"\s", "", "".join(out))


def norm(s):
    return re.sub(
        r"\s",
        "",
        re.sub(r"!\[[^\]]*\]\([^)]+\)|\[IMAGE\]", "◆", s.replace("[FORMULA]", "§")),
    )


def runs(blob):
    font = None
    xy = None
    for op, b in records(blob):
        if op == 0x2FB:
            font = (
                b[18:].split(b"\0")[0].decode("gbk"),
                -struct.unpack_from("<h", b)[0],
                b[10],
            )
        if op == 0x214:
            xy = struct.unpack("<hh", b)[::-1]
        if op == 0xA32:
            y, x, n, flags = struct.unpack_from("<hhHH", b)
            s = b[8 : 8 + n]
            dx = struct.unpack(
                "<" + "h" * ((len(b) - 8 - n - n % 2) // 2), b[8 + n + n % 2 :]
            )
            yield font, xy, s, dx, flags
            if xy:
                xy = (xy[0] + sum(dx), xy[1])


sub = str.maketrans("0123456789+-()", "₀₁₂₃₄₅₆₇₈₉₊₋₍₎")
sup = str.maketrans("0123456789+-()", "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁽⁾")


def simplify(tex):
    s = re.sub(r"\\(?:mathrm|rm|left|right)\b|\s|\$", "", tex)
    s = s.replace(r"\%", "%").replace("⋅", "·").replace("−", "-")
    for _ in range(4):
        s = re.sub(r"(?<![_^])\{([a-zA-Z0-9+()\-]+)\}", r"\1", s)
    s = re.sub(
        r"([_^])\{([0-9+()\-]+)\}",
        lambda m: m[2].translate(sub if m[1] == "_" else sup),
        s,
    )
    return re.sub("[{}]", "", s)


sym = {
    186: "≡",
    215: "·",
    180: "×",
    173: "↑",
    174: "→",
    175: "↓",
    68: "Δ",
    176: "°",
    163: "≤",
    179: "≥",
    184: "÷",
    187: "≈",
}


def decode(b):
    if any(op in (0x213, 0x324) for op, _ in records(b)):
        return None
    return linear(glyphs(b))


def glyphs(b):
    chars = []
    for f, pos, bs, dx, fl in runs(b):
        if not f or not pos or fl or len(dx) != len(bs):
            return None
        name, size, it = f
        x, y = pos
        if name in ("宋体", "仿宋"):
            try:
                value = bs.decode("gbk")
            except UnicodeError:
                return None
            for ch in value:
                chars.append((x, y, size, ch))
                cnt = len(ch.encode("gbk"))
                x += sum(dx[:cnt])
                dx = dx[cnt:]
            continue
        for k, step in zip(bs, dx):
            ch = ""
            if name == "Times New Roman":
                ch = bytes([k]).decode("latin1")
            elif name == "Symbol":
                ch = sym.get(k, chr(k) if chr(k) in "()+-=[]<>~" else "")
            if not ch:
                return None
            chars.append((x, y, size, ch))
            x += step
    return chars


def linear(chars, extended_mode=False):
    if not chars:
        return None
    normal = collections.Counter(
        (y, n) for x, y, n, ch in chars if n >= 300 and ch not in "()"
    ).most_common(1)
    if not normal:
        if {n for x, y, n, ch in chars}.issubset({222, 224}) and sorted(
            {y for x, y, n, ch in chars}
        ) in ([244, 515], [276, 568]):
            normal = [((416, 384), 1)]
        else:
            return None
    y0, n0 = normal[0][0]
    out = ""
    for x, y, n, ch in sorted(chars, key=lambda c: (c[0] // 20, -c[1])):
        if n < 0.8 * n0:
            if extended_mode and y > y0 + 0.12 * n0 and ch in "Axyz":
                out += "_" + ch
                continue
            if abs(y - y0) < 0.12 * n0 or ch not in "0123456789+-()":
                return None
            ch = ch.translate(sub if y > y0 else sup)
        elif abs(y - y0) > 0.14 * n0 and ch not in "()":
            return None
        out += ch
    return out


def check(obj, z, cv):
    if "hash" not in obj or not (obj["wmf_part"] or "").endswith(".wmf"):
        return
    tex = cv[obj["hash"]][0]
    if not tex:
        return
    s = simplify(tex)
    v = decode(z.read("word/" + obj["wmf_part"]))
    if not v or not s:
        return
    if v.replace(" ", "").replace("~", "∼") == s.replace("\uef08", "").replace(
        "\uef01", ""
    ).replace("~", "∼"):
        return v.strip()


def locate(text, s):
    i = text.find(s)
    return i if i >= 0 and text.find(s, i + 1) < 0 else None


def at(text, s, i):
    # A unique exact substring containing the placeholder. Ambiguous short matches are rejected.
    offsets = set()
    for l in (0, 4, 12, 30, 90):
        for r in (0, 4, 12, 30, 90):
            a = max(0, i - l)
            b = min(len(s), i + 1 + r)
            if b - a < 10:
                continue
            k = locate(text, s[a:b])
            if k is not None:
                offsets.add(k + i - a)
    return offsets.pop() if len(offsets) == 1 else None


def positions(text, s):
    off = locate(text, s)
    return [
        off + i if off is not None else at(text, s, i)
        for i, ch in enumerate(s)
        if ch == "§"
    ]


def fraction(tex, blob):
    # One bar spanning the numerator and denominator. Reject mixed layouts.
    if tex.count(r"\frac") != 1:
        return
    prefix, rest = tex.split(r"\frac")
    parts = []
    for _ in range(2):
        rest = rest.lstrip()
        if not rest.startswith("{"):
            return
        depth = 0
        for i, ch in enumerate(rest):
            depth += (ch == "{") - (ch == "}")
            if depth == 0:
                parts.append(simplify(rest[1:i]))
                rest = rest[i + 1 :]
                break
        else:
            return
    expected = [simplify(prefix), *parts, simplify(rest)]
    if not all(parts) or any("\\" in x for x in expected):
        return
    lines = []
    start = None
    for op, v in records(blob):
        if op == 0x324:
            return
        if op == 0x214:
            start = struct.unpack("<hh", v)
        if op == 0x213:
            y, x = struct.unpack("<hh", v)
            if not start or y != start[0] or x <= start[1]:
                return
            lines.append((start[1], x, y))
            start = None
    if len(lines) != 1:
        return
    lo, hi, y = lines[0]
    groups = [[], [], [], []]
    for c in glyphs(blob) or []:
        x, row = c[:2]
        idx = 0 if x < lo else 3 if x >= hi else 1 if row < y else 2
        groups[idx].append(c)
    actual = [linear(g) if g else "" for g in groups]
    if actual == expected:
        a, b, c, d = actual
        return f"{a}(({b})/({c})){d}"


def extended(obj, z, cv):
    if "hash" not in obj or not (obj["wmf_part"] or "").endswith(".wmf"):
        return
    tex = cv[obj["hash"]][0]
    if not tex:
        return
    spaced = " ".join(simplify(part) for part in tex.split("\\ "))
    tex = tex.replace("\\ ", " ").replace("\uef01", "").replace("\uef08", "")
    blob = z.read("word/" + obj["wmf_part"])
    if r"\frac" in tex:
        return fraction(tex, blob)
    if any(op in (0x213, 0x324) for op, _ in records(blob)):
        return
    chars = glyphs(blob)
    if not chars:
        return
    # Only accept an explicit lower limit whose text and placement both match.
    condition = re.fullmatch(
        r"(.*?)\\mathop\s*\{\s*=\s*\}\s*\\limits_\{\s*([0-9℃高温Δ]+)\s*\}(.*)", tex
    )
    if condition:
        eq = [c for c in chars if c[3] == "="]
        if len(eq) != 1:
            return
        x, y, n, _ = eq[0]
        lower = sorted(c for c in chars if c[1] - y > n * 0.45)
        if (
            not lower
            or len({c[1] for c in lower}) != 1
            or any(c[2] >= n * 0.8 or abs(c[0] - x) > n for c in lower)
        ):
            return
        if "".join(c[3] for c in lower) != condition[2]:
            return
        lhs, rhs = simplify(condition[1]), simplify(condition[3])
        if (
            lhs
            and rhs
            and linear([c for c in chars if c not in lower]) == lhs + "=" + rhs
        ):
            return lhs + "=〔" + condition[2] + "〕" + rhs
        return
    s = simplify(tex)
    v = linear(chars, True)
    if v and s and "".join(v.split()) == s:
        if spaced.replace(" ", "") == s and " " in spaced:
            return spaced.strip()
        return v.strip().replace("_x", "ₓ")
    # Stacked indices at the left of an element. Compare each row independently.
    match = re.fullmatch(r"([₀-₉]+)([⁰¹²³⁴⁵⁶⁷⁸⁹]+)([A-Z][a-z]?)?", s)
    if match:
        small = [c for c in chars if c[2] in (222, 224)]
        base = [c for c in chars if c[2] >= 300]
        rows = sorted({c[1] for c in small})
        if len(small) + len(base) != len(chars) or rows not in ([244, 515], [276, 568]):
            return
        if base and min(c[0] for c in base) <= max(c[0] for c in small):
            return
        top, bottom = ["".join(c[3] for c in sorted(small) if c[1] == y) for y in rows]
        if (
            bottom.translate(sub),
            top.translate(sup),
            linear(base) if base else "",
        ) == (match[1], match[2], match[3] or ""):
            return s


def plan(db, media, docs, cv):
    for mid, doc in docs.items():
        single = {mid: doc}
        previous = {p["id"]: p for p in candidates(db, media, single, cv, False)}
        for p in candidates(db, media, single, cv, True):
            draft = p.pop("draft")
            if draft is not None:
                old = previous.get(p["id"])
                if (
                    not old
                    or old["publish"]
                    or json.loads(draft) != old["fields"]
                    or p["remaining"] >= old["remaining"]
                ):
                    continue
                p["restored"] = old["remaining"] - p["remaining"]
            yield p


def candidates(db, media, docs, cv, upgrade):
    for mid, (sha, loc, objs) in docs.items():
        with zipfile.ZipFile(media / loc) as z:
            if sha256_file(media / loc) != sha:
                raise ValueError("Document changed")
            text = stream(z).replace("．", ".")
            ids = {
                p: i for i, p in enumerate(m.start() for m in re.finditer("§", text))
            }
            if len(ids) != len(objs):
                raise ValueError("object alignment failed")
            vals = [
                check(o, z, cv) or (extended(o, z, cv) if upgrade else None)
                for o in objs
            ]
        for id, raw, issues, revision, draft in db.execute(
            "select id,originalJson,issues,revision,draft from BankIntake where materialId=? and issues like '%FORMULA%' and questionId is null and ((draft is null and revision=0) or (revision=1 and draft like '%[FORMULA]%'))",
            (mid,),
        ):
            row = json.loads(raw)
            t = norm(row["raw_text"]).replace("．", ".")
            search = text.replace("¤", "§")
            idx = positions(search, t)
            matched = [p for p in idx if p is not None]
            if matched != sorted(set(matched)):
                continue
            boundary = t.find("【答案】")
            tail = re.search("【(?:详解|分析|解析|解答|点评|点睛)】", t)
            split = tail.start() if tail else len(t)
            stem = row["stem"]
            opts = [
                x["key"] + ". " + x["text"] for x in json.loads(row["options_json"])
            ]
            trace = []
            eligible = [locate(search, t) is not None]

            def fix(field, kind):
                s = norm(field).replace("．", ".")
                a, b = 0, len(t)
                if boundary >= 0:
                    if kind in ("stem", "option"):
                        b = boundary
                    if kind == "answer":
                        a, b = boundary, split
                    if kind == "analysis":
                        a = split if tail else boundary
                part = t[a:b]
                pos = positions(part, s)
                matched = [p for p in pos if p is not None]
                if matched != sorted(set(matched)):
                    eligible[0] = False
                    return field
                n = iter(a + p if p is not None else None for p in pos)

                def repl(m):
                    p = next(n)
                    j = idx[t[:p].count("§")] if p is not None else None
                    key = ids.get(j)
                    trace.append(key)
                    return vals[key] if key is not None and vals[key] else m[0]

                return re.sub(r"\[FORMULA\]", repl, field)

            new = dict(
                stem=fix(stem, "stem"),
                answer=fix(row["answer"], "answer"),
                analysis=fix(row["analysis"], "analysis"),
                options=[fix(x, "option") for x in opts],
            )
            ok = eligible[0] and None not in trace and len(set(trace)) == len(idx)
            left = json.dumps(new).count("[FORMULA]")
            if left >= len(trace):
                continue
            publish = (
                ok
                and not left
                and json.loads(issues) == ["FORMULA_PLACEHOLDER"]
                and bool(new["answer"].strip() and new["analysis"].strip())
                and "[IMAGE]" not in str(new)
            )
            yield dict(
                id=id,
                revision=revision,
                fields=new,
                source=sha,
                trace=trace,
                publish=publish,
                remaining=left,
                draft=draft,
                restored=len(trace) - left,
            )


def main():
    dbpath, media, binary = map(Path, sys.argv[1:])
    media = media.resolve()
    if (
        sha256_file(binary)
        != "a9a6d2d2fe796f23e34eb38565b3504065b119acf5dbb1f0505f9d6d574ff0bd"
    ):
        raise ValueError("Unrecognized converter build")
    db = sqlite3.connect(dbpath.resolve().as_uri() + "?mode=ro", uri=True)
    db.execute("BEGIN")
    allobj = {}
    docs = {}
    for mid, sha, loc in db.execute(
        "select distinct s.id,s.sha256,a.relativeLocator from BankIntake b join SourceMaterial s on b.materialId=s.id join QuestionAsset a on a.id=s.fileAssetId where b.questionId IS NULL AND ((b.draft IS NULL AND b.revision=0) OR (b.revision=1 AND b.draft LIKE '%[FORMULA]%')) AND b.issues like '%FORMULA%'"
    ):
        p = media / loc
        if media not in p.resolve().parents or sha256_file(p) != sha:
            raise ValueError("Untrusted source")
        with zipfile.ZipFile(p) as z:
            out = scan_objects(z)
            docs[mid] = [sha, loc, out]
            for r in out:
                if r["ole_part"]:
                    blob = z.read("word/" + r["ole_part"])
                    h = hashlib.sha256(blob).hexdigest()
                    r["hash"] = h
                    allobj[h] = blob
    with tempfile.TemporaryDirectory() as tmp:

        def one(pair):
            i, h = pair
            return h, convert_one(binary, allobj[h], Path(tmp), i)

        with ThreadPoolExecutor(5) as ex:
            result = dict(ex.map(one, enumerate(allobj)))

    print(
        json.dumps(
            dict(
                objects=sum(len(d[2]) for d in docs.values()),
                items=list(plan(db, media, docs, result)),
            )
        )
    )


if __name__ == "__main__":
    main()

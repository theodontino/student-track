"""LaTeX & mhchem chemistry formula formatter for python-docx paragraphs."""
from __future__ import annotations
import re
from docx.shared import Pt

_SYM = dict(p.split(":") for p in (
    "alpha:α beta:β gamma:γ delta:δ epsilon:ε varepsilon:ε zeta:ζ eta:η theta:θ iota:ι kappa:κ lambda:λ "
    "mu:μ nu:ν xi:ξ pi:π rho:ρ sigma:σ tau:τ upsilon:υ phi:φ varphi:φ chi:χ psi:ψ omega:ω Gamma:Γ Delta:△ "
    "Theta:Θ Lambda:Λ Xi:Ξ Pi:Π Sigma:Σ Phi:Φ Psi:Ψ Omega:Ω rightarrow:→ to:→ leftarrow:← leftrightarrow:↔ "
    "Rightarrow:⇒ Leftarrow:⇐ Leftrightarrow:⇔ rightleftharpoons:⇌ uparrow:↑ downarrow:↓ cdot:· times:× "
    "div:÷ pm:± mp:∓ le:≤ leq:≤ ge:≥ geq:≥ ne:≠ neq:≠ approx:≈ equiv:≡ sim:~ infty:∞ circ:° degree:° "
    "prime:′ propto:∝ in:∈ notin:∉ subset:⊂ subseteq:⊆ cup:∪ cap:∩ forall:∀ exists:∃ because:∵ therefore:∴ "
    "angle:∠ perp:⊥ parallel:∥ dots:… ldots:… cdots:…"
).split()) | {"quad": "  ", "qquad": "    "}
_TEXT_FUNCS = {"lg", "ln", "log", "sin", "cos", "tan", "cot", "sec", "csc", "max", "min", "lim", "exp", "pH"}
_ARROW_CMDS = {"xrightarrow": "→", "xleftarrow": "←", "xrightleftharpoons": "⇌"}
_CE_ARROWS = {"<=>": "⇌", "<->": "↔", "->": "→", "<-": "←", "=>": "⇒"}
_TEXT_WRAPS = {"text", "mathrm", "textbf", "mathit", "mathsf", "operatorname", "mbox"}
_ESC = {"{": "{", "}": "}", "%": "%", "&": "&", "#": "#", "_": "_", "$": "$", ",": " ", ";": " ", ":": " ", " ": " ", "!": ""}


class _FormulaError(Exception):
    pass


def _emit(par, text: str, size: float, bold: bool, sub: bool = False, sup: bool = False) -> None:
    for i, seg in enumerate(text.split("\n")):
        if i: par.add_run().add_break()
        if seg:
            r = par.add_run(seg); r.font.size, r.font.bold = Pt(size), bold
            if sub: r.font.subscript = True
            if sup: r.font.superscript = True


def _ws(s: str, i: int) -> int:
    while i < len(s) and s[i] in " \t\r\n": i += 1
    return i


def _read_delim(s: str, i: int, opn: str, cls: str) -> tuple[str, int]:
    depth, j = 1, i + 1
    while j < len(s) and depth > 0:
        if s[j] == "\\" and j + 1 < len(s): j += 2
        else: depth += 1 if s[j] == opn else (-1 if s[j] == cls else 0); j += 1
    if depth != 0: raise _FormulaError(f"unmatched {opn}")
    return s[i + 1:j - 1], j


def _read_group(s: str, i: int) -> tuple[str, int]:
    if (i := _ws(s, i)) >= len(s) or s[i] != "{": raise _FormulaError("expected {")
    return _read_delim(s, i, "{", "}")


def _read_bracket(s: str, i: int) -> tuple[str | None, int]:
    return _read_delim(s, k, "[", "]") if (k := _ws(s, i)) < len(s) and s[k] == "[" else (None, i)


def _read_script(s: str, i: int) -> tuple[str, int]:
    if (i := _ws(s, i)) >= len(s): raise _FormulaError("dangling script")
    if s[i] == "{": return _read_delim(s, i, "{", "}")
    m = re.match(r"\\[A-Za-z]+|\\.", s[i:]) if s[i] == "\\" else None
    return (m.group(0), i + len(m.group(0))) if m else (s[i], i + 1)


def _emit_arrow(par, arrow: str, up: str | None, down: str | None, size: float, bold: bool, sub: bool, sup: bool) -> None:
    _emit(par, arrow, size, bold, sub, sup)
    if up: _render_math(par, up, size, bold, sub, True)
    if down: _render_math(par, down, size, bold, True, sup)


def _render_cmd(par, s: str, i: int, size: float, bold: bool, sub: bool, sup: bool) -> int:
    if i + 1 >= len(s):
        raise _FormulaError("dangling backslash")
    nxt = s[i + 1]
    if nxt == "\\" or nxt in _ESC:
        _emit(par, "\n" if nxt == "\\" else _ESC[nxt], size, bold, sub, sup)
        return i + 2
    if not (m := re.match(r"[A-Za-z]+", s[i + 1:])):
        raise _FormulaError(f"unknown \\{nxt}")
    cmd, j = m.group(0), i + 1 + len(m.group(0))
    if cmd == "ce":
        inner, j = _read_group(s, j); _render_math(par, inner, size, bold, sub, sup, ce=True)
    elif cmd in _ARROW_CMDS:
        down, j = _read_bracket(s, j); up, j = _read_group(s, j)
        _emit_arrow(par, _ARROW_CMDS[cmd], up, down, size, bold, sub, sup)
    elif cmd in _TEXT_WRAPS:
        inner, j = _read_group(s, j)
        cleaned = re.sub(r"\\([{}%&#_$])", r"\1", inner)
        if re.search(r"[\\_{}^$]", cleaned):
            raise _FormulaError(f"unsupported nested syntax inside \\{cmd}")
        _emit(par, cleaned, size, bold or cmd == "textbf", sub, sup)
    elif cmd in ("frac", "dfrac", "tfrac"):
        num, j = _read_group(s, j); den, j = _read_group(s, j)
        if re.search(r"\\(?:d|t)?frac\b", num) or re.search(r"\\(?:d|t)?frac\b", den):
            raise _FormulaError("nested frac unsupported")
        # Linear Word runs lose the fraction bar's grouping before scripts or products.
        _emit(par, "(", size, bold, sub, sup)
        for idx, part in enumerate((num, den)):
            if idx:
                _emit(par, "/", size, bold, sub, sup)
            wrap = not re.fullmatch(r"\d+(?:\.\d+)?|[A-Za-z]", part.strip())
            if wrap:
                _emit(par, "(", size, bold, sub, sup)
            _render_math(par, part, size, bold, sub, sup)
            if wrap:
                _emit(par, ")", size, bold, sub, sup)
        _emit(par, ")", size, bold, sub, sup)
    elif cmd == "sqrt":
        root, j = _read_bracket(s, j); body, j = _read_group(s, j)
        if root:
            _render_math(par, root, size, bold, sub, True)
        wrap = len(body.strip()) > 1
        _emit(par, "√(" if wrap else "√", size, bold, sub, sup); _render_math(par, body, size, bold, sub, sup)
        if wrap:
            _emit(par, ")", size, bold, sub, sup)
    elif cmd in ("overline", "bar", "hat"):
        body, j = _read_group(s, j); _render_math(par, body, size, bold, sub, sup)
        _emit(par, "\u0302" if cmd == "hat" else "\u0304", size, bold, sub, sup)
    elif cmd in ("left", "right"):
        j += 1 if j < len(s) and s[j] == "." else 0
    elif cmd in _SYM or cmd in _TEXT_FUNCS:
        _emit(par, _SYM.get(cmd, cmd), size, bold, sub, sup)
    else:
        raise _FormulaError(f"\\{cmd}")
    return j


def _render_math(par, s: str, size: float, bold: bool, sub: bool, sup: bool, ce: bool = False) -> None:
    i, n = 0, len(s)
    while i < n:
        ch = s[i]
        if ch == "\\":
            i = _render_cmd(par, s, i, size, bold, sub, sup)
        elif ch == "{":
            inner, i = _read_delim(s, i, "{", "}"); _render_math(par, inner, size, bold, sub, sup, ce=ce)
        elif ch == "}":
            raise _FormulaError("unmatched }")
        elif ce and (tok := next((a for a in _CE_ARROWS if s.startswith(a, i)), None)):
            i += len(tok); up, i = _read_bracket(s, i); down, i = _read_bracket(s, i)
            _emit_arrow(par, _CE_ARROWS[tok], up, down, size, bold, sub, sup)
        elif ce and ch == "^" and (i == 0 or s[i - 1].isspace()) and (i + 1 >= n or s[i + 1] in " \t\r\n+-=),"):
            _emit(par, "↑", size, bold, sub, sup); i += 1
        elif ce and ch == "^" and (i + 1 >= n or s[i + 1] != "{"):
            m = re.match(r"[0-9]+[+-]?|[+-]", s[i + 1:])
            arg = m.group(0) if m else s[i + 1:i + 2]
            if not arg:
                raise _FormulaError("dangling ^")
            _emit(par, arg, size, bold, sub, True); i += 1 + len(arg)
        elif ch in ("^", "_"):
            arg, i = _read_script(s, i + 1)
            _render_math(par, arg, size, bold, ch == "_" or sub, ch == "^" or sup)
        elif ce and ch == "v" and i > 0 and s[i - 1].isspace() and (i + 1 >= n or s[i + 1] in " \t\r\n+-=),"):
            _emit(par, "↓", size, bold, sub, sup); i += 1
        elif ce and ch.isdigit():
            prev = s[i - 1] if i > 0 else ""
            is_sub = (prev.isascii() and prev.isalpha()) or prev in (")", "]")
            digits = re.match(r"\d+" if is_sub else r"\d+\.\d+|\d+", s[i:]).group(0)
            _emit(par, digits, size, bold, is_sub or sub, sup); i += len(digits)
        elif ce and ch == "." and i > 0 and (s[i - 1].isalnum() or s[i - 1] == ")"):
            _emit(par, "·", size, bold, sub, sup); i += 1
        elif ce and ch in "+-" and i > 0 and (s[i - 1].isalnum() or s[i - 1] in ")}") and (i + 1 >= n or s[i + 1] in " \t\r\n)=,"):
            _emit(par, ch, size, bold, sub, True); i += 1
        elif ch in "\r\n":
            _emit(par, " ", size, bold, sub, sup); i += 1
        else:
            stop = "\\{}_^\r\n" + ("v0123456789.+-<=>" if ce else "")
            j = next((k for k in range(i + 1, n) if s[k] in stop), n)
            _emit(par, s[i:j], size, bold, sub, sup); i = j


def _find_close(text: str, start: int, delim: str) -> int:
    i = start
    while i < len(text):
        if text[i] == "\\" and i + 1 < len(text) and text[i + 1] in ("\\", "$"):
            i += 2
        elif text.startswith(delim, i):
            return i
        else:
            i += 1
    return -1


def write_formatted_text(par, text: str, size: float, bold: bool = False, stats: dict | None = None) -> None:
    """Render prose with inline/display LaTeX and mhchem formulas into a docx paragraph."""
    stats = stats if stats is not None else {}
    s, i, n, buf = text or "", 0, len(text or ""), []
    while i < n:
        if (delim := next((d for d in ("$$", "\\[", "\\(", "$") if s.startswith(d, i)), None)):
            if buf:
                _emit(par, "".join(buf), size, bold); buf.clear()
            close = {"$$": "$$", "\\[": "\\]", "\\(": "\\)", "$": "$"}[delim]
            if (end := _find_close(s, i + len(delim), close)) < 0:
                stats.setdefault("unrendered_formulas", []).append(s[i:i + 40]); return
            try:
                _render_math(par, s[i + len(delim):end], size, bold, False, False)
            except _FormulaError as exc:
                stats.setdefault("unrendered_formulas", []).append(str(exc)); return
            i = end + len(close)
        elif s.startswith(("\\$", "\\)", "\\]"), i):
            if s[i + 1] in (")", "]"):
                stats.setdefault("unrendered_formulas", []).append(s[i:i + 20]); return
            buf.append("$"); i += 2
        elif (m := re.match(r"\\[A-Za-z]+", s[i:])):
            stats.setdefault("unrendered_formulas", []).append(m.group(0)); return
        else:
            buf.append(s[i]); i += 1
    if buf:
        _emit(par, "".join(buf), size, bold)

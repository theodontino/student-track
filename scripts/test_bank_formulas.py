"""Synthetic regression tests for the offline ST formula importer."""

import runpy
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

api = runpy.run_path(str(Path(__file__).with_name("bank-formulas.py")))


class FormulaTests(unittest.TestCase):
    def test_charge_and_count(self):
        tex = r"$$ { \rm{ S } }{ \rm{ O } }_{ 4 } ^{ 2- } $$"
        self.assertEqual(api["simplify"](tex), "SO₄²⁻")

    def test_repeated_fragment(self):
        self.assertEqual(api["positions"]("甲§乙甲§乙", "甲§乙"), [None])
        self.assertEqual(api["positions"]("甲§乙甲§丙", "甲§丙"), [4])

    def test_require_matching_preview(self):
        check = api["check"]
        obj = {"hash": "h", "wmf_part": "media/test.wmf"}
        cv = {"h": (r"Fe^{2+}", None)}
        for preview in ("Fe³⁺", "Fe₂⁺", None, "Fe²⁺"):
            with patch.dict(check.__globals__, {"decode": lambda _, v=preview: v}):
                self.assertEqual(
                    check(obj, Mock(), cv), preview if preview == "Fe²⁺" else None
                )

    def test_geometry(self):
        fn = api["extended"]
        obj = {"hash": "h", "wmf_part": "a.wmf"}

        def read(chars, tex, ops=()):
            with patch.dict(
                fn.__globals__, {"glyphs": lambda _: chars, "records": lambda _: ops}
            ):
                return fn(obj, Mock(), {"h": [tex]})

        isotope = [
            (39, 244, 222, "1"),
            (150, 244, 222, "5"),
            (51, 515, 222, "7"),
            (309, 416, 384, "N"),
        ]
        self.assertEqual(read(isotope, "_{7}^{15}N"), "₇¹⁵N")
        self.assertIsNone(read(isotope, "_{8}^{15}N"))
        reaction = [
            (0, 608, 384, "A"),
            (400, 608, 384, "="),
            (800, 608, 384, "B"),
            (400, 832, 224, "Δ"),
        ]
        self.assertEqual(read(reaction, r"A\mathop{=}\limits_{Δ}B"), "A=〔Δ〕B")
        self.assertIsNone(read(reaction, r"A\mathop{=}B"))
        self.assertIsNone(read(reaction, r"A\mathop{=}\limits_{高温}B"))
        import struct

        bar = [
            (0x214, struct.pack("<hh", 512, x))
            if x == 64
            else (0x213, struct.pack("<hh", 512, x))
            for x in [64, 500]
        ]
        rows = [(100, 366, 384, "1"), (100, 908, 384, "2")]
        self.assertEqual(read(rows, r"\frac{1}{2}", bar), "((1)/(2))")
        self.assertIsNone(read(rows, r"\frac{2}{1}", bar))
        self.assertIsNone(read(rows, r"\frac{1}{2}"))

    def test_skip_modified_drafts(self):
        plan = api["plan"]

        def candidates(db, media, docs, cv, upgrade):
            yield dict(
                id="x",
                publish=False,
                fields={"stem": "A"},
                draft='{"stem":"B"}',
                remaining=int(not upgrade),
            )

        with patch.dict(plan.__globals__, {"candidates": candidates}):
            self.assertEqual(list(plan(None, None, {"a": None}, None)), [])


if __name__ == "__main__":
    unittest.main()

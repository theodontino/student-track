"""Extract page-located text from a PDF for Student Track question review.

The PDF arrives on stdin. This helper writes only structured JSON to stdout;
model diagnostics stay on stderr and are never returned to the browser.
"""

import io
import json
import os
import sys
import base64
from pathlib import Path

from docling.datamodel.base_models import InputFormat
from docling.datamodel.document import DocumentStream
from docling.datamodel.pipeline_options import PdfPipelineOptions
from docling.document_converter import DocumentConverter, PdfFormatOption


def main() -> None:
    model_path = Path(os.environ["ST_DOCLING_MODELS"])
    options = PdfPipelineOptions(
        artifacts_path=model_path,
        do_ocr=False,
        do_table_structure=False,
        generate_page_images=False,
        generate_picture_images=False,
    )
    converter = DocumentConverter(
        format_options={InputFormat.PDF: PdfFormatOption(pipeline_options=options)}
    )
    source_bytes = sys.stdin.buffer.read()
    stream = DocumentStream(name="source.pdf", stream=io.BytesIO(source_bytes))
    result = converter.convert(stream)
    if result.document is None:
        raise RuntimeError("Docling returned no document")

    doc = result.document
    pages = [
        {"pageNumber": number, "width": page.size.width, "height": page.size.height}
        for number, page in sorted(doc.pages.items())
    ]
    lines = []
    visuals = []
    for item, _ in doc.iterate_items():
        content = getattr(item, "text", None)
        if not content or not item.prov:
            continue
        for provenance in item.prov:
            page = doc.pages.get(provenance.page_no)
            if page is None:
                continue
            box = provenance.bbox
            height = page.size.height
            if box.coord_origin.value == "BOTTOMLEFT":
                top = height - box.t
                bottom = height - box.b
            else:
                top, bottom = box.t, box.b
            lines.append({
                "text": content,
                "page": provenance.page_no,
                "x": max(0, round(box.l)),
                "y": max(0, round(top)),
                "width": max(1, round(box.r - box.l)),
                "height": max(1, round(bottom - top)),
                "kind": str(item.label),
            })
    for kind, collection in (("picture", doc.pictures), ("table", doc.tables)):
        for item in collection:
            for provenance in item.prov:
                page = doc.pages.get(provenance.page_no)
                if page is None:
                    continue
                box = provenance.bbox
                height = page.size.height
                if box.coord_origin.value == "BOTTOMLEFT":
                    top = height - box.t
                    bottom = height - box.b
                else:
                    top, bottom = box.t, box.b
                visuals.append({
                    "page": provenance.page_no,
                    "x": max(0, round(box.l)),
                    "y": max(0, round(top)),
                    "width": max(1, round(box.r - box.l)),
                    "height": max(1, round(bottom - top)),
                    "kind": kind,
                })
    page_images = []
    if os.environ.get("ST_DOCLING_RENDER") == "1":
        import pypdfium2

        pdf = pypdfium2.PdfDocument(source_bytes)
        for page in pdf:
            image = page.render(scale=1.4).to_pil()
            output = io.BytesIO()
            image.save(output, format="PNG")
            page_images.append(base64.b64encode(output.getvalue()).decode("ascii"))

    json.dump({"status": result.status.value, "pages": pages, "lines": lines, "visuals": visuals, "pageImages": page_images}, sys.stdout, ensure_ascii=False)


if __name__ == "__main__":
    main()

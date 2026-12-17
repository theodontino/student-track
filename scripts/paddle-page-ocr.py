"""Offline PP-DocLayoutV4 + PaddleOCR-VL 1.8. Output is untrusted draft text."""
import base64
import contextlib
import io
import json
import os
from pathlib import Path
import sys

os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1",
                  HF_HUB_DISABLE_TELEMETRY="1", TOKENIZERS_PARALLELISM="false")
import onnxruntime as rt
import numpy as np
import pypdfium2 as pdfium
from PIL import ImageOps


rt.disable_telemetry_events()
rt.set_default_logger_severity(3)


def identify(session, image):
    width, height = image.size
    inputs = {"im_shape": np.array([[800, 800]], "f"),
              "image": np.asarray(image.resize((800, 800)), "f").transpose(2, 0, 1)[None] / 255,
              "scale_factor": np.array([[800 / height, 800 / width]], "f")}
    cells = []
    for label, score, *points in session.run(["fetch_name_0"], inputs)[0]:
        # Inline formulas belong to the enclosing text line.
        if score < 0.5 or int(label) in (8, 12, 15, 16):
            continue
        poly = np.array(points).reshape(4, 2)
        x, y = poly.min(axis=0)
        r, b = poly.max(axis=0)
        box = (max(0, int(x)-3), max(0, int(y)-3), min(width, int(r)+4), min(height, int(b)+4))
        if box[0] < box[2] and box[1] < box[3]:
            cells.append((int(label), box))
    return sorted(cells, key=lambda c: (c[1][1], c[1][0]))


def run():
    base = Path(sys.argv[1])
    wanted = set(json.loads(sys.argv[2]))
    pdf = pdfium.PdfDocument(sys.stdin.buffer.read())
    options = rt.SessionOptions()
    options.intra_op_num_threads = 4
    session = rt.InferenceSession(str(base / "inference.onnx"), sess_options=options,
                                  providers=["CPUExecutionProvider"])
    if wanted:
        from mlx_vlm import load, generate
        from mlx_vlm.prompt_utils import apply_chat_template
        model, processor = load(str(base / "model"), trust_remote_code=False)
    output = {"pages": [], "lines": [], "visuals": [], "pageImages": [], "status": "success"}
    for n, page in enumerate(pdf, 1):
        w, h = page.get_size()
        if not (0 < w < 30000 and 0 < h < 30000):
            raise ValueError()
        output["pages"].append({"pageNumber": n, "width": w, "height": h})
        if n not in wanted and sys.argv[3] == "text":
            continue
        scale = min(1.8, 2200 / max(w, h))
        image = page.render(scale=scale, draw_annots=False).to_pil().convert("RGB")
        if sys.argv[3] == "render":
            buf = io.BytesIO()
            image.save(buf, format="PNG")
            output["pageImages"].append(base64.b64encode(buf.getvalue()).decode())
        if n not in wanted and not page.get_rotation():
            for obj in page.get_objects(filter=[pdfium.raw.FPDF_PAGEOBJ_IMAGE]):
                x, y, right, top = obj.get_bounds()
                if right-x < 10 or top-y < 10 or (right-x)*(top-y) > w*h*0.75:
                    continue
                output["visuals"].append(dict(page=n, x=max(0,x), y=max(0,h-top),
                                              width=right-x, height=top-y, kind="picture"))
        prior = []
        for label, rect in identify(session, image):
            x, y, r, b = rect
            place = dict(page=n, x=x/scale, y=y/scale, width=(r-x)/scale, height=(b-y)/scale)
            if label in (3, 9, 13, 14, 20, 21):
                output["visuals"].append(dict(**place, kind="table" if label == 21 else "picture"))
                if label != 21:
                    continue
            if n not in wanted:
                continue
            task = {5: "Formula Recognition:", 21: "Table Recognition:"}.get(label, "OCR:")
            prompt = apply_chat_template(processor, model.config, task, num_images=1)
            crop = ImageOps.expand(image.crop(rect), border=4, fill="white")
            limit = 1100 if label == 21 else 640
            result = generate(model, processor, prompt, image=[crop], max_tokens=limit,
                              temperature=0., verbose=False)
            text = result.text.strip()
            if result.generation_tokens >= limit:
                text += "〔识别截断，核对原页〕"
            if label == 21:
                import re
                text = re.sub(r'<[a-z]+cel>', ' | ', text.replace('<nl>', chr(10)))
            if not text or any(abs(y-old_y) < 12 and text == old for old_y, old in prior):
                continue
            prior.append((y, text))
            output["lines"].append(dict(**place, text=text, kind="paddle_ocr"))
    # Merge overlapping detections of the same image without suppressing small insets.
    visuals = []
    for a in output["visuals"]:
        for b in reversed(visuals):
            if a["page"] != b["page"]:
                break
            dx, dy = [min(a[k]+a[s], b[k]+b[s])-max(a[k], b[k])
                      for k, s in (("x","width"),("y","height"))]
            if dx>0 and dy>0 and dx*dy >= .72*max(v["width"]*v["height"] for v in [a,b]):
                for k,s in (("x","width"),("y","height")):
                    end=max(a[k]+a[s], b[k]+b[s])
                    b[k]=min(a[k], b[k])
                    b[s]=end-b[k]
                if a["kind"]=="table":
                    b["kind"]="table"
                break
        else:
            visuals.append(a)
            continue
        if a["page"] != b["page"]:
            visuals.append(a)
    output["visuals"] = visuals
    return output


if __name__ == "__main__":
    with contextlib.redirect_stdout(sys.stderr):
        data = run()
    json.dump(data, sys.stdout, ensure_ascii=False)

#!/bin/bash
# macOS Full only. Models and the environment are local, never installed by Core.
set -euo pipefail
test "$(uname -sm)" = 'Darwin arm64'
test "${STUDENT_TRACK_EDITION:-full}" = full
umask 077
dest="$HOME/Library/Application Support/Student Track/Tools/paddle-vl-1.8"
if test -e "$dest"; then echo "工具目录已存在，未覆盖"; exit 1; fi
mkdir -p "$dest/model"
uv venv --python 3.12 "$dest/venv"
uv pip install --python "$dest/venv/bin/python" mlx-vlm==0.8.5 mlx==0.32.5 onnxruntime==1.32.0 pypdfium2==5.15.2
cd "$dest"
url=https://huggingface.co
for f in added_tokens.json chat_template.jinja config.json generation_config.json model.safetensors.index.json preprocessor_config.json processor_config.json special_tokens_map.json tokenizer.json tokenizer_config.json LICENSE model.safetensors; do
  curl --retry 4 -fsSL "$url/mlx-community/PaddleOCR-VL-1.8-bf16/resolve/219fa00947a7e8b1af42acf87fe7ad0ab0c29198/$f" -o "model/$f"
done
curl --retry 4 -fsSL "$url/PaddlePaddle/PP-DocLayoutV4_onnx/resolve/beb3488e0d7f3a3610d5dc9c2277de8fbdf40d1c/inference.onnx" -o inference.onnx
shasum -a 256 -c <<'HASH'
9757e8f01b4aeb375512025b1c180514df7a27837f58a30fce02179a01cc9d2c  model/model.safetensors
47e158c877ba082674a00463e01a52aa84917f3ba5a2c77731688c85eb4b6e75  inference.onnx
HASH
touch .verified

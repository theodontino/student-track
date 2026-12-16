#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"

if ! command -v uv >/dev/null 2>&1; then
  echo "需要先安装 uv（https://docs.astral.sh/uv/）。" >&2
  exit 1
fi

uv_cache="${UV_CACHE_DIR:-${TMPDIR:-/tmp}/st-docling-uv-cache}"
python_index="${ST_DOCLING_PYPI_INDEX:-https://mirrors.tuna.tsinghua.edu.cn/pypi/web/simple}"
docling_home="${ST_DOCLING_HOME:-$HOME/Library/Application Support/Student Track/Tools/docling}"
mkdir -p "$docling_home/cache/models" "$uv_cache"

UV_CACHE_DIR="$uv_cache" uv venv "$docling_home/venv" --python 3.12
UV_CACHE_DIR="$uv_cache" uv pip install \
  --python "$docling_home/venv/bin/python" \
  --index-url "$python_index" \
  'docling==2.159.0'

HF_HOME="$docling_home/cache/huggingface" \
HF_HUB_DISABLE_XET=1 \
  "$docling_home/venv/bin/docling-tools" models download layout \
  -o "$docling_home/cache/models"

"$docling_home/venv/bin/python" -c 'import docling; print("Docling", docling.__version__)'
echo "版面模型已保存在本机工具目录"

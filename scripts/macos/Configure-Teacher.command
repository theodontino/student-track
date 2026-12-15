#!/bin/bash
set -euo pipefail
umask 077
here="$(cd "$(dirname "$0")" && pwd)"
source "$here/StudentTrack-Full.Common.sh"
root="$(student_track_runtime_root)"
node="$root/node/bin/node"
if [ ! -x "$node" ]; then echo "请先安装 Student Track Full"; exit 1; fi
echo "设置教师确认口令。请使用 12–128 个 ASCII 可见字符，不含空格。仅保存加盐校验值。"
read -r -s -p "新口令：" first; echo
read -r -s -p "请再输入一次：" second; echo
if [ "$first" != "$second" ]; then echo "输入不一致，未修改"; exit 1; fi
digest="$(printf '%s' "$first" | "$node" -e '
const crypto=require("node:crypto"),value=require("node:fs").readFileSync(0,"utf8");
if(!/^[!-~]{12,128}$/.test(value)){console.error("口令长度或字符不符合要求");process.exit(1)}
const salt=crypto.randomBytes(16);
console.log(["scrypt-v1",salt.toString("hex"),crypto.scryptSync(value,salt,32).toString("hex")].join("$"));
')"
unset first second
tmp="$(mktemp "$root/.teacher.XXXXXXXX")"
printf '%s\n' "$digest" > "$tmp"
mv "$tmp" "$root/teacher.verifier"
echo "校验值已保存。请重新启动 Student Track，原口令将失效。"

#!/bin/bash
set -euo pipefail
umask 077
here="$(cd "$(dirname "$0")" && pwd)"
source "$here/StudentTrack-Full.Common.sh"
root="$(student_track_runtime_root)"
if [ ! -s "$root/teacher.verifier" ]; then
  echo "请先使用 Configure-Teacher.command 设置教师确认口令。"
  exit 1
fi
echo "启用后，运行期间会执行已获教师授权的到期清算，可能改变元素分余额。"
read -r -p "输入 ENABLE 启用，输入 OFF 停用，其他输入取消：" mode
case "$mode" in
  ENABLE|OFF) ;;
  *) exit 1 ;;
esac
tmp="$(mktemp "$root/.automation.XXXXXXXX")"
printf '%s\n%s\n' "$mode" "" > "$tmp"
mv "$tmp" "$root/automation.settings"
echo "已保存，重启后生效。关闭开关不会撤销已批准的计划，请在工作台另行撤销。"

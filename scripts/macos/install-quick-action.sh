#!/bin/zsh
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
SRC_WORKFLOW="$SCRIPT_DIR/发布到个人博客.workflow"
DEST_DIR="$HOME/Library/Services"
DEST_WORKFLOW="$DEST_DIR/发布到个人博客.workflow"

mkdir -p "$DEST_DIR"
rm -rf "$DEST_WORKFLOW"
cp -R "$SRC_WORKFLOW" "$DEST_WORKFLOW"

# 启用访达右键「快速操作」勾选状态（写入 pbs NSServicesStatus）
python3 - <<'PY'
import plistlib
import subprocess

raw = subprocess.check_output(['defaults', 'export', 'pbs', '-'])
data = plistlib.loads(raw) if raw.strip() else {}
status = data.setdefault('NSServicesStatus', {})
status['(null) - 发布到个人博客 - runWorkflowAsService'] = {
    'presentation_modes': {
        'ContextMenu': True,
        'FinderPreview': True,
        'ServicesMenu': True,
        'TouchBar': True,
    }
}
updated = plistlib.dumps(data, fmt=plistlib.FMT_XML)
subprocess.run(['defaults', 'import', 'pbs', '-'], input=updated, check=True)
PY

# 刷新 macOS Services 缓存，使 Finder 右键菜单立即识别
/System/Library/CoreServices/pbs -flush >/dev/null 2>&1 || true
/System/Library/CoreServices/pbs -update >/dev/null 2>&1 || true

echo "已安装并启用 Finder 快速操作：$DEST_WORKFLOW"
echo "使用方法：在访达中右键任意 .md 文件 -> 快速操作 -> 发布到个人博客"

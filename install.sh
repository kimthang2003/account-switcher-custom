#!/bin/sh
set -eu
plugin_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
command -v node >/dev/null 2>&1 || { echo "Can cai Node.js >=22.12.0." >&2; exit 1; }
command -v paseo >/dev/null 2>&1 || { echo "Can cai Paseo CLI truoc." >&2; exit 1; }
node -e 'const [major,minor]=process.versions.node.split(".").map(Number); if(major<22||(major===22&&minor<12)){console.error("Can Node.js >=22.12.0");process.exit(1)}'
cd "$plugin_dir"
paseo plugin install "$plugin_dir"
paseo plugin ls account-switcher
printf '%s\n' 'Mo Accounts trong Paseo de Enable va dang nhap tai khoan tren may nay.'

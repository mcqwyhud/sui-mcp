#!/bin/sh
set -eu
REPO="mcqwyhud/sui-mcp"
API="https://api.github.com/repos/$REPO/contents/scripts/deploy.sh?ref=main"
TMP=$(mktemp)
trap 'rm -f "$TMP" "$TMP.json"' EXIT HUP INT TERM
command -v curl >/dev/null 2>&1 || { echo "curl is required." >&2; exit 1; }
curl -fsSL -H "Accept: application/vnd.github+json" -H "User-Agent: sui-mcp-installer" "$API" -o "$TMP.json"
if command -v python3 >/dev/null 2>&1; then
  python3 -c 'import base64,json,sys; r=json.load(open(sys.argv[1])); assert r.get("encoding")=="base64"; open(sys.argv[2],"wb").write(base64.b64decode(r["content"]))' "$TMP.json" "$TMP"
elif command -v node >/dev/null 2>&1; then
  node -e 'const fs=require("fs"),r=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));if(r.encoding!=="base64")process.exit(2);fs.writeFileSync(process.argv[2],Buffer.from(r.content.replace(/\\s/g,""),"base64"))' "$TMP.json" "$TMP"
else
  echo "python3 or node is required to decode the GitHub API response." >&2
  exit 1
fi
if [ "$#" -eq 0 ]; then set -- install; fi
bash "$TMP" "$@"

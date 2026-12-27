#!/usr/bin/env bash
set -Eeuo pipefail

APP_NAME="sui-mcp"
NODE_MAJOR="${SUI_MCP_NODE_MAJOR:-26}"
MIN_NODE_MAJOR=24
INSTALL_ROOT="${SUI_MCP_HOME:-$PWD/sui-mcp}"
mkdir -p "$INSTALL_ROOT"
INSTALL_ROOT="$(cd "$INSTALL_ROOT" && pwd)"
APP_DIR="$INSTALL_ROOT/app"
RUNTIME_DIR="$INSTALL_ROOT/runtime"
BIN_DIR="${SUI_MCP_BIN_DIR:-$INSTALL_ROOT/bin}"
CONFIG_DIR="${SUI_MCP_CONFIG_DIR:-$INSTALL_ROOT/config}"
CONFIG_FILE="$CONFIG_DIR/masters.json"
COMMAND_PATH="$BIN_DIR/$APP_NAME"
SCRIPT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

log() { printf '[%s] %s\n' "$APP_NAME" "$*"; }
fail() { printf '[%s] 错误：%s\n' "$APP_NAME" "$*" >&2; exit 1; }

require_linux() {
  [[ "$(uname -s)" == "Linux" ]] || fail "当前脚本仅支持 Linux。"
  case "$(uname -m)" in
    x86_64|amd64) ARCH="x64" ;;
    aarch64|arm64) ARCH="arm64" ;;
    *) fail "不支持的 CPU 架构：$(uname -m)。仅支持 x86_64 和 ARM64。" ;;
  esac
  command -v curl >/dev/null 2>&1 || fail "缺少 curl。"
  command -v tar >/dev/null 2>&1 || fail "缺少 tar。"
  command -v sha256sum >/dev/null 2>&1 || fail "缺少 sha256sum。"
  command -v xz >/dev/null 2>&1 || fail "缺少 xz。"
}

node_is_supported_lts() {
  local major is_lts
  major="$("$1" -p 'Number(process.versions.node.split(".")[0])' 2>/dev/null || printf '0')"
  is_lts="$("$1" -p 'Boolean(process.release.lts)' 2>/dev/null || printf 'false')"
  [[ "$major" -ge "$MIN_NODE_MAJOR" && "$is_lts" == "true" ]]
}

ensure_node() {
  local current=""
  if command -v node >/dev/null 2>&1; then
    current="$(command -v node)"
    if node_is_supported_lts "$current"; then
      NODE_BIN="$current"
      log "使用现有 Node.js $("$NODE_BIN" --version)。"
      return
    fi
  fi

  log "安装官方 Node.js v$NODE_MAJOR LTS 运行时。"
  mkdir -p "$RUNTIME_DIR"
  local base="https://nodejs.org/dist/latest-v${NODE_MAJOR}.x"
  local temp
  temp="$(mktemp -d)"
  local archive checksum extracted
  curl -fsSL "$base/SHASUMS256.txt" -o "$temp/SHASUMS256.txt"
  archive="$(awk -v arch="$ARCH" '$2 ~ ("^node-v[0-9]+\.[0-9]+\.[0-9]+-linux-" arch "\.tar\.xz$") {print $2; exit}' "$temp/SHASUMS256.txt")"
  [[ -n "$archive" ]] || fail "官方清单中没有 Linux $ARCH 的 Node.js 安装包。"
  checksum="$(awk -v file="$archive" '$2 == file {print $1; exit}' "$temp/SHASUMS256.txt")"
  [[ -n "$checksum" ]] || fail "无法取得 Node.js SHA-256。"
  curl -fsSL "$base/$archive" -o "$temp/$archive"
  printf '%s  %s\n' "$checksum" "$temp/$archive" | sha256sum -c - >/dev/null || fail "Node.js SHA-256 校验失败。"

  extracted="${archive%.tar.xz}"
  tar -xJf "$temp/$archive" -C "$temp"
  rm -rf "$RUNTIME_DIR/$extracted"
  mv "$temp/$extracted" "$RUNTIME_DIR/$extracted"
  rm -rf "$temp"
  NODE_BIN="$RUNTIME_DIR/$extracted/bin/node"
  [[ -x "$NODE_BIN" ]] || fail "Node.js 安装后未找到可执行文件。"
  export PATH="$(dirname "$NODE_BIN"):$PATH"
  log "Node.js $("$NODE_BIN" --version) 安装完成，SHA-256 已校验。"
}

write_launcher() {
  mkdir -p "$BIN_DIR" || return 1
  local node_bin_dir temp_launcher
  node_bin_dir="$(dirname "$NODE_BIN")"
  temp_launcher="$(mktemp "$BIN_DIR/.sui-mcp.XXXXXX")" || return 1
  if ! cat > "$temp_launcher" <<EOF
#!/usr/bin/env bash
set -Eeuo pipefail
export PATH="$node_bin_dir:\$PATH"
cd "$INSTALL_ROOT"
exec node "$APP_DIR/dist/index.js" --config "$CONFIG_FILE" "\$@"
EOF
  then
    rm -f "$temp_launcher"
    return 1
  fi
  chmod 755 "$temp_launcher" || { rm -f "$temp_launcher"; return 1; }
  mv -f "$temp_launcher" "$COMMAND_PATH" || { rm -f "$temp_launcher"; return 1; }
}

latest_release() {
  local metadata="$1"
  curl -fsSL -H "Accept: application/vnd.github+json" -H "User-Agent: sui-mcp-installer" \
    "https://api.github.com/repos/mcqwyhud/sui-mcp/releases/latest" -o "$metadata" \
    || fail "无法读取 GitHub 最新 Release；请确认网络可访问 GitHub，且仓库已有正式 Release。"
  "$NODE_BIN" -e 'const r=require(process.argv[1]); if(!r.tag_name) process.exit(1); process.stdout.write(r.tag_name)' "$metadata" \
    || fail "GitHub 未返回有效 Release 版本。"
}

install_ust() {
  local ust_install_script
  UST_INSTALL_DIR="$(dirname "$INSTALL_ROOT")/ust"
  ust_install_script="$temp/ust-install.sh"
  log "下载并更新 UST，安装目录：$UST_INSTALL_DIR"
  curl -fsSL -H "Accept: application/vnd.github+json" -H "User-Agent: sui-mcp-installer" \
    "https://api.github.com/repos/mcqwyhud/unified-service-tool/contents/install.sh?ref=main" -o "$temp/ust-install.json" \
    || fail "无法通过 GitHub API 获取 UST 安装脚本。"
  "$NODE_BIN" -e 'const fs=require("fs");const r=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));if(r.encoding!=="base64"||!r.content)process.exit(2);fs.writeFileSync(process.argv[2],Buffer.from(r.content.replace(/\\s/g,""),"base64"));' "$temp/ust-install.json" "$ust_install_script" \
    || fail "GitHub API 未返回有效的 UST 安装脚本。"
  INSTALL_DIR="$UST_INSTALL_DIR" sh "$ust_install_script" \
    || fail "UST 安装或更新失败。"
  [[ -x "$UST_INSTALL_DIR/ust" ]] || fail "UST 更新后未找到可执行文件。"
  log "UST 程序已更新；现有 ust.yaml、config 和 data 保留。"
}

install_app() {
  require_linux
  ensure_node
  export PATH="$(dirname "$NODE_BIN"):$PATH"

  local temp tag asset archive checksums expected
  temp="$(mktemp -d)"
  trap 'rm -rf "$temp"' EXIT
  tag="$(latest_release "$temp/release.json")"
  asset="sui-mcp-$tag-linux-$ARCH.tar.gz"
  archive="$temp/$asset"
  checksums="$temp/SHA256SUMS"
  log "下载 GitHub Release $tag（linux-$ARCH）。"
  local asset_id checksum_id
  asset_id="$("$NODE_BIN" -e 'const r=require(process.argv[1]);const a=r.assets.find(x=>x.name===process.argv[2]);if(!a)process.exit(2);process.stdout.write(String(a.id))' "$temp/release.json" "$asset")" || fail "Release 中没有 Linux $ARCH 安装包。"
  checksum_id="$("$NODE_BIN" -e 'const r=require(process.argv[1]);const a=r.assets.find(x=>x.name==="SHA256SUMS");if(!a)process.exit(2);process.stdout.write(String(a.id))' "$temp/release.json")" || fail "Release 中没有 SHA256SUMS。"
  curl -fL -H "Accept: application/octet-stream" -H "User-Agent: sui-mcp-installer" "https://api.github.com/repos/mcqwyhud/sui-mcp/releases/assets/$asset_id" -o "$archive" || fail "无法通过 GitHub API 下载 Linux $ARCH 安装包。"
  curl -fL -H "Accept: application/octet-stream" -H "User-Agent: sui-mcp-installer" "https://api.github.com/repos/mcqwyhud/sui-mcp/releases/assets/$checksum_id" -o "$checksums" || fail "无法通过 GitHub API 下载 Release SHA256SUMS。"
  expected="$(awk -v file="$asset" '$2 == file {print $1; exit}' "$checksums")"
  [[ -n "$expected" ]] || fail "SHA256SUMS 中没有安装包校验记录。"
  printf '%s  %s\n' "$expected" "$archive" | sha256sum -c - >/dev/null || fail "SUI MCP 安装包 SHA-256 校验失败。"

  mkdir "$temp/extract"
  tar -xzf "$archive" -C "$temp/extract"
  local new_app="$temp/extract/app"
  [[ -f "$new_app/dist/index.js" && -d "$new_app/node_modules" ]] || fail "Release 安装包结构不完整。"
  [[ -f "$temp/extract/config/masters.example.json" ]] || fail "Release 中缺少 masters.example.json。"

  mkdir -p "$INSTALL_ROOT" "$CONFIG_DIR" "$BIN_DIR"
  local backup="$INSTALL_ROOT/app.backup.$BASHPID"
  rm -rf "$backup"
  local had_previous=0
  if [[ -d "$APP_DIR" ]]; then
    mv "$APP_DIR" "$backup"
    had_previous=1
  fi

  rollback_install() {
    rm -rf "$APP_DIR"
    if [[ "$had_previous" == "1" && -d "$backup" ]]; then
      mv "$backup" "$APP_DIR" || fail "安装失败，且旧版本恢复失败；旧版本备份位于：$backup"
    else
      rm -f "$COMMAND_PATH"
    fi
  }

  if ! mv "$new_app" "$APP_DIR"; then
    rollback_install
    fail "新版本切换失败，已恢复旧版本。"
  fi
  if ! write_launcher; then
    rollback_install
    fail "启动器写入失败，已回滚程序目录。"
  fi
  if [[ ! -f "$CONFIG_FILE" ]]; then
    if ! cp "$temp/extract/config/masters.example.json" "$CONFIG_FILE"; then
      rollback_install
      fail "创建初始配置失败，已回滚程序目录。"
    fi
    log "已创建初始配置：$CONFIG_FILE"
  else
    log "保留现有配置：$CONFIG_FILE"
  fi
  if ! chmod 600 "$CONFIG_FILE"; then
    rollback_install
    fail "无法设置配置文件权限，已回滚程序目录。"
  fi

  if [[ -d "$backup" ]]; then
    if rm -rf "$backup"; then
      log "旧版本备份已清理。"
    else
      log "警告：新版已部署成功，但旧版本备份无法清理，保留在：$backup"
    fi
  fi
  install_ust
  log "安装完成：$COMMAND_PATH（$tag）"
  log "配置和凭证保存在：$CONFIG_FILE"
  log "然后在本机终端执行：$COMMAND_PATH credentials set <master-id>"
  log "AI 客户端 STDIO 配置："
  print_config
  trap - EXIT
  rm -rf "$temp"
}

uninstall_app() {
  rm -f "$COMMAND_PATH"
  rm -rf "$APP_DIR" "$RUNTIME_DIR"
  rmdir "$INSTALL_ROOT" 2>/dev/null || true
  log "程序文件和脚本安装的 Node.js 运行时已移除。"
  log "配置和凭证保留在：$CONFIG_FILE"
  if [[ "${1:-}" == "--purge-config" ]]; then
    rm -rf "$CONFIG_DIR"
    log "已按显式要求删除配置目录。"
  fi
}

print_config() {
  printf '{\n'
  printf '  "mcpServers": {\n'
  printf '    "sui-mcp": {\n'
  printf '      "command": "%s",\n' "$COMMAND_PATH"
  printf '      "args": ["--config", "%s"]\n' "$CONFIG_FILE"
  printf '    }\n'
  printf '  }\n'
  printf '}\n'
}

usage() {
  cat <<EOF
用法：$0 <install|update|uninstall|print-config> [--purge-config]
  install        安装依赖、编译并安装到当前命令目录下的 sui-mcp/ 子目录
  update         从当前 Git 分支快进更新，再重新安装
  uninstall      删除程序和运行时，保留配置与凭证
  print-config   输出 AI 客户端 STDIO 配置
  --purge-config 卸载时同时删除配置（不可恢复）
EOF
}

main() {
  local action="${1:-}"
  case "$action" in
    install)
      require_linux
      install_app
      ;;
    update)
      install_app
      ;;
    uninstall)
      uninstall_app "${2:-}"
      ;;
    print-config)
      print_config
      ;;
    *)
      usage
      exit 2
      ;;
  esac
}

main "$@"

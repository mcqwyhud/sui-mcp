#!/usr/bin/env bash
set -Eeuo pipefail

APP_NAME="sui-mcp"
NODE_MAJOR="${SUI_MCP_NODE_MAJOR:-26}"
MIN_NODE_MAJOR=24
INSTALL_ROOT="${SUI_MCP_HOME:-$HOME/.local/opt/$APP_NAME}"
APP_DIR="$INSTALL_ROOT/app"
RUNTIME_DIR="$INSTALL_ROOT/runtime"
BIN_DIR="${SUI_MCP_BIN_DIR:-$HOME/.local/bin}"
CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/$APP_NAME"
CONFIG_FILE="${SUI_MCP_CONFIG:-$CONFIG_DIR/masters.json}"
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
export SUI_MCP_CONFIG="$CONFIG_FILE"
exec node "$APP_DIR/dist/index.js" "\$@"
EOF
  then
    rm -f "$temp_launcher"
    return 1
  fi
  chmod 755 "$temp_launcher" || { rm -f "$temp_launcher"; return 1; }
  mv -f "$temp_launcher" "$COMMAND_PATH" || { rm -f "$temp_launcher"; return 1; }
}

install_app() {
  [[ -f "$SCRIPT_ROOT/package.json" ]] || fail "请在 sui-mcp 仓库目录中运行脚本。"
  [[ -f "$SCRIPT_ROOT/src/index.ts" ]] || fail "未找到 TypeScript 源码。"
  ensure_node
  export PATH="$(dirname "$NODE_BIN"):$PATH"

  log "安装依赖并编译 TypeScript。"
  (cd "$SCRIPT_ROOT" && npm install --no-audit --no-fund)
  (cd "$SCRIPT_ROOT" && npm run build)

  mkdir -p "$INSTALL_ROOT"
  local temp_app
  temp_app="$(mktemp -d "$INSTALL_ROOT/app.tmp.XXXXXX")"
  cp "$SCRIPT_ROOT/package.json" "$temp_app/"
  [[ -f "$SCRIPT_ROOT/package-lock.json" ]] && cp "$SCRIPT_ROOT/package-lock.json" "$temp_app/"
  cp -R "$SCRIPT_ROOT/dist" "$temp_app/dist"
  if [[ -f "$temp_app/package-lock.json" ]]; then
    (cd "$temp_app" && npm ci --omit=dev --no-audit --no-fund)
  else
    (cd "$temp_app" && npm install --omit=dev --no-audit --no-fund)
  fi

  # 先将旧版本移入备份目录；新版本替换失败时恢复旧版本，避免升级失败后丢失可用安装。
  local backup_app="$INSTALL_ROOT/app.backup.$BASHPID"
  rm -rf "$backup_app"
  if [[ -d "$APP_DIR" ]]; then
    mv "$APP_DIR" "$backup_app"
  fi
  if ! mv "$temp_app" "$APP_DIR"; then
    if [[ -d "$backup_app" ]]; then
      mv "$backup_app" "$APP_DIR" || fail "新版本安装失败，且旧版本恢复失败；旧版本备份位于：$backup_app"
    fi
    fail "新版本安装失败，未覆盖原有安装。"
  fi

  # 启动器与配置初始化也属于安装事务；全部成功前保留旧版本备份。
  if ! write_launcher; then
    rm -rf "$APP_DIR"
    if [[ -d "$backup_app" ]]; then
      mv "$backup_app" "$APP_DIR" || fail "启动器写入失败，且旧版本恢复失败；旧版本备份位于：$backup_app"
    else
      rm -f "$COMMAND_PATH"
    fi
    fail "启动器写入失败，已回滚程序目录。"
  fi

  if ! mkdir -p "$(dirname "$CONFIG_FILE")"; then
    rm -rf "$APP_DIR"
    if [[ -d "$backup_app" ]]; then
      mv "$backup_app" "$APP_DIR" || fail "配置初始化失败，且旧版本恢复失败；旧版本备份位于：$backup_app"
    else
      rm -f "$COMMAND_PATH"
    fi
    fail "无法创建配置目录，已回滚程序目录。"
  fi
  if [[ ! -f "$CONFIG_FILE" ]]; then
    if ! cp "$SCRIPT_ROOT/config/masters.example.json" "$CONFIG_FILE"; then
      rm -rf "$APP_DIR"
      if [[ -d "$backup_app" ]]; then
        mv "$backup_app" "$APP_DIR" || fail "配置初始化失败，且旧版本恢复失败；旧版本备份位于：$backup_app"
      else
        rm -f "$COMMAND_PATH"
      fi
      fail "创建初始配置失败，已回滚程序目录。"
    fi
    log "已创建初始配置：$CONFIG_FILE"
  else
    log "保留现有配置：$CONFIG_FILE"
  fi
  if ! chmod 600 "$CONFIG_FILE"; then
    rm -rf "$APP_DIR"
    if [[ -d "$backup_app" ]]; then
      mv "$backup_app" "$APP_DIR" || fail "配置权限设置失败，且旧版本恢复失败；旧版本备份位于：$backup_app"
    else
      rm -f "$COMMAND_PATH"
    fi
    fail "无法设置配置文件权限，已回滚程序目录。"
  fi

  rm -rf "$backup_app"
  log "安装完成：$COMMAND_PATH"
  log "下一步：编辑 $CONFIG_FILE，启用并配置需要连接的 Master。"
  log "然后在本机终端执行：$COMMAND_PATH credentials set <master-id>"
  log "将以下通用 STDIO 配置片段加入 AI 客户端的 MCP 设置（客户端配置文件位置因产品而异）："
  print_config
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
  printf '      "args": [],\n'
  printf '      "env": {\n'
  printf '        "SUI_MCP_CONFIG": "%s"\n' "$CONFIG_FILE"
  printf '      }\n'
  printf '    }\n'
  printf '  }\n'
  printf '}\n'
}

usage() {
  cat <<EOF
用法：$0 <install|update|uninstall|print-config> [--purge-config]
  install        安装依赖、编译并安装到当前用户目录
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
      require_linux
      command -v git >/dev/null 2>&1 || fail "更新操作需要 git。"
      git -C "$SCRIPT_ROOT" pull --ff-only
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

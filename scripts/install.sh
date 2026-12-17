#!/usr/bin/env sh
set -eu

PACKAGE_NAME="${NAN_PACKAGE_NAME:-nan-studio}"
MIN_NODE_MAJOR=24
MIN_NODE_MINOR=15
NODE_INSTALL_VERSION="${NAN_NODE_VERSION:-24.15.0}"
INSTALL_DIR="${NAN_INSTALL_DIR:-}"
if [ -n "$INSTALL_DIR" ]; then
  RUNTIME_NODE_DIR="${INSTALL_DIR%/}/runtime/node"
else
  RUNTIME_NODE_DIR="${HOME}/.ns/runtime/node"
fi

log() {
  printf '[nan-studio] %s\n' "$1"
}

fail() {
  printf '[nan-studio] 错误: %s\n' "$1" >&2
  exit 1
}

node_version_ok() {
  if ! command -v node >/dev/null 2>&1; then
    return 1
  fi
  ver="$(node -v 2>/dev/null | sed 's/^v//')"
  major="$(printf '%s' "$ver" | cut -d. -f1)"
  minor="$(printf '%s' "$ver" | cut -d. -f2)"
  if [ -z "$major" ] || [ -z "$minor" ]; then
    return 1
  fi
  if [ "$major" -gt "$MIN_NODE_MAJOR" ]; then
    return 0
  fi
  if [ "$major" -eq "$MIN_NODE_MAJOR" ] && [ "$minor" -ge "$MIN_NODE_MINOR" ]; then
    return 0
  fi
  return 1
}

append_path_profile() {
  dir_to_add="$1"
  export_line="export PATH=\"${dir_to_add}:\$PATH\""
  for profile in "${HOME}/.zshrc" "${HOME}/.bashrc" "${HOME}/.profile"; do
    if [ -f "$profile" ]; then
      if ! grep -F "$dir_to_add" "$profile" >/dev/null 2>&1; then
        printf '\n# Added by NaN-Studio installer\n%s\n' "$export_line" >> "$profile"
      fi
    fi
  done
}

install_portable_node() {
  os="$(uname -s)"
  arch="$(uname -m)"

  case "$os" in
    Darwin) node_os="darwin" ;;
    Linux)  node_os="linux" ;;
    *)      fail "暂不支持当前操作系统: ${os}，请手动安装 Node.js >= ${NODE_INSTALL_VERSION}" ;;
  esac

  case "$arch" in
    x86_64|amd64) node_arch="x64" ;;
    arm64|aarch64) node_arch="arm64" ;;
    *) fail "暂不支持当前 CPU 架构: ${arch}，请手动安装 Node.js >= ${NODE_INSTALL_VERSION}" ;;
  esac

  tarball="node-v${NODE_INSTALL_VERSION}-${node_os}-${node_arch}.tar.gz"
  tmp_dir="$(mktemp -d)"
  trap 'rm -rf "$tmp_dir"' EXIT

  mirrors="${NAN_NODE_MIRROR:-https://nodejs.org/dist https://npmmirror.com/mirrors/node}"
  downloaded=0
  for mirror in $mirrors; do
    url="${mirror%/}/v${NODE_INSTALL_VERSION}/${tarball}"
    log "正在下载 Node.js v${NODE_INSTALL_VERSION} (${url})..."
    if curl -fsSL --connect-timeout 15 "$url" -o "${tmp_dir}/${tarball}"; then
      downloaded=1
      break
    fi
    log "镜像下载失败，尝试下一个源..."
  done

  if [ "$downloaded" -ne 1 ]; then
    fail "下载 Node.js 失败，请检查网络或手动安装 Node.js >= ${NODE_INSTALL_VERSION}"
  fi

  mkdir -p "$RUNTIME_NODE_DIR"
  rm -rf "${RUNTIME_NODE_DIR:?}/"*
  tar -xzf "${tmp_dir}/${tarball}" -C "$tmp_dir"
  extracted="${tmp_dir}/node-v${NODE_INSTALL_VERSION}-${node_os}-${node_arch}"
  cp -R "${extracted}/." "${RUNTIME_NODE_DIR}/"

  export PATH="${RUNTIME_NODE_DIR}/bin:${PATH}"
  append_path_profile "${RUNTIME_NODE_DIR}/bin"
  log "已将便携版 Node.js $(node -v) 安装至 ${RUNTIME_NODE_DIR}"
}

if node_version_ok; then
  log "检测到满足要求的 Node.js $(node -v)"
else
  if [ -x "${RUNTIME_NODE_DIR}/bin/node" ]; then
    export PATH="${RUNTIME_NODE_DIR}/bin:${PATH}"
  fi
  if node_version_ok; then
    log "使用已有运行时 Node.js $(node -v)"
  else
    log "未检测到 Node.js >= ${MIN_NODE_MAJOR}.${MIN_NODE_MINOR}.0，正在自动安装便携版 Node.js..."
    install_portable_node
  fi
fi

REGISTRY_ARGS=""
if [ -n "${NAN_NPM_REGISTRY:-}" ]; then
  REGISTRY_ARGS="--registry=${NAN_NPM_REGISTRY}"
elif [ -n "${NPM_CONFIG_REGISTRY:-}" ]; then
  REGISTRY_ARGS="--registry=${NPM_CONFIG_REGISTRY}"
fi

PREFIX_ARGS=""
if [ -n "$INSTALL_DIR" ]; then
  mkdir -p "$INSTALL_DIR"
  PREFIX_ARGS="--prefix=${INSTALL_DIR}"
fi

log "正在安装 ${PACKAGE_NAME}..."
# shellcheck disable=SC2086
if ! npm install -g "${PACKAGE_NAME}@latest" ${PREFIX_ARGS} ${REGISTRY_ARGS}; then
  if [ -z "$REGISTRY_ARGS" ]; then
    log "默认源安装失败，尝试使用国内镜像 (https://registry.npmmirror.com)..."
    # shellcheck disable=SC2086
    npm install -g "${PACKAGE_NAME}@latest" ${PREFIX_ARGS} --registry=https://registry.npmmirror.com \
      || fail "npm 全局安装 ${PACKAGE_NAME} 失败"
  else
    fail "npm 全局安装 ${PACKAGE_NAME} 失败"
  fi
fi

if [ -n "$INSTALL_DIR" ]; then
  NPM_PREFIX="$INSTALL_DIR"
else
  NPM_PREFIX="$(npm prefix -g 2>/dev/null || true)"
fi
if [ -n "$NPM_PREFIX" ] && [ -d "${NPM_PREFIX}/bin" ]; then
  export PATH="${NPM_PREFIX}/bin:${PATH}"
  append_path_profile "${NPM_PREFIX}/bin"
fi

command -v nan >/dev/null 2>&1 || fail "安装完成但未在 PATH 中找到 nan，请重新打开终端后执行 nan start"

log "安装完成：$(nan version 2>/dev/null || echo "${PACKAGE_NAME}")"
if [ "${NAN_NO_START:-0}" = "1" ]; then
  log "已跳过自动启动（NAN_NO_START=1）。运行 nan start 即可打开工作台。"
  exit 0
fi

log "正在启动 NaN-Studio 并打开工作台..."
if [ "${NAN_NO_OPEN:-0}" = "1" ]; then
  nan start --no-open
else
  nan start
fi

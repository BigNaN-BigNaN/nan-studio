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

# Official values from https://nodejs.org/dist/v24.15.0/SHASUMS256.txt
expected_node_sha() {
  if [ -n "${NAN_NODE_SHA256:-}" ]; then
    printf '%s' "$NAN_NODE_SHA256"
    return 0
  fi
  case "$1" in
    node-v24.15.0-darwin-arm64.tar.gz) printf '372331b969779ab5d15b949884fc6eaf88d5afe87bde8ba881d6400b9100ffc4' ;;
    node-v24.15.0-darwin-x64.tar.gz) printf 'ffd5ee293467927f3ee731a553eb88fd1f48cf74eebc2d74a6babe4af228673b' ;;
    node-v24.15.0-linux-arm64.tar.gz) printf '73afc234d558c24919875f51c2d1ea002a2ada4ea6f83601a383869fefa64eed' ;;
    node-v24.15.0-linux-x64.tar.gz) printf '44836872d9aec49f1e6b52a9a922872db9a2b02d235a616a5681b6a85fec8d89' ;;
    # Other versions: ask nodejs.org itself, never the mirror that serves the file.
    *) curl -fsSL --connect-timeout 15 "https://nodejs.org/dist/v${NODE_INSTALL_VERSION}/SHASUMS256.txt" \
         | awk -v f="$1" '$2 == f { print $1 }' ;;
  esac
}

file_sha256() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | cut -d' ' -f1
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | cut -d' ' -f1
  elif command -v openssl >/dev/null 2>&1; then
    openssl dgst -sha256 "$1" | sed 's/^.* //'
  fi
}

confirm_npm_mirror() {
  if [ "${NAN_ALLOW_MIRROR:-0}" = "1" ]; then
    return 0
  fi
  if ! (: </dev/tty) 2>/dev/null; then
    return 1
  fi
  printf '[nan-studio] 默认源安装失败。是否改用第三方镜像 https://registry.npmmirror.com 安装？[y/N] ' >/dev/tty
  read -r answer </dev/tty || return 1
  case "$answer" in
    y|Y|yes|YES) return 0 ;;
    *) return 1 ;;
  esac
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

  expected_sha="$(expected_node_sha "$tarball" || true)"
  if [ -z "$expected_sha" ]; then
    fail "无法取得 ${tarball} 的官方校验值，已停止安装。可用 NAN_NODE_SHA256 指定，或手动安装 Node.js"
  fi

  mirrors="${NAN_NODE_MIRROR:-https://nodejs.org/dist https://npmmirror.com/mirrors/node}"
  downloaded=0
  for mirror in $mirrors; do
    url="${mirror%/}/v${NODE_INSTALL_VERSION}/${tarball}"
    log "正在下载 Node.js v${NODE_INSTALL_VERSION} (${url})..."
    if curl -fsSL --connect-timeout 15 "$url" -o "${tmp_dir}/${tarball}"; then
      actual_sha="$(file_sha256 "${tmp_dir}/${tarball}")"
      if [ -z "$actual_sha" ]; then
        fail "系统缺少 sha256sum、shasum 或 openssl，无法校验 Node.js 安装包"
      fi
      if [ "$actual_sha" = "$expected_sha" ]; then
        downloaded=1
        break
      fi
      log "安装包校验不通过，已丢弃 (${url})"
    else
      log "下载失败 (${url})"
    fi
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
  if [ -z "$REGISTRY_ARGS" ] && confirm_npm_mirror; then
    log "正在使用第三方镜像 (https://registry.npmmirror.com) 安装..."
    # shellcheck disable=SC2086
    npm install -g "${PACKAGE_NAME}@latest" ${PREFIX_ARGS} --registry=https://registry.npmmirror.com \
      || fail "npm 全局安装 ${PACKAGE_NAME} 失败"
  else
    fail "npm 全局安装 ${PACKAGE_NAME} 失败。如需使用第三方镜像，请设置 NAN_ALLOW_MIRROR=1 后重试"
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

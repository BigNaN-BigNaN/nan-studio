$ErrorActionPreference = 'Stop'

$PackageName = if ($env:NAN_PACKAGE_NAME) { $env:NAN_PACKAGE_NAME } else { 'nan-studio' }
$MinMajor = 24
$MinMinor = 15
$NodeInstallVersion = if ($env:NAN_NODE_VERSION) { $env:NAN_NODE_VERSION } else { '24.15.0' }
$InstallDir = if ($env:NAN_INSTALL_DIR) { $env:NAN_INSTALL_DIR.Trim() } else { '' }
$RuntimeNodeDir = if ($InstallDir) { Join-Path $InstallDir 'runtime\node' } else { Join-Path $HOME '.ns\runtime\node' }

function Write-Log([string]$Message) {
  Write-Host "[nan-studio] $Message" -ForegroundColor Cyan
}

function Test-NodeVersionOk {
  $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
  if (-not $nodeCmd) { return $false }
  try {
    $raw = (& node -v 2>$null).Trim().TrimStart('v')
    $parts = $raw.Split('.')
    $maj = [int]$parts[0]
    $min = [int]$parts[1]
    if ($maj -gt $MinMajor) { return $true }
    if ($maj -eq $MinMajor -and $min -ge $MinMinor) { return $true }
    return $false
  } catch {
    return $false
  }
}

function Add-ToUserPath([string]$DirPath) {
  if (-not (Test-Path $DirPath)) { return }
  if (-not ($env:PATH.Split(';') -contains $DirPath)) {
    $env:PATH = "$DirPath;$env:PATH"
  }
  $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
  $entries = if ($userPath) { $userPath.Split(';') | Where-Object { $_ -ne '' } } else { @() }
  if (-not ($entries -contains $DirPath)) {
    $nextPath = (@($DirPath) + $entries) -join ';'
    [Environment]::SetEnvironmentVariable('Path', $nextPath, 'User')
  }
}

function Install-PortableNode {
  $arch = if ([Environment]::Is64BitOperatingSystem) {
    if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }
  } else {
    throw "不支持 32 位系统，请使用 64 位 Windows。"
  }

  $zipName = "node-v$NodeInstallVersion-win-$arch.zip"
  $tmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("nan-node-" + [Guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $tmpDir -Force | Out-Null

  try {
    $mirrors = if ($env:NAN_NODE_MIRROR) {
      @($env:NAN_NODE_MIRROR)
    } else {
      @('https://nodejs.org/dist', 'https://npmmirror.com/mirrors/node')
    }
    $zipPath = Join-Path $tmpDir $zipName
    $downloaded = $false
    foreach ($m in $mirrors) {
      $url = "$($m.TrimEnd('/'))/v$NodeInstallVersion/$zipName"
      Write-Log "正在下载便携版 Node.js v$NodeInstallVersion ($url)..."
      try {
        Invoke-WebRequest -Uri $url -OutFile $zipPath -UseBasicParsing
        $downloaded = $true
        break
      } catch {
        Write-Log "下载失败，尝试下一个镜像..."
      }
    }
    if (-not $downloaded) {
      throw "下载 Node.js 失败，请检查网络或手动安装 Node.js >= $NodeInstallVersion"
    }

    $extractRoot = Join-Path $tmpDir 'extracted'
    Expand-Archive -Path $zipPath -DestinationPath $extractRoot -Force
    $innerDir = Join-Path $extractRoot "node-v$NodeInstallVersion-win-$arch"

    if (Test-Path $RuntimeNodeDir) {
      Remove-Item -Path $RuntimeNodeDir -Recurse -Force
    }
    New-Item -ItemType Directory -Path $RuntimeNodeDir -Force | Out-Null
    Copy-Item -Path (Join-Path $innerDir '*') -Destination $RuntimeNodeDir -Recurse -Force
    Add-ToUserPath $RuntimeNodeDir
    Write-Log "已安装便携版 Node.js $(& node -v) 到 $RuntimeNodeDir"
  } finally {
    Remove-Item -Path $tmpDir -Recurse -Force -ErrorAction SilentlyContinue
  }
}

if (Test-Path (Join-Path $RuntimeNodeDir 'node.exe')) {
  Add-ToUserPath $RuntimeNodeDir
}

if (Test-NodeVersionOk) {
  Write-Log "检测到满足要求的 Node.js $(& node -v)"
} else {
  Write-Log "未检测到 Node.js >= $MinMajor.$MinMinor.0，正在自动安装便携版 Node.js..."
  Install-PortableNode
}

$registry = if ($env:NAN_NPM_REGISTRY) {
  $env:NAN_NPM_REGISTRY
} elseif ($env:NPM_CONFIG_REGISTRY) {
  $env:NPM_CONFIG_REGISTRY
} else {
  ''
}

Write-Log "正在安装 $PackageName..."
$npmArgs = @('install', '-g', "$PackageName@latest")
if ($InstallDir) {
  New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
  $npmArgs += @('--prefix', $InstallDir)
}
if ($registry) {
  $npmArgs += @('--registry', $registry)
}

& npm @npmArgs
if ($LASTEXITCODE -ne 0) {
  if (-not $registry) {
    Write-Log '默认源安装失败，尝试切换国内镜像 (https://registry.npmmirror.com)...'
    $fallbackArgs = @('install', '-g', "$PackageName@latest", '--registry', 'https://registry.npmmirror.com')
    if ($InstallDir) {
      $fallbackArgs += @('--prefix', $InstallDir)
    }
    & npm @fallbackArgs
    if ($LASTEXITCODE -ne 0) {
      throw "安装 $PackageName 失败"
    }
  } else {
    throw "安装 $PackageName 失败"
  }
}

$npmPrefix = if ($InstallDir) { $InstallDir } else { (& npm prefix -g 2>$null).Trim() }
if ($npmPrefix) {
  Add-ToUserPath $npmPrefix
}

$nanCmd = Get-Command nan -ErrorAction SilentlyContinue
if (-not $nanCmd) {
  throw "安装完成但未在 PATH 中找到 nan，请重新打开 PowerShell 后执行 nan start"
}

Write-Log "安装完成，版本：$(& nan version 2>$null)"

if ($env:NAN_NO_START -eq '1') {
  Write-Log '已跳过自动启动（NAN_NO_START=1）。运行 nan start 即可打开工作台。'
  exit 0
}

Write-Log '正在启动 NaN-Studio 并打开工作台...'
if ($env:NAN_NO_OPEN -eq '1') {
  & nan start --no-open
} else {
  & nan start
}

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

# Official values from https://nodejs.org/dist/v24.15.0/SHASUMS256.txt
$NodeSha256 = @{
  'node-v24.15.0-win-arm64.zip' = 'c9eb7402eda26e2ba7e44b6727fc85a8de56c5095b1f71ebd3062892211aa116'
  'node-v24.15.0-win-x64.zip' = 'cc5149eabd53779ce1e7bdc5401643622d0c7e6800ade18928a767e940bb0e62'
}

function Get-ExpectedNodeSha([string]$FileName) {
  if ($env:NAN_NODE_SHA256) { return $env:NAN_NODE_SHA256.Trim() }
  if ($NodeSha256.ContainsKey($FileName)) { return $NodeSha256[$FileName] }
  # Other versions: ask nodejs.org itself, never the mirror that serves the file.
  $sums = (Invoke-WebRequest -Uri "https://nodejs.org/dist/v$NodeInstallVersion/SHASUMS256.txt" -UseBasicParsing).Content
  foreach ($line in ($sums -split "`n")) {
    $parts = $line.Trim() -split '\s+'
    if ($parts.Count -eq 2 -and $parts[1] -eq $FileName) { return $parts[0] }
  }
  throw "无法取得 $FileName 的官方校验值，已停止安装。可用 NAN_NODE_SHA256 指定，或手动安装 Node.js"
}

function Confirm-NpmMirror {
  if ($env:NAN_ALLOW_MIRROR -eq '1') { return $true }
  try {
    $answer = Read-Host '[nan-studio] 默认源安装失败。是否改用第三方镜像 https://registry.npmmirror.com 安装？[y/N]'
    return $answer -match '^(y|yes)$'
  } catch {
    return $false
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
    $expectedSha = Get-ExpectedNodeSha $zipName
    $zipPath = Join-Path $tmpDir $zipName
    $downloaded = $false
    foreach ($m in $mirrors) {
      $url = "$($m.TrimEnd('/'))/v$NodeInstallVersion/$zipName"
      Write-Log "正在下载便携版 Node.js v$NodeInstallVersion ($url)..."
      try {
        Invoke-WebRequest -Uri $url -OutFile $zipPath -UseBasicParsing
      } catch {
        Write-Log "下载失败 ($url)"
        continue
      }
      if ((Get-FileHash -Path $zipPath -Algorithm SHA256).Hash -eq $expectedSha) {
        $downloaded = $true
        break
      }
      Write-Log "安装包校验不通过，已丢弃 ($url)"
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
  if (-not $registry -and (Confirm-NpmMirror)) {
    Write-Log '正在使用第三方镜像 (https://registry.npmmirror.com) 安装...'
    $fallbackArgs = @('install', '-g', "$PackageName@latest", '--registry', 'https://registry.npmmirror.com')
    if ($InstallDir) {
      $fallbackArgs += @('--prefix', $InstallDir)
    }
    & npm @fallbackArgs
    if ($LASTEXITCODE -ne 0) {
      throw "安装 $PackageName 失败"
    }
  } else {
    throw "安装 $PackageName 失败。如需使用第三方镜像，请设置 NAN_ALLOW_MIRROR=1 后重试"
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

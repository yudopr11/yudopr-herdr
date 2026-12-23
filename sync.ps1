<#
.SYNOPSIS
  Sync custom Herdr mods, layout, and themes between this repo and ~/.config/herdr-app.
.PARAMETER Direction
  "pull" (default): copy from ~/.config/herdr-app -> this repo.
  "push": copy from this repo -> ~/.config/herdr-app.
#>
param(
  [ValidateSet("pull", "push")]
  [string]$Direction = "pull"
)

$ErrorActionPreference = "Stop"
$RepoRoot = $PSScriptRoot
$HerdrRoot = Join-Path $env:USERPROFILE ".config\herdr-app"

$Mods = @(
  "files-edited",
  "files-menu",
  "yudopr-changes",
  "yudopr-pane",
  "yudopr-side",
  "yudopr-tabs",
  "toast-edited"
)
$Layouts = @("yudopr.json", "yudopr.svg")
$Themes  = @("yulog-dark.json", "yulog-light.json")

$ExcludeFiles = @("gpui-kit.d.ts", "herdr.d.ts", "Thumbs.db", "desktop.ini")
$ExcludeDirs  = @(".preview", ".state")

function Copy-ModDir($src, $dst) {
  if (-not (Test-Path -LiteralPath $src)) {
    Write-Warning "Skipping missing mod: $src"
    return
  }
  New-Item -ItemType Directory -Path $dst -Force | Out-Null
  $robocopyArgs = @($src, $dst, "/E", "/NFL", "/NDL", "/NJH", "/NJS", "/NP")
  if ($ExcludeFiles.Count) { $robocopyArgs += "/XF"; $robocopyArgs += $ExcludeFiles }
  if ($ExcludeDirs.Count)  { $robocopyArgs += "/XD"; $robocopyArgs += $ExcludeDirs }
  & robocopy @robocopyArgs | Out-Null
  if ($LASTEXITCODE -ge 8) {
    throw "robocopy failed ($LASTEXITCODE) for $src -> $dst"
  }
}

$srcBase = if ($Direction -eq "pull") { $HerdrRoot } else { $RepoRoot }
$dstBase = if ($Direction -eq "pull") { $RepoRoot } else { $HerdrRoot }

Write-Host "Syncing ($Direction): $srcBase -> $dstBase"

foreach ($m in $Mods) {
  Copy-ModDir (Join-Path $srcBase "mods\$m") (Join-Path $dstBase "mods\$m")
}

New-Item -ItemType Directory -Path (Join-Path $dstBase "layouts") -Force | Out-Null
foreach ($l in $Layouts) {
  $sp = Join-Path $srcBase "layouts\$l"
  if (Test-Path -LiteralPath $sp) {
    Copy-Item -LiteralPath $sp -Destination (Join-Path $dstBase "layouts\$l") -Force
  }
}

New-Item -ItemType Directory -Path (Join-Path $dstBase "themes") -Force | Out-Null
foreach ($t in $Themes) {
  $sp = Join-Path $srcBase "themes\$t"
  if (Test-Path -LiteralPath $sp) {
    Copy-Item -LiteralPath $sp -Destination (Join-Path $dstBase "themes\$t") -Force
  }
}

Write-Host "Done."

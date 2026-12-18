# 扫 tabs 目录，生成 tabs/index.json
# 用法：双击项目根的「更新谱库.bat」，或在这里右键「使用 PowerShell 运行」

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$dir = Join-Path $root 'tabs'
if (-not (Test-Path -LiteralPath $dir)) {
    New-Item -ItemType Directory -Path $dir -Force | Out-Null
}

$exts = @('.gp', '.gp3', '.gp4', '.gp5', '.gpx', '.gp7', '.gp8', '.musicxml', '.xml', '.mxl', '.capx', '.tex')

$files = Get-ChildItem -LiteralPath $dir -File |
    Where-Object { $exts -contains $_.Extension.ToLower() } |
    Sort-Object LastWriteTime -Descending

function Esc([string]$s) {
    return $s.Replace('\', '\\').Replace('"', '\"')
}

$rows = @()
foreach ($f in $files) {
    $line = '    {{ "file": "{0}", "size": {1}, "format": "{2}", "added": "{3}" }}' -f `
        (Esc $f.Name), $f.Length, $f.Extension.TrimStart('.').ToLower(), $f.LastWriteTime.ToString('yyyy-MM-dd')
    $rows += $line
}

$body = if ($rows.Count -gt 0) { $rows -join ",`n" } else { '' }
$json = @"
{
  "updated": "$((Get-Date).ToString('yyyy-MM-dd HH:mm'))",
  "count": $($rows.Count),
  "items": [
$body
  ]
}
"@

$target = Join-Path $dir 'index.json'
[System.IO.File]::WriteAllText($target, $json, (New-Object System.Text.UTF8Encoding $false))

Write-Host ('index.json 已更新：{0} 首' -f $rows.Count)
if ($rows.Count -eq 0) {
    Write-Host 'tabs 目录里还没有谱文件。把 .gp5 / .gpx / .gp 放进来再跑一次。'
}

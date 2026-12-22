# 扫 tabs 目录，生成 tabs/index.json
# 用法：双击 tools 目录的「更新谱库.bat」，或在这里右键「使用 PowerShell 运行」

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$dir = Join-Path $root 'tabs'
if (-not (Test-Path -LiteralPath $dir)) {
    New-Item -ItemType Directory -Path $dir -Force | Out-Null
}

$exts = @('.gp', '.gp3', '.gp4', '.gp5', '.gpx', '.gp7', '.gp8', '.musicxml', '.xml', '.mxl', '.capx', '.tex')

$files = Get-ChildItem -LiteralPath $dir -File |
    Where-Object { $exts -contains $_.Extension.ToLower() } |
    Sort-Object Name

function Esc([string]$s) {
    return $s.Replace('\', '\\').Replace('"', '\"')
}

# 可选元数据：tabs/meta.json，按文件名写 title / artist / difficulty
$meta = @{}
$metaPath = Join-Path $dir 'meta.json'
if (Test-Path -LiteralPath $metaPath) {
    try {
        $metaObj = Get-Content -LiteralPath $metaPath -Raw -Encoding UTF8 | ConvertFrom-Json
        foreach ($prop in $metaObj.PSObject.Properties) {
            if ($prop.Value -and $prop.Value -isnot [string]) { $meta[$prop.Name] = $prop.Value }
        }
    } catch {
        Write-Host 'tabs/meta.json 格式有误，本次忽略元数据。'
    }
}

$rows = @()
foreach ($f in $files) {
    $extra = ''
    if ($meta.ContainsKey($f.Name)) {
        $m = $meta[$f.Name]
        if ($m.title) { $extra += ', "title": "' + (Esc ([string]$m.title)) + '"' }
        if ($m.artist) { $extra += ', "artist": "' + (Esc ([string]$m.artist)) + '"' }
        if ($m.difficulty) { $extra += ', "difficulty": "' + (Esc ([string]$m.difficulty)) + '"' }
    }
    $line = '    {{ "file": "{0}", "size": {1}, "format": "{2}", "added": "{3}"{4} }}' -f `
        (Esc $f.Name), $f.Length, $f.Extension.TrimStart('.').ToLower(), $f.LastWriteTime.ToString('yyyy-MM-dd'), $extra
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

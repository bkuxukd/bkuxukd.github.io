# bxd.info local preview server (loopback only, no dependencies, Windows PowerShell 5+ compatible)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$port = 8787
$url = "http://127.0.0.1:$port/widget.html#tab"

$listener = $null
try {
    $listener = New-Object System.Net.Sockets.TcpListener -ArgumentList @([System.Net.IPAddress]::Loopback, $port)
    $listener.Start()
} catch {
    Write-Host "Port $port is already in use. Opening existing preview URL..."
    if ($env:BXD_NO_OPEN -ne '1') { Start-Process $url }
    exit 0
}

$mime = @{
    '.html' = 'text/html; charset=utf-8'
    '.css' = 'text/css; charset=utf-8'
    '.js' = 'application/javascript; charset=utf-8'
    '.json' = 'application/json; charset=utf-8'
    '.png' = 'image/png'
    '.jpg' = 'image/jpeg'
    '.jpeg' = 'image/jpeg'
    '.gif' = 'image/gif'
    '.svg' = 'image/svg+xml'
    '.ico' = 'image/x-icon'
    '.woff' = 'font/woff'
    '.woff2' = 'font/woff2'
    '.ttf' = 'font/ttf'
    '.otf' = 'font/otf'
    '.sf3' = 'application/octet-stream'
    '.gp' = 'application/octet-stream'
    '.gp3' = 'application/octet-stream'
    '.gp4' = 'application/octet-stream'
    '.gp5' = 'application/octet-stream'
    '.gp7' = 'application/octet-stream'
    '.gpx' = 'application/octet-stream'
    '.mxl' = 'application/octet-stream'
    '.xml' = 'application/xml'
    '.webmanifest' = 'application/manifest+json'
    '.txt' = 'text/plain; charset=utf-8'
}

$rootFull = [System.IO.Path]::GetFullPath($root)
Write-Host ""
Write-Host " bxd.info local preview is running:"
Write-Host "   http://127.0.0.1:$port/widget.html"
Write-Host " Press Ctrl+C or close this window to stop."
Write-Host ""
if ($env:BXD_NO_OPEN -ne '1') { Start-Process $url }

function Send-Response {
    param($Stream, [int]$Status, [string]$StatusText, [string]$ContentType, [byte[]]$Body, [string]$Method)
    $len = 0
    if ($Body) { $len = $Body.Length }
    $head = "HTTP/1.1 $Status $StatusText`r`nContent-Type: $ContentType`r`nContent-Length: $len`r`nCache-Control: no-store`r`nConnection: close`r`n`r`n"
    $headBytes = [System.Text.Encoding]::ASCII.GetBytes($head)
    $Stream.Write($headBytes, 0, $headBytes.Length)
    if ($Method -ne 'HEAD' -and $Body -and $len -gt 0) {
        $Stream.Write($Body, 0, $Body.Length)
    }
    $Stream.Flush()
}

try {
    while ($true) {
        $client = $listener.AcceptTcpClient()
        try {
            $client.ReceiveTimeout = 5000
            $client.SendTimeout = 15000
            $stream = $client.GetStream()
            $reader = New-Object System.IO.StreamReader($stream, [System.Text.Encoding]::ASCII, $false, 1024, $true)
            $requestLine = $reader.ReadLine()
            if ([string]::IsNullOrEmpty($requestLine)) { continue }
            while ($true) {
                $line = $reader.ReadLine()
                if ([string]::IsNullOrEmpty($line)) { break }
            }
            $parts = $requestLine.Split(' ')
            if ($parts.Length -lt 2) {
                $b = [System.Text.Encoding]::UTF8.GetBytes('Bad Request')
                Send-Response $stream 400 'Bad Request' 'text/plain; charset=utf-8' $b $parts[0]
                continue
            }
            $method = $parts[0].ToUpperInvariant()
            $target = $parts[1]
            $path = $target
            $q = $path.IndexOf('?')
            if ($q -ge 0) { $path = $path.Substring(0, $q) }
            $path = [System.Uri]::UnescapeDataString($path)
            if ($path -eq '/' -or $path -eq '') { $path = '/widget.html' }

            $rel = $path.TrimStart('/').Replace('/', '\')
            $full = [System.IO.Path]::GetFullPath((Join-Path $rootFull $rel))
            $prefix = $rootFull.TrimEnd('\') + '\'
            if ($full -ne $rootFull -and -not $full.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase)) {
                $b = [System.Text.Encoding]::UTF8.GetBytes('Forbidden')
                Send-Response $stream 403 'Forbidden' 'text/plain; charset=utf-8' $b $method
                continue
            }
            if (Test-Path -LiteralPath $full -PathType Container) {
                $full = Join-Path $full 'index.html'
            }
            if (-not (Test-Path -LiteralPath $full -PathType Leaf)) {
                $b = [System.Text.Encoding]::UTF8.GetBytes('Not Found')
                Send-Response $stream 404 'Not Found' 'text/plain; charset=utf-8' $b $method
                continue
            }

            $bytes = [System.IO.File]::ReadAllBytes($full)
            $ext = [System.IO.Path]::GetExtension($full).ToLowerInvariant()
            $ct = $mime[$ext]
            if (-not $ct) { $ct = 'application/octet-stream' }
            Send-Response $stream 200 'OK' $ct $bytes $method
        } catch {
            # client disconnected or bad request; keep serving
        } finally {
            try { $client.Close() } catch {}
        }
    }
} finally {
    try { $listener.Stop() } catch {}
}
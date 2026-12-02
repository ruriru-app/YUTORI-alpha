param(
  [int]$Port = 6894,
  [switch]$NoOpen
)
$ErrorActionPreference = 'Stop'
$appRoot = [System.IO.Path]::GetFullPath($PSScriptRoot).TrimEnd([System.IO.Path]::DirectorySeparatorChar) + [System.IO.Path]::DirectorySeparatorChar
$alphaUrl = "http://127.0.0.1:$Port/"
$listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, $Port)
$types = @{
  '.html' = 'text/html; charset=utf-8'
  '.mjs' = 'text/javascript; charset=utf-8'
  '.js' = 'text/javascript; charset=utf-8'
  '.css' = 'text/css; charset=utf-8'
  '.svg' = 'image/svg+xml'
  '.png' = 'image/png'
  '.ttf' = 'font/ttf'
  '.webmanifest' = 'application/manifest+json'
}
function Send-Response($Stream, $Status, $Type, [byte[]]$Bytes, [bool]$HeadersOnly) {
  $newline = [string][char]13 + [string][char]10
  $header = @(
    "HTTP/1.1 $Status",
    "Content-Type: $Type",
    "Content-Length: $($Bytes.Length)",
    'X-YUTORI-Alpha: 1',
    'X-Content-Type-Options: nosniff',
    'Cache-Control: no-cache',
    'Connection: close',
    '',
    ''
  ) -join $newline
  $encoded = [System.Text.Encoding]::ASCII.GetBytes($header)
  $Stream.Write($encoded, 0, $encoded.Length)
  if (-not $HeadersOnly -and $Bytes.Length -gt 0) { $Stream.Write($Bytes, 0, $Bytes.Length) }
}
try {
  $listener.Start()
} catch {
  if (-not $NoOpen) {
    try {
      $existing = Invoke-WebRequest -Uri $alphaUrl -Method Head -UseBasicParsing -TimeoutSec 3
      if ($existing.Headers['X-YUTORI-Alpha'] -eq '1') {
        Start-Process $alphaUrl
        exit 0
      }
    } catch {}
  }
  throw "Port $Port could not be opened for YUTORI alpha."
}
try {
  if (-not $NoOpen) { Start-Process $alphaUrl }
  Write-Output "YUTORI alpha: $alphaUrl"
  while ($true) {
    $client = $listener.AcceptTcpClient()
    try {
      $client.ReceiveTimeout = 5000
      $client.SendTimeout = 5000
      $stream = $client.GetStream()
      $reader = [System.IO.StreamReader]::new($stream, [System.Text.Encoding]::ASCII, $false, 1024, $true)
      $request = $reader.ReadLine()
      if ($request -notmatch '^(GET|HEAD) ([^ ]{1,4096}) HTTP/1\.[01]$') {
        Send-Response $stream '400 Bad Request' 'text/plain' ([byte[]]@()) $false
        continue
      }
      $headersOnly = $Matches[1] -eq 'HEAD'
      $rawPath = $Matches[2]
      $requestHost = ''
      for ($lineNumber = 0; $lineNumber -lt 100; $lineNumber++) {
        $line = $reader.ReadLine()
        if ([string]::IsNullOrEmpty($line)) { break }
        if ($line -match '^Host:\s*(.*?)\s*$') { $requestHost = $Matches[1] }
      }
      if ($requestHost -ne "127.0.0.1:${Port}") {
        Send-Response $stream '403 Forbidden' 'text/plain' ([byte[]]@()) $headersOnly
        continue
      }
      $relative = [System.Uri]::UnescapeDataString(($rawPath -split '\?', 2)[0]).TrimStart('/')
      if ([string]::IsNullOrEmpty($relative)) { $relative = 'index.html' }
      if ($relative -match '(^|/)(?:\.|\.\.)(/|$)|[:\\]') {
        Send-Response $stream '403 Forbidden' 'text/plain' ([byte[]]@()) $headersOnly
        continue
      }
      $fullPath = [System.IO.Path]::GetFullPath([System.IO.Path]::Combine($appRoot, $relative))
      $extension = [System.IO.Path]::GetExtension($fullPath)
      if (-not $fullPath.StartsWith($appRoot, [System.StringComparison]::OrdinalIgnoreCase) -or
          -not $types.ContainsKey($extension) -or -not [System.IO.File]::Exists($fullPath)) {
        Send-Response $stream '404 Not Found' 'text/plain' ([byte[]]@()) $headersOnly
        continue
      }
      Send-Response $stream '200 OK' $types[$extension] ([System.IO.File]::ReadAllBytes($fullPath)) $headersOnly
    } catch {
      Write-Verbose $_.Exception.Message
    } finally {
      $client.Dispose()
    }
  }
} finally {
  $listener.Stop()
}

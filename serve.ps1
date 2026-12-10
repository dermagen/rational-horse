# serve.ps1 -- a minimal static server for trying the browser build locally.
# Serves docs/ (what GitHub Pages publishes) on http://localhost:PORT/ and
# sends the headers that make pages cross-origin isolated, so the page needs
# no service worker here.
#   powershell -ExecutionPolicy Bypass -File serve.ps1 [-Port 8080]
# then open http://localhost:8080/
# -NoHeaders leaves the two headers out, to try docs/sw.js as GitHub Pages would.
param([int] $Port = 8080, [switch] $NoHeaders)

$root = Join-Path $PSScriptRoot 'docs'
$types = @{ '.html' = 'text/html; charset=utf-8'; '.js' = 'text/javascript; charset=utf-8';
            '.css' = 'text/css; charset=utf-8'; '.wasm' = 'application/wasm';
            '.json' = 'application/json'; '.svg' = 'image/svg+xml'; '.png' = 'image/png' }

$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add("http://localhost:$Port/")
$listener.Start()
Write-Host "Serving $root on http://localhost:$Port/  (Ctrl+C to stop)"
try {
  while ($listener.IsListening) {
    $ctx = $listener.GetContext()
    $res = $ctx.Response
    try {
      $rel = [Uri]::UnescapeDataString($ctx.Request.Url.AbsolutePath).TrimStart('/')
      if ($rel -eq '' -or $rel.EndsWith('/')) { $rel += 'index.html' }
      $path = [IO.Path]::GetFullPath((Join-Path $root $rel))
      if (-not $path.StartsWith($root, [StringComparison]::OrdinalIgnoreCase) -or
          -not (Test-Path -LiteralPath $path -PathType Leaf)) {
        if (Test-Path -LiteralPath $path -PathType Container) {
          $res.Redirect($ctx.Request.Url.AbsolutePath + '/')
        } else { $res.StatusCode = 404 }
      } else {
        $bytes = [IO.File]::ReadAllBytes($path)
        $ext = [IO.Path]::GetExtension($path).ToLower()
        $res.ContentType = if ($types.ContainsKey($ext)) { $types[$ext] } else { 'application/octet-stream' }
        if (-not $NoHeaders) {
          $res.Headers.Add('Cross-Origin-Opener-Policy', 'same-origin')
          $res.Headers.Add('Cross-Origin-Embedder-Policy', 'require-corp')
        }
        $res.Headers.Add('Cache-Control', 'no-cache')
        $res.OutputStream.Write($bytes, 0, $bytes.Length)
      }
    } catch { $res.StatusCode = 500 }
    $res.Close()
  }
} finally { $listener.Stop() }

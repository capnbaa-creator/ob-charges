# Serves the app folder on http://localhost:<Port>/ for testing on this computer.
# Development only: the real app is hosted as static files (see README).
param([int]$Port = 8123)

$root = (Resolve-Path (Split-Path $PSScriptRoot -Parent)).Path
$types = @{
    '.html' = 'text/html; charset=utf-8'
    '.css'  = 'text/css; charset=utf-8'
    '.js'   = 'text/javascript; charset=utf-8'
    '.json' = 'application/json; charset=utf-8'
    '.webmanifest' = 'application/manifest+json; charset=utf-8'
    '.png'  = 'image/png'
    '.svg'  = 'image/svg+xml'
}

$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add("http://localhost:$Port/")
$listener.Start()
Write-Host "Serving $root at http://localhost:$Port/  (Ctrl+C to stop)"

try {
    while ($listener.IsListening) {
        $ctx = $listener.GetContext()
        $res = $ctx.Response
        try {
            $rel = [Uri]::UnescapeDataString($ctx.Request.Url.AbsolutePath).TrimStart('/')
            if ($rel -eq '' -or $rel.EndsWith('/')) { $rel += 'index.html' }
            $path = [IO.Path]::GetFullPath((Join-Path $root $rel))
            if ($path.StartsWith($root + [IO.Path]::DirectorySeparatorChar) -and (Test-Path $path -PathType Leaf)) {
                $bytes = [IO.File]::ReadAllBytes($path)
                $type = $types[[IO.Path]::GetExtension($path).ToLower()]
                if (-not $type) { $type = 'application/octet-stream' }
                $res.ContentType = $type
                $res.Headers['Cache-Control'] = 'no-cache'
                $res.ContentLength64 = $bytes.Length
                $res.OutputStream.Write($bytes, 0, $bytes.Length)
            } else {
                $res.StatusCode = 404
            }
            Write-Host "$($res.StatusCode) $($ctx.Request.HttpMethod) $($ctx.Request.Url.AbsolutePath)"
        } catch {
            Write-Host "error: $_"
        } finally {
            $res.Close()
        }
    }
} finally {
    $listener.Stop()
}

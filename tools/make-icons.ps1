# Regenerates the app icons in ..\icons. Run only if the icon design changes.
Add-Type -AssemblyName System.Drawing

$outDir = Join-Path (Split-Path $PSScriptRoot -Parent) 'icons'
New-Item -ItemType Directory -Force $outDir | Out-Null

function New-Icon([int]$size, [double]$scale, [string]$name) {
    $bmp = New-Object System.Drawing.Bitmap $size, $size
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = 'AntiAlias'
    $g.Clear([System.Drawing.Color]::FromArgb(255, 13, 107, 96))

    # Three sheet rows: two ticked, one still to do. $scale shrinks the drawing
    # toward the centre so a maskable icon keeps it inside the safe zone.
    $white = [System.Drawing.Color]::White
    $pen = New-Object System.Drawing.Pen $white, ($size * 0.06 * $scale)
    $pen.StartCap = 'Round'; $pen.EndCap = 'Round'; $pen.LineJoin = 'Round'
    $faint = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(150, 255, 255, 255)), ($size * 0.06 * $scale)
    $faint.StartCap = 'Round'; $faint.EndCap = 'Round'

    $p = { param($v) [single]($size * (0.5 + ($v - 0.5) * $scale)) }
    $rows = 0.30, 0.50, 0.70
    for ($i = 0; $i -lt 3; $i++) {
        $y = $rows[$i]
        if ($i -lt 2) {
            $pts = @(
                (New-Object System.Drawing.PointF (& $p 0.22), (& $p ($y + 0.00))),
                (New-Object System.Drawing.PointF (& $p 0.28), (& $p ($y + 0.06))),
                (New-Object System.Drawing.PointF (& $p 0.39), (& $p ($y - 0.06)))
            )
            $g.DrawLines($pen, [System.Drawing.PointF[]]$pts)
            $g.DrawLine($pen, (& $p 0.50), (& $p $y), (& $p 0.78), (& $p $y))
        } else {
            $r = $size * 0.055 * $scale
            $g.DrawEllipse($faint, (& $p 0.305) - $r, (& $p $y) - $r, 2 * $r, 2 * $r)
            $g.DrawLine($faint, (& $p 0.50), (& $p $y), (& $p 0.78), (& $p $y))
        }
    }

    $bmp.Save((Join-Path $outDir $name), [System.Drawing.Imaging.ImageFormat]::Png)
    $g.Dispose(); $bmp.Dispose()
}

New-Icon 192 0.92 'icon-192.png'
New-Icon 512 0.92 'icon-512.png'
New-Icon 512 0.68 'icon-maskable-512.png'
New-Icon 180 0.92 'apple-touch-icon.png'
Get-ChildItem $outDir | Select-Object Name, Length

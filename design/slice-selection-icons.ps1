Add-Type -AssemblyName System.Drawing
$ErrorActionPreference = 'Stop'

$sourcePath = Join-Path $PSScriptRoot 'icon-sheet-selection.png'
$outputPath = Join-Path (Split-Path $PSScriptRoot -Parent) 'apps/web/public/icons'
New-Item -ItemType Directory -Force -Path $outputPath | Out-Null
$names = @(
  'selectionLasso', 'selectionRectangle', 'selectionEllipse', 'selectionReplace',
  'selectionAdd', 'selectionSubtract', 'selectionInvert', 'selectionClear'
)
$sheet = [System.Drawing.Bitmap]::new($sourcePath)
try {
  if ($sheet.Width -ne 1536 -or $sheet.Height -ne 1024) {
    throw 'Selection sheet dimensions changed; update the grid before slicing.'
  }
  for ($index = 0; $index -lt $names.Count; $index++) {
    $cellX = ($index % 4) * 384
    $cellY = [int][Math]::Floor($index / 4) * 512
    $left = $cellX + 384
    $top = $cellY + 512
    $right = -1
    $bottom = -1
    # Locate the actual glyph within its cell; generation may offset its center.
    for ($y = $cellY; $y -lt $cellY + 512; $y++) {
      for ($x = $cellX; $x -lt $cellX + 384; $x++) {
        $pixel = $sheet.GetPixel($x, $y)
        if ([Math]::Max($pixel.R, [Math]::Max($pixel.G, $pixel.B)) -lt 96) { continue }
        $left = [Math]::Min($left, $x)
        $top = [Math]::Min($top, $y)
        $right = [Math]::Max($right, $x)
        $bottom = [Math]::Max($bottom, $y)
      }
    }
    if ($right -lt 0) { throw ('Empty icon cell: ' + $names[$index]) }
    $left = [Math]::Max($cellX, $left - 2)
    $top = [Math]::Max($cellY, $top - 2)
    $width = [Math]::Min($cellX + 383, $right + 2) - $left + 1
    $height = [Math]::Min($cellY + 511, $bottom + 2) - $top + 1
    $glyph = [System.Drawing.Bitmap]::new($width, $height, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    try {
      for ($y = 0; $y -lt $height; $y++) {
        for ($x = 0; $x -lt $width; $x++) {
          $pixel = $sheet.GetPixel($left + $x, $top + $y)
          $brightness = [Math]::Max($pixel.R, [Math]::Max($pixel.G, $pixel.B))
          $alpha = [int][Math]::Round([Math]::Min(255, [Math]::Max(0, ($brightness - 24) * 255 / 224)))
          if ($alpha -gt 0) {
            $glyph.SetPixel($x, $y, [System.Drawing.Color]::FromArgb($alpha, 255, 255, 255))
          }
        }
      }
      $icon = [System.Drawing.Bitmap]::new(220, 220, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
      try {
        $graphics = [System.Drawing.Graphics]::FromImage($icon)
        try {
          $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
          $graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
          $scale = 184.0 / [Math]::Max($width, $height)
          $drawWidth = [single]($width * $scale)
          $drawHeight = [single]($height * $scale)
          $destination = [System.Drawing.RectangleF]::new([single]((220 - $drawWidth) / 2), [single]((220 - $drawHeight) / 2), $drawWidth, $drawHeight)
          $graphics.DrawImage($glyph, $destination)
        } finally { $graphics.Dispose() }
        $icon.Save((Join-Path $outputPath ($names[$index] + '.png')), [System.Drawing.Imaging.ImageFormat]::Png)
      } finally { $icon.Dispose() }
    } finally { $glyph.Dispose() }
    Write-Output ($names[$index] + ': ' + $left + ',' + $top + ' ' + $width + 'x' + $height)
  }
} finally { $sheet.Dispose() }

Add-Type -AssemblyName System.Drawing
$ErrorActionPreference = 'Stop'

$sourcePath = Join-Path $PSScriptRoot 'icon-sheet-v5.png'
$outputPath = Join-Path (Split-Path $PSScriptRoot -Parent) 'apps/web/public/icons'
New-Item -ItemType Directory -Force -Path $outputPath | Out-Null

$names = @(
  'gallery', 'actions', 'adjustments', 'selection', 'transform', 'undo', 'redo', 'eyedropper',
  'brush', 'smudge', 'eraser', 'fill', 'gradient', 'quickshape', 'symmetry', 'perspectiveGuide',
  'brushLibrary', 'brushStudio', 'brushSize', 'opacity', 'pressureCurve', 'stabilizer', 'color', 'palette',
  'layers', 'addLayer', 'layerGroup', 'visible', 'hidden', 'lock', 'alphaLock', 'clippingMask',
  'layerMask', 'mergeDown', 'duplicate', 'delete', 'export', 'sync', 'connectors', 'aiRefine'
)

function Save-Mask($bitmap, $path) {
  $bitmap.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
  $bitmap.Dispose()
}

$sheet = [System.Drawing.Bitmap]::new($sourcePath)
try {
  if ($sheet.Width -ne 2560 -or $sheet.Height -ne 1600) {
    throw 'The icon sheet dimensions changed; update the grid coordinates before slicing.'
  }
  for ($index = 0; $index -lt $names.Count; $index++) {
    $name = $names[$index]
    $column = $index % 8
    $row = [Math]::Floor($index / 8)
    $centerX = 184 + 312 * $column
    $centerY = 224 + 294 * $row
    $icon = [System.Drawing.Bitmap]::new(220, 220, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    if ($name -eq 'color') {
      $outline = [System.Drawing.Bitmap]::new(220, 220, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
      $fill = [System.Drawing.Bitmap]::new(220, 220, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    }
    for ($y = 0; $y -lt 220; $y++) {
      # The tile borders sit close to the top and bottom of a 220 px cell crop.
      if ($y -lt 15 -or $y -ge 205) { continue }
      for ($x = 0; $x -lt 220; $x++) {
        $pixel = $sheet.GetPixel($centerX + $x - 110, $centerY + $y - 110)
        $brightest = [Math]::Max($pixel.R, [Math]::Max($pixel.G, $pixel.B))
        $alpha = [int][Math]::Round([Math]::Min(255, [Math]::Max(0, ($brightest - 72) * 255 / 135)))
        if ($alpha -eq 0) { continue }
        $maskPixel = [System.Drawing.Color]::FromArgb($alpha, 255, 255, 255)
        $icon.SetPixel($x, $y, $maskPixel)
        if ($name -eq 'color') {
          if ($pixel.R -gt $pixel.G + 50 -and $pixel.R -gt $pixel.B + 20) {
            $fill.SetPixel($x, $y, $maskPixel)
          } else {
            $outline.SetPixel($x, $y, $maskPixel)
          }
        }
      }
    }
    Save-Mask $icon (Join-Path $outputPath "$name.png")
    if ($name -eq 'color') {
      Save-Mask $outline (Join-Path $outputPath 'color-outline.png')
      Save-Mask $fill (Join-Path $outputPath 'color-fill.png')
    }
  }
} finally {
  $sheet.Dispose()
}

# Draws the README cover (assets/cover.png, 1600x1000), the icon (assets/icon.png, 256x256, which
# Orca shows as the project's icon), the GitHub social preview (assets/social-preview.png,
# 1280x640, uploaded by hand in Settings) and the gallery: one image per tab and per theme
# (assets/screenshots/<tab>-<light|dark>.png, 1600x1000). The window and the ground are dark in all
# of them; the panel's capture inside it is in its own theme. The cover and the gallery carry
# captures of the real panel (assets/screenshots/cover.png, the Sandbox tab in dark, and
# assets/screenshots/panel/<tab>-<light|dark>.png): CLAUDE.md says how they are taken. The icon is
# drawn from shapes.
# Run from the repository root: powershell -NoProfile -File assets/draw-images.ps1
Add-Type -AssemblyName System.Drawing

$assets = Split-Path -Parent $MyInvocation.MyCommand.Path

function Get-Color([string]$hex, [int]$alpha = 255) {
  $c = [System.Drawing.ColorTranslator]::FromHtml($hex)
  return [System.Drawing.Color]::FromArgb($alpha, $c.R, $c.G, $c.B)
}

$ground = Get-Color '#1E222A'
$frame = Get-Color '#181B22'
$sheet = Get-Color '#2C313C'
$line = Get-Color '#565E6E'

function New-RoundedPath([float]$x, [float]$y, [float]$w, [float]$h, [float]$r) {
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = $r * 2
  $path.AddArc($x, $y, $d, $d, 180, 90)
  $path.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
  $path.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
  $path.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
  $path.CloseFigure()
  return $path
}

function Fill-Rounded($g, $color, [float]$x, [float]$y, [float]$w, [float]$h, [float]$r) {
  $brush = New-Object System.Drawing.SolidBrush $color
  $path = New-RoundedPath $x $y $w $h $r
  $g.FillPath($brush, $path)
  $brush.Dispose(); $path.Dispose()
}

function Fill-Gradient($g, $from, $to, [float]$x, [float]$y, [float]$w, [float]$h, [float]$r) {
  $brush = New-Object System.Drawing.Drawing2D.LinearGradientBrush((New-Object System.Drawing.PointF $x, $y), (New-Object System.Drawing.PointF ($x + $w), ($y + $h)), $from, $to)
  $path = New-RoundedPath $x $y $w $h $r
  $g.FillPath($brush, $path)
  $brush.Dispose(); $path.Dispose()
}

function Write-Text($g, [string]$text, [string]$font, [float]$size, $color, [float]$x, [float]$y) {
  $f = New-Object System.Drawing.Font($font, $size)
  $b = New-Object System.Drawing.SolidBrush $color
  $g.DrawString($text, $f, $b, $x, $y)
  $f.Dispose(); $b.Dispose()
}

function Draw-Lines($g, [float]$x, [float]$y, [float]$w, [float[]]$fractions, [float]$gap) {
  foreach ($fraction in $fractions) {
    Fill-Rounded $g $line $x $y ($w * $fraction) 8 4
    $y += $gap
  }
}

function New-Canvas([int]$w, [int]$h) {
  $bitmap = New-Object System.Drawing.Bitmap $w, $h
  $g = [System.Drawing.Graphics]::FromImage($bitmap)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  return @($bitmap, $g)
}

# The icon: the accent's gradient square with the repo's symbol, drawn where the cover puts it
# (120,250, 120 px). $glyph draws the symbol in those coordinates.
function Draw-Icon($g, $cover, [scriptblock]$glyph) {
  Fill-Gradient $g (Get-Color $cover.Accent) (Get-Color $cover.AccentDark) 120 250 120 120 26
  & $glyph $g
}

# The cover, 1600 px wide plus $extra on each side: the ground and the glow fill it all, the
# content stays in the middle 1600x1000.
function Draw-Cover($g, $cover, [int]$extra) {
  $width = 1600 + 2 * $extra
  $g.Clear($ground)
  $glow = New-Object System.Drawing.Drawing2D.LinearGradientBrush((New-Object System.Drawing.Point 0, 0), (New-Object System.Drawing.Point $width, 1000), (Get-Color $cover.Accent 70), (Get-Color $cover.Accent 0))
  $g.FillRectangle($glow, 0, 0, $width, 1000)
  $glow.Dispose()
  $g.TranslateTransform($extra, 0)
  Draw-Icon $g $cover $cover.Glyph
  Write-Text $g $cover.Title 'Segoe UI Semibold' 60 (Get-Color '#ECEFF4') 112 400
  for ($i = 0; $i -lt $cover.Text.Count; $i++) {
    Write-Text $g $cover.Text[$i] 'Segoe UI' 28 (Get-Color '#A0A8B6') 120 (520 + $i * 46)
  }
  Fill-Rounded $g $frame 900 90 580 820 28
  for ($i = 0; $i -lt 3; $i++) { Fill-Rounded $g $line (936 + $i * 40) 122 22 22 11 }
  & $cover.Picture $g
  $g.ResetTransform()
}

# A capture of the interface inside the window's hollow (930,176, 520x700, as the cover leaves it):
# fitted to the hollow's width, what overflows at the bottom cut off, the corners rounded. $file is
# relative to screenshots/ next to this script. A shorter capture leaves the sheet's colour below.
function Draw-Screenshot($g, [string]$file = 'cover.png', [float]$x = 930, [float]$y = 176, [float]$w = 520, [float]$h = 700, [float]$r = 14) {
  $path = Join-Path (Join-Path $assets 'screenshots') $file
  if (-not (Test-Path $path)) { throw "Missing capture: $path" }
  $bytes = [System.IO.File]::ReadAllBytes($path)
  $stream = New-Object System.IO.MemoryStream (, $bytes)
  $image = [System.Drawing.Image]::FromStream($stream)
  $scale = $w / $image.Width
  $shown = [Math]::Min($h, $image.Height * $scale)
  $attributes = New-Object System.Drawing.Imaging.ImageAttributes
  $attributes.SetWrapMode([System.Drawing.Drawing2D.WrapMode]::TileFlipXY)
  $clip = New-RoundedPath $x $y $w $h $r
  $state = $g.Save()
  $g.SetClip($clip)
  Fill-Rounded $g $sheet $x $y $w $h $r
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $destination = New-Object System.Drawing.RectangleF $x, $y, $w, $shown
  $g.DrawImage($image, [System.Drawing.Rectangle]::Round($destination), 0, 0, $image.Width, [int][Math]::Round($shown / $scale), [System.Drawing.GraphicsUnit]::Pixel, $attributes)
  $g.Restore($state)
  $attributes.Dispose(); $clip.Dispose(); $image.Dispose(); $stream.Dispose()
}

# The gallery of a plugin: one image per view, composed as the cover. On the left the view's title
# and text, on the right the window with the panel's capture (screenshots/panel/<Name>.png), 1600x1000,
# in screenshots/<Name>.png. $views: one @{ Name; Title; Text = @('...') } per view, where Name is the
# file name without extension (the manifest's screenshots[].path names the same file).
function Save-Gallery($cover, $views) {
  $folder = Join-Path $assets 'screenshots'
  foreach ($view in $views) {
    $script:galleryPanel = "panel/$($view.Name).png"
    $page = @{ Accent = $cover.Accent; AccentDark = $cover.AccentDark; Glyph = $cover.Glyph; Title = $view.Title; Text = $view.Text }
    $page.Picture = { param($g) Draw-Screenshot $g $script:galleryPanel }
    $canvas = New-Canvas 1600 1000
    Draw-Cover $canvas[1] $page 0
    $canvas[1].Dispose()
    $canvas[0].Save((Join-Path $folder "$($view.Name).png"), [System.Drawing.Imaging.ImageFormat]::Png)
    $canvas[0].Dispose()
    Write-Output "screenshots/$($view.Name).png written"
  }
}

function Save-Images($cover) {
  $canvas = New-Canvas 1600 1000
  Draw-Cover $canvas[1] $cover 0
  $canvas[1].Dispose()
  $canvas[0].Save((Join-Path $assets 'cover.png'), [System.Drawing.Imaging.ImageFormat]::Png)
  $canvas[0].Dispose()

  # GitHub's preview is 2:1: the cover widened to 2000x1000, then scaled to 1280x640.
  $wide = New-Canvas 2000 1000
  Draw-Cover $wide[1] $cover 200
  $wide[1].Dispose()
  $social = New-Canvas 1280 640
  $social[1].DrawImage($wide[0], 0, 0, 1280, 640)
  $social[1].Dispose(); $wide[0].Dispose()
  $social[0].Save((Join-Path $assets 'social-preview.png'), [System.Drawing.Imaging.ImageFormat]::Png)
  $social[0].Dispose()

  # The icon, the cover's 120 px square drawn at 240 px on a transparent 256x256.
  $icon = New-Canvas 256 256
  $icon[1].Clear([System.Drawing.Color]::Transparent)
  $icon[1].Transform = New-Object System.Drawing.Drawing2D.Matrix(2, 0, 0, 2, -232, -492)
  Draw-Icon $icon[1] $cover $cover.Glyph
  $icon[1].Dispose()
  $icon[0].Save((Join-Path $assets 'icon.png'), [System.Drawing.Imaging.ImageFormat]::Png)
  $icon[0].Dispose()

  Write-Output 'cover.png, icon.png and social-preview.png written'
}

$cover = @{
  Accent = '#D9466B'
  AccentDark = '#7A1F3A'
  Title = 'SFCC Tools'
  Text = @('Salesforce Commerce Cloud in Orca:', 'ISML, cartridge upload, the sandbox', 'and the new errors of its log.')
}

$cover.Glyph = {
  param($g)
  # The symbol: a template tag, </>.
  $pen = New-Object System.Drawing.Pen((Get-Color '#ECEFF4'), 8)
  $pen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
  $pen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
  $pen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
  $left = [System.Drawing.PointF[]]@((New-Object System.Drawing.PointF 162, 286), (New-Object System.Drawing.PointF 142, 310), (New-Object System.Drawing.PointF 162, 334))
  $right = [System.Drawing.PointF[]]@((New-Object System.Drawing.PointF 198, 286), (New-Object System.Drawing.PointF 218, 310), (New-Object System.Drawing.PointF 198, 334))
  $g.DrawLines($pen, $left)
  $g.DrawLines($pen, $right)
  $g.DrawLine($pen, 188, 280, 172, 340)
  $pen.Dispose()
}

$cover.Picture = {
  param($g)
  # The capture of the panel inside the window (assets/screenshots/cover.png).
  Draw-Screenshot $g
}

Save-Images $cover

# The gallery: every tab in both themes, with the capture of assets/screenshots/panel/<Name>.png. The
# sheet under a capture shorter than the window is the panel's own ground in that theme (below).
$tabs = @(
  @{ Tab = 'sandbox'; Captures = @('panel/sandbox-light.png', 'panel/sandbox-dark.png'); Title = 'Sandbox'; Text = @('Whether the sandbox runs, with', 'start and stop, and which workspace', 'uploads to which code version.') },
  @{ Tab = 'errors'; Captures = @('panel/errors-light.png', 'panel/errors-dark.png'); Title = 'Log errors'; Text = @('What the sandbox log has that', 'you have not seen yet, each', 'with when and how many times.') },
  @{ Tab = 'debugger'; Captures = @('panel/debugger-light.png', 'panel/debugger-dark.png'); Title = 'Debugger'; Text = @('The session and the breakpoints', 'you set in the editor, each one', 'to open at its line or remove.') },
  @{ Tab = 'problems'; Captures = @('panel/problems-light.png', 'panel/problems-dark.png'); Title = 'Code problems'; Text = @('Missing templates, keys and', 'attributes, file by file,', 'with their line to open.') },
  @{ Tab = 'setup'; Captures = @('panel/setup-light.png', 'panel/setup-dark.png'); Title = 'Set up in one view'; Text = @('Each environment ready or not,', 'the key suffix of its dw.json,', 'and the workspace it reads.') }
)
foreach ($tab in $tabs) {
  foreach ($file in $tab.Captures) {
    if (-not (Test-Path (Join-Path $assets "screenshots/$file"))) { throw "Missing capture: $file" }
  }
}
foreach ($theme in @(@{ Name = 'light'; Ground = '#FAFAFA' }, @{ Name = 'dark'; Ground = '#292C33' })) {
  # A child scope: the base's $sheet stays as it is, and what Draw-Screenshot reads while this runs
  # is the panel's ground in the theme drawn.
  & {
    $sheet = Get-Color $theme.Ground
    Save-Gallery $cover ($tabs | ForEach-Object { @{ Name = "$($_.Tab)-$($theme.Name)"; Title = $_.Title; Text = $_.Text } })
  }
}

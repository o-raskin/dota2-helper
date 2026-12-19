# Windows PowerShell 5.1, local Windows.Media.Ocr only. One PNG per line on stdin.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$ocr = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
$decoder = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType=WindowsRuntime]
$bitmap = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics, ContentType=WindowsRuntime]
$result = [Windows.Media.Ocr.OcrResult, Windows.Foundation, ContentType=WindowsRuntime]
$task = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.IsGenericMethodDefinition -and $_.GetParameters().Count -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation' + [char]96 + '1'
} | Select-Object -First 1
function Wait-WinRtResult($operation, $type) {
    $pending = $task.MakeGenericMethod($type).Invoke($null, @($operation))
    $pending.GetAwaiter().GetResult()
}
$engines = foreach ($prefix in @('en','ru')) {
    $lang = $ocr::AvailableRecognizerLanguages | Where-Object { $_.LanguageTag.Split('-')[0] -eq $prefix } | Select-Object -First 1
    if ($lang) { $ocr::TryCreateFromLanguage($lang) }
}
if (-not $engines) { exit 2 }
while ($null -ne ($line = [Console]::ReadLine())) {
    $memory = [IO.MemoryStream]::new([Convert]::FromBase64String($line))
    $stream = [IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($memory)
    $image = $null
    try {
        $reader = Wait-WinRtResult ($decoder::CreateAsync($stream)) $decoder
        $image = Wait-WinRtResult ($reader.GetSoftwareBitmapAsync()) $bitmap
        $english = @()
        $lines = foreach ($engine in $engines) {
            $matchesFound = Wait-WinRtResult ($engine.RecognizeAsync($image)) $result
            if ($engine.RecognizerLanguage.LanguageTag -like 'en-*') { $english = $matchesFound.Lines }
            foreach ($row in $matchesFound.Lines) {
                if ($row.Text -notmatch 'banne[dao]|запрещ') { continue }
                $words = @($row.Words)
                if (-not $words.Count) { continue }
                $first = $words[0].BoundingRect
                # Ignore fragments after a player name or chat channel.
                if ($first.X -gt 80) { continue }
                $row.Text
                # Windows may split a Russian label and Latin name into
                # separate columns. Pair words only along the same baseline.
                if ($row.Text -notmatch '^Запрещ[её]н\s+герой\b' -or $words.Count -lt 2) { continue }
                $label = $words[1].BoundingRect
                $end = $label.X + $label.Width
                $parts = foreach ($fragment in $english) {
                    foreach ($word in $fragment.Words) {
                        $box = $word.BoundingRect
                        if ($box.X -ge ($end - 3) -and [Math]::Abs($box.Y - $first.Y) -lt 12) { $word }
                    }
                }
                if ($parts -and $parts[0].BoundingRect.X -lt ($end + 44)) {
                    $name = (($parts | Sort-Object { $_.BoundingRect.X } | ForEach-Object { $_.Text }) -join ' ') -replace '^[•.:-]\s*',''
                    "Запрещён герой: $name"
                }
            }
        }
        [Console]::WriteLine((ConvertTo-Json -InputObject @($lines) -Compress))
    } finally {
        if ($image) { $image.Dispose() }
        $stream.Dispose()
        $memory.Dispose()
    }
}

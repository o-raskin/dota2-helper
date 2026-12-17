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
        $lines = foreach ($engine in $engines) {
            $matchesFound = Wait-WinRtResult ($engine.RecognizeAsync($image)) $result
            foreach ($row in $matchesFound.Lines) {
                if ($row.Text -match 'banned|запрещ') { $row.Text }
            }
        }
        [Console]::WriteLine((ConvertTo-Json -InputObject @($lines) -Compress))
    } finally {
        if ($image) { $image.Dispose() }
        $stream.Dispose()
        $memory.Dispose()
    }
}

# Speaks every paragraph of lecture.json into its own WAV file with Windows' built-in voice.
param([string]$Dir)
Add-Type -AssemblyName System.Speech
$parts = Get-Content (Join-Path $Dir "lecture.json") -Raw | ConvertFrom-Json
$voice = New-Object System.Speech.Synthesis.SpeechSynthesizer
$voice.Rate = 0
$i = 0
foreach ($p in $parts) {
  $voice.SetOutputToWaveFile((Join-Path $Dir ("part{0:d2}.wav" -f $i)))
  $voice.Speak($p.text)
  $i++
}
$voice.Dispose()
"spoke $i parts"

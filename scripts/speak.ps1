param([string]$TextFile,[string]$WavFile)
$ErrorActionPreference='Stop'
$voice=New-Object -ComObject SAPI.SpVoice
$chinese=@($voice.GetVoices() | Where-Object { $_.GetAttribute('Language') -match '(^|;)804($|;)' })
if(!$chinese.Count){ throw 'Simplified Chinese SAPI voice required' }
$voice.Voice=$chinese[0]
$stream=New-Object -ComObject SAPI.SpFileStream
$stream.Open($WavFile,3,$false)
try {
 $voice.AudioOutputStream=$stream
 $null=$voice.Speak([IO.File]::ReadAllText($TextFile),16)
} finally { $stream.Close() }

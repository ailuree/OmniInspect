$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot -Parent
$dir=Join-Path $root '.runtime/studio-test'
New-Item -ItemType Directory -Force $dir | Out-Null
$cases=(Get-Content -LiteralPath (Join-Path $root 'fixtures/pcb1/catalog.json') -Raw -Encoding utf8 | ConvertFrom-Json).cases
$normal=($cases | Where-Object label -eq 'normal' | Select-Object -First 1).id
$anomaly=($cases | Where-Object label -eq 'anomaly' | Select-Object -First 1).id
ffmpeg -y -hide_banner -loglevel error -loop 1 -t 2 -i "$root/fixtures/pcb1/$normal/photo.jpg" -loop 1 -t 2 -i "$root/fixtures/pcb1/$anomaly/photo.jpg" -filter_complex '[0:v]scale=840:640,setsar=1[a];[1:v]scale=840:640,setsar=1[b];[a][b]concat=n=2:v=1:a=0[v]' -map '[v]' -r 8 -c:v libx264 -pix_fmt yuv420p "$dir/sequence.mp4"
if($LASTEXITCODE){throw 'Failed to build test sequence'}
# Unicode code points keep the fixture sentence readable by Windows PowerShell 5.
$note = -join (0x91cd,0x70b9,0x68c0,0x67e5,0x53f3,0x4e0a,0x89d2 | ForEach-Object {[char]$_})
[IO.File]::WriteAllText("$dir/note.txt",$note)
& (Join-Path $PSScriptRoot 'speak.ps1') "$dir/note.txt" "$dir/note.wav"

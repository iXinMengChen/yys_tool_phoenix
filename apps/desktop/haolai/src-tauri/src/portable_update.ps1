$ErrorActionPreference = 'Stop'
$exe = $env:PHOENIX_UPDATE_EXE
$parentId = [int]$env:PHOENIX_UPDATE_PID
$env:PHOENIX_UPDATE_EXE = $null
$env:PHOENIX_UPDATE_PID = $null
$root = [IO.Path]::GetDirectoryName($exe)
$stage = Join-Path $root '.phoenix-update'
$changes = [Collections.Generic.List[hashtable]]::new()
$createdDirs = [Collections.Generic.List[string]]::new()
$canClean = $false
$parentExited = $false
$restored = $true
$errorText = $null

function Test-Plain([string]$path, [bool]$directory, [bool]$optional = $false) {
    try { $attrs = [IO.File]::GetAttributes($path) } catch [IO.FileNotFoundException], [IO.DirectoryNotFoundException] {
        if ($optional) { return $false }
        throw
    }
    if (($attrs -band [IO.FileAttributes]::ReparsePoint) -or [bool]($attrs -band [IO.FileAttributes]::Directory) -ne $directory) {
        throw "Unexpected file type: $path"
    }
    return $true
}

function Add-Change([string]$source, [string]$destination) {
    $null = Test-Plain $source $false
    $exists = Test-Plain $destination $false $true
    $changes.Add(@{
        Source = $source; Destination = $destination; Exists = $exists;
        Backup = (Join-Path $stage ('backup-' + $changes.Count)); Replaced = $false; Saved = $false
    })
}

function Start-App {
    $info = [Diagnostics.ProcessStartInfo]::new($exe)
    $info.WorkingDirectory = $root
    $info.UseShellExecute = $false
    $process = [Diagnostics.Process]::Start($info)
    $process.Dispose()
}

try {
    for ($ancestor = [IO.DirectoryInfo]::new($root); $ancestor; $ancestor = $ancestor.Parent) {
        $null = Test-Plain $ancestor.FullName $true
    }
    $null = Test-Plain $stage $true
    $null = Test-Plain $exe $false
    $null = Test-Plain (Join-Path $root '.phoenix-portable') $false
    $null = Test-Plain (Join-Path $stage 'assets') $true
    $parentProcess = $null
    try { $parentProcess = [Diagnostics.Process]::GetProcessById($parentId) } catch [ArgumentException] {}
    if ($parentProcess) {
        try {
            $null = $parentProcess.Handle
            [IO.File]::WriteAllText((Join-Path $stage 'ready'), '')
            if (-not $parentProcess.WaitForExit(60000)) { throw 'The original app did not exit.' }
        } finally { $parentProcess.Dispose() }
    }
    $parentExited = $true

    for ($ancestor = [IO.DirectoryInfo]::new($root); $ancestor; $ancestor = $ancestor.Parent) {
        $null = Test-Plain $ancestor.FullName $true
    }
    $null = Test-Plain $stage $true
    $canClean = $true
    $null = Test-Plain $exe $false
    $null = Test-Plain (Join-Path $root '.phoenix-portable') $false
    $stagedAssets = Join-Path $stage 'assets'
    $null = Test-Plain $stagedAssets $true
    $assets = @(Get-ChildItem -LiteralPath $stagedAssets -Force)
    if ($assets.Count -gt 0) {
        $staticDir = Join-Path $root 'static-data'
        $assetDir = Join-Path $staticDir 'assets'
        foreach ($dir in @($staticDir, $assetDir)) {
            if (-not (Test-Plain $dir $true $true)) {
                $null = [IO.Directory]::CreateDirectory($dir)
                $createdDirs.Add($dir)
            }
        }
        foreach ($asset in $assets) {
            if ($asset.Name -cnotmatch '^(?!(?:con|prn|aux|nul|com[0-9]|lpt[0-9])\.)[a-z0-9_-]{1,80}\.png$') {
                throw 'Unexpected staged asset.'
            }
            Add-Change $asset.FullName (Join-Path $assetDir $asset.Name)
        }
    }
    Add-Change (Join-Path $stage 'candidate.exe') $exe

    foreach ($change in $changes) {
        if ($change.Exists) {
            [IO.File]::Move($change.Destination, $change.Backup)
            $change.Saved = $true
        }
        [IO.File]::Move($change.Source, $change.Destination)
        $change.Replaced = $true
    }
    Start-App
} catch {
    $errorText = $_.Exception.Message
    for ($i = $changes.Count - 1; $i -ge 0; $i--) {
        $change = $changes[$i]
        try {
            if ($change.Replaced) { [IO.File]::Delete($change.Destination) }
            if ($change.Saved) { [IO.File]::Move($change.Backup, $change.Destination) }
        } catch { $restored = $false }
    }
    for ($i = $createdDirs.Count - 1; $i -ge 0; $i--) {
        try { [IO.Directory]::Delete($createdDirs[$i]) } catch { }
    }
    if ($parentExited -and $canClean -and $restored) {
        try { if (Test-Plain $exe $false) { Start-App } } catch { $errorText += "`nRestart failed: $($_.Exception.Message)" }
    }
} finally {
    if ($canClean -and $restored) {
        try { Remove-Item -LiteralPath $stage -Recurse -Force } catch { }
    }
}

if ($errorText) {
    if (-not $restored) { $errorText += "`nRecovery files kept in $stage" }
    Add-Type -AssemblyName System.Windows.Forms
    $null = [Windows.Forms.MessageBox]::Show($errorText, 'Phoenix update')
}

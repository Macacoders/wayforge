#Requires -Modules Pester

# ponytail: two Describes use BeforeEach/AfterEach while the rest use inline
# try/finally; normalizing this file is deferred.

BeforeAll {
    $script:repoRoot = Resolve-Path "$PSScriptRoot/../.." | Select-Object -ExpandProperty Path
    $script:installScript = Join-Path $script:repoRoot 'install/install.ps1'
    $script:scriptContent = Get-Content -Path $script:installScript -Raw
    # ponytail: three Invoke-WebRequest stubs live in this file; consolidate when
    # the older Describes are next touched.
    # Stub Invoke-WebRequest: copies fixtures by URI leaf, never hits the
    # network. The checksum URL can fail with an HTTP status
    # (FAKE_CHECKSUM_STATUS) or as a transport timeout
    # (FAKE_CHECKSUM_TIMEOUT). Defined at file scope so multiple Describes
    # (checksum verification, PATH opt-out) reuse it.
    $script:downloadStub = @'
function Invoke-WebRequest {
    [CmdletBinding()]
    param([string]$Uri, [string]$OutFile, [switch]$UseBasicParsing)
    $leaf = [System.IO.Path]::GetFileName($Uri)
    if ($leaf -eq 'wayforge-checksums.txt' -and $env:FAKE_CHECKSUM_STATUS) {
        $status = [int]$env:FAKE_CHECKSUM_STATUS
        $ex = [System.Exception]::new("The remote server returned an error: (${status}).")
        $ex | Add-Member -NotePropertyName Response -NotePropertyValue ([pscustomobject]@{ StatusCode = $status }) -Force
        throw $ex
    }
    if ($leaf -eq 'wayforge-checksums.txt' -and $env:FAKE_CHECKSUM_TIMEOUT -eq '1') {
        throw [System.TimeoutException]::new('The operation has timed out.')
    }
    if ($leaf -eq 'wayforge-checksums.txt.sigstore.json' -and $env:FAKE_BUNDLE_STATUS) {
        $status = [int]$env:FAKE_BUNDLE_STATUS
        $ex = [System.Exception]::new("The remote server returned an error: (${status}).")
        $ex | Add-Member -NotePropertyName Response -NotePropertyValue ([pscustomobject]@{ StatusCode = $status }) -Force
        throw $ex
    }
    if ($leaf -eq 'wayforge-checksums.txt.sigstore.json' -and $env:FAKE_BUNDLE_TIMEOUT -eq '1') {
        throw [System.TimeoutException]::new('The operation has timed out.')
    }
    $src = Join-Path $env:FIXTURE_DIR $leaf
    if (-not (Test-Path $src)) { throw "404: ${Uri}" }
    Copy-Item -Path $src -Destination $OutFile -Force
}
'@
    # Stub cosign: records its arguments (one per line) to COSIGN_ARGS_LOG and
    # exits with FAKE_COSIGN_EXIT (default 0). Defined at file scope so the
    # child harness can omit it (-NoCosignStub) to simulate a host without
    # cosign; this host has no real cosign on PATH either way.
    $script:cosignStub = @'
function cosign {
    if ($env:COSIGN_ARGS_LOG) {
        ($args -join "`n") | Add-Content -Path $env:COSIGN_ARGS_LOG
    }
    $global:LASTEXITCODE = 0
    if ($env:FAKE_COSIGN_EXIT) {
        $global:LASTEXITCODE = [int]$env:FAKE_COSIGN_EXIT
    }
}
'@
    # Helper for child pwsh runs; a $script: scriptblock because Pester 6
    # does not expose file-scope functions to It blocks. -WithNodeCheck omits
    # -SkipNodeCheck so the Node provisioning path runs; -SanitizePath empties
    # PATH so no real node/cosign on the host can satisfy the lookups;
    # -NoDownloadStub omits the Invoke-WebRequest stub for real-loopback tests.
    $script:installChild = {
        param(
            [string]$ExtraEnv = '',
            [string]$ExtraArgs = '',
            [switch]$NoCosignStub,
            [switch]$NoDownloadStub,
            [switch]$WithNodeCheck,
            [switch]$SanitizePath
        )
        $stub = ''
        $pathSanitize = ''
        if ($NoCosignStub -or $SanitizePath) {
            # Sanitize PATH inside the child so a real cosign or node on the
            # host cannot satisfy the lookup.
            $emptyPath = Join-Path $script:tmp 'no-cosign-path'
            New-Item -ItemType Directory -Path $emptyPath -Force | Out-Null
            $pathSanitize = "`$env:PATH = '$emptyPath'"
        }
        if (-not $NoCosignStub) {
            $stub = $script:cosignStub
        }
        $download = ''
        if (-not $NoDownloadStub) {
            $download = $script:downloadStub
        }
        $nodeFlag = ' -SkipNodeCheck'
        if ($WithNodeCheck) {
            $nodeFlag = ''
        }
        $child = @"
`$env:FIXTURE_DIR = '$script:fixtureDir'
$pathSanitize
$ExtraEnv
$download
$stub
try { & '$script:installScript'$nodeFlag -Version 9.9.9 -Prefix '$script:tmp/prefix' $ExtraArgs *>&1 } catch { `$_; exit 1 }
exit 0
"@
        return (& pwsh -NoProfile -Command $child | Out-String)
    }
    # Builds a zip fixture in-test with System.IO.Compression.ZipArchive so
    # malicious entry names (../, absolute, drive-rooted) need no checked-in
    # binary. Entries are plain-text content; only names matter.
    $script:newZipFixture = {
        param([string]$Path, [string[]]$Entries)
        Add-Type -AssemblyName System.IO.Compression
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        $stream = [System.IO.File]::Create($Path)
        $zip = [System.IO.Compression.ZipArchive]::new($stream, [System.IO.Compression.ZipArchiveMode]::Create)
        try {
            foreach ($entry in $Entries) {
                $zipEntry = $zip.CreateEntry($entry)
                $bytes = [System.Text.Encoding]::UTF8.GetBytes("fixture content: ${entry}")
                $entryStream = $zipEntry.Open()
                try {
                    $entryStream.Write($bytes, 0, $bytes.Length)
                }
                finally {
                    $entryStream.Dispose()
                }
            }
        }
        finally {
            $zip.Dispose()
            $stream.Dispose()
        }
    }
    # Minimal loopback HTTP server over TcpListener (no HttpListener URLACL
    # requirements): serves fixture files by basename with 200 and everything
    # else with a real 404, so the production Get-HttpStatusCode path runs
    # against a genuine HTTP response. Runs in a separate runspace; poll
    # $State.Stop to shut down cleanly.
    $script:httpServerScript = {
        param([hashtable]$State, [string]$FixtureDir)

        $listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0)
        $listener.Start()
        $State.Listener = $listener
        $State.Port = ($listener.LocalEndpoint -as [System.Net.IPEndPoint]).Port
        $State.Ready = $true
        try {
            while (-not $State.Stop) {
                if (-not $listener.Pending()) {
                    Start-Sleep -Milliseconds 25
                    continue
                }
                $client = $listener.AcceptTcpClient()
                try {
                    $stream = $client.GetStream()
                    $reader = [System.IO.StreamReader]::new($stream)
                    $requestLine = $reader.ReadLine()
                    while ($true) {
                        $line = $reader.ReadLine()
                        if (-not $line) { break }
                    }
                    $name = [System.IO.Path]::GetFileName((($requestLine -split ' ')[1].TrimStart('/')))
                    $filePath = Join-Path $FixtureDir $name
                    if ($name -and (Test-Path -LiteralPath $filePath -PathType Leaf)) {
                        $bytes = [System.IO.File]::ReadAllBytes($filePath)
                        $header = "HTTP/1.1 200 OK`r`nContent-Length: $($bytes.Length)`r`nConnection: close`r`n`r`n"
                    }
                    else {
                        $bytes = [System.Text.Encoding]::ASCII.GetBytes('not found')
                        $header = "HTTP/1.1 404 Not Found`r`nContent-Length: $($bytes.Length)`r`nConnection: close`r`n`r`n"
                    }
                    $writer = [System.IO.BinaryWriter]::new($stream)
                    $writer.Write([System.Text.Encoding]::ASCII.GetBytes($header))
                    $writer.Write($bytes)
                    $writer.Flush()
                }
                finally {
                    $client.Dispose()
                }
            }
        }
        finally {
            $listener.Stop()
        }
    }
    $script:startLoopbackServer = {
        $script:httpState = @{ Stop = $false; Ready = $false }
        $script:serverPs = [powershell]::Create()
        $script:serverPs.Runspace = [runspacefactory]::CreateRunspace()
        $script:serverPs.Runspace.Open()
        [void]$script:serverPs.AddScript($script:httpServerScript).AddArgument($script:httpState).AddArgument($script:fixtureDir)
        $script:serverHandle = $script:serverPs.BeginInvoke()
        $deadline = [DateTime]::UtcNow.AddSeconds(10)
        while (-not $script:httpState.Ready -and [DateTime]::UtcNow -lt $deadline) {
            Start-Sleep -Milliseconds 50
        }
        if (-not $script:httpState.Ready) {
            throw 'loopback test server did not start'
        }
        return $script:httpState.Port
    }
    $script:stopLoopbackServer = {
        if ($script:httpState) {
            $script:httpState.Stop = $true
        }
        if ($script:serverPs) {
            try {
                $script:serverPs.EndInvoke($script:serverHandle)
            }
            catch {
                # Runscape already torn down; nothing to recover.
            }
            $script:serverPs.Runspace.Close()
            $script:serverPs.Dispose()
            $script:serverPs = $null
        }
    }
    $script:setupFixtures = {
        $script:tmp = Join-Path ([System.IO.Path]::GetTempPath()) ([System.Guid]::NewGuid().ToString('N'))
        $script:fixtureDir = Join-Path $script:tmp 'fixtures'
        $script:shareSrc = Join-Path $script:tmp 'share-src'
        New-Item -ItemType Directory -Path $script:fixtureDir | Out-Null
        New-Item -ItemType Directory -Path (Join-Path $script:shareSrc 'base') | Out-Null
        # Compress-Archive drops empty directories; seed base/ so the fixture
        # zip actually contains it.
        Set-Content -Path (Join-Path $script:shareSrc 'base/README.md') -Value 'fixture'
        Set-Content -Path (Join-Path $script:shareSrc 'VERSION') -Value '9.9.9'

        $script:binaryFixture = Join-Path $script:fixtureDir 'wayforge-win32-x64.exe'
        $script:shareFixture = Join-Path $script:fixtureDir 'wayforge-share-9.9.9.zip'
        $script:checksumsFixture = Join-Path $script:fixtureDir 'wayforge-checksums.txt'
        Set-Content -Path $script:binaryFixture -Value 'fake wayforge binary'
        Set-Content -Path (Join-Path $script:fixtureDir 'wayforge-checksums.txt.sigstore.json') -Value '{"stub":"sigstore bundle"}'
        Compress-Archive -Path (Join-Path $script:shareSrc '*') -DestinationPath $script:shareFixture

        $script:binaryHash = (Get-FileHash -Path $script:binaryFixture -Algorithm SHA256).Hash.ToLowerInvariant()
        $script:shareHash = (Get-FileHash -Path $script:shareFixture -Algorithm SHA256).Hash.ToLowerInvariant()
        $script:originalUserPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    }
    $script:teardownFixtures = {
        [Environment]::SetEnvironmentVariable('Path', $script:originalUserPath, 'User')
        Remove-Item -Path $script:tmp -Recurse -Force -ErrorAction SilentlyContinue
    }
}

Describe 'install.ps1 file structure' {
    It 'exists at the expected path' {
        Test-Path $script:installScript | Should -Be $true
    }

    It 'requires PowerShell 5.1' {
        $script:scriptContent | Should -Match '#requires -Version 5.1'
    }

    It 'pins a Node version constant' {
        $script:scriptContent | Should -Match '\$NodeVersion\s*=\s*"[\d.]+"'
    }

    It 'enforces a Node minimum major version' {
        $script:scriptContent | Should -Match '\$NodeMinMajor\s*=\s*18'
    }

    It 'allows overriding the Node download base URL for tests' {
        $script:scriptContent | Should -Match 'WAYFORGE_NODE_BASE_URL'
    }

    It 'verifies the Node SHASUMS256 manifest before extracting' {
        $script:scriptContent | Should -Match 'SHASUMS256\.txt'
        $script:scriptContent | Should -Match 'verified \$\{archive\} checksum'
        $shasums = $script:scriptContent.IndexOf('SHASUMS256.txt')
        $expand = $script:scriptContent.IndexOf('Expand-Archive -Path $tmpZip')
        $shasums | Should -BeGreaterThan 0
        $expand | Should -BeGreaterThan $shasums
    }

    It 'rejects unsafe archive paths before extracting' {
        $script:scriptContent | Should -Match 'function Assert-SafeZip'
        $script:scriptContent | Should -Match 'ZipFile\]::OpenRead'
        $guard = $script:scriptContent.LastIndexOf('Assert-SafeZip -Path $tmpShare')
        $expand = $script:scriptContent.LastIndexOf('Expand-Archive -Path $tmpShare')
        $guard | Should -BeGreaterThan 0
        $expand | Should -BeGreaterThan $guard
    }

    It 'rejects Windows drive-rooted archive entry names' {
        $script:scriptContent | Should -Match '\^\[A-Za-z\]:'
    }
}

Describe 'Node detection and provisioning (-DryRun)' {
    It 'prints the Node provision plan when no node is on PATH' {
        $tmp = Join-Path ([System.IO.Path]::GetTempPath()) ([System.Guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path $tmp | Out-Null
        try {
            $output = & pwsh -NoProfile -Command "
                `$env:PATH = '$tmp'
                & '$script:installScript' -DryRun -Version 9.9.9 -Prefix '$tmp/prefix' 2>&1
                exit 0
            "
            $combined = ($output | Out-String)
            $combined | Should -Match 'Node.js >= 18 not found on PATH'
            $combined | Should -Match '\[dry-run\] would install Node\.js'
            $combined | Should -Match '\[dry-run\] would download: .*node-v[\d.]+-win-'
            $combined | Should -Match '\[dry-run\] would extract to:'
            $combined | Should -Match '\[dry-run\] would add to User PATH:'
        }
        finally {
            Remove-Item -Path $tmp -Recurse -Force -ErrorAction SilentlyContinue
        }
    }

    It 'omits Node lines when -SkipNodeCheck is passed and node is absent' {
        $tmp = Join-Path ([System.IO.Path]::GetTempPath()) ([System.Guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path $tmp | Out-Null
        try {
            $output = & pwsh -NoProfile -Command "
                `$env:PATH = '$tmp'
                & '$script:installScript' -DryRun -SkipNodeCheck -Version 9.9.9 -Prefix '$tmp/prefix' 2>&1
                exit 0
            "
            $combined = ($output | Out-String)
            $combined | Should -Not -Match 'Node\.js'
            $combined | Should -Not -Match 'would install Node'
        }
        finally {
            Remove-Item -Path $tmp -Recurse -Force -ErrorAction SilentlyContinue
        }
    }

    It 'detects Node >= 18 when a stub node reports v18.20.0' {
        $tmp = Join-Path ([System.IO.Path]::GetTempPath()) ([System.Guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path (Join-Path $tmp 'stubbin') | Out-Null
        # Stub node: a shell script for Linux/macOS and a .cmd batch file for
        # Windows, both printing v18.20.0; the child pwsh resolves them via PATH.
        $stub = Join-Path $tmp 'stubbin' 'node'
        Set-Content -Path $stub -Value "#!/bin/sh`necho v18.20.0`n"
        if (Get-Command chmod -ErrorAction SilentlyContinue) {
            & chmod +x $stub
        }
        $stubCmd = Join-Path $tmp 'stubbin' 'node.cmd'
        Set-Content -Path $stubCmd -Value "@echo v18.20.0`r`n"
        try {
            $output = & pwsh -NoProfile -Command "
                `$env:PATH = '$(Join-Path $tmp 'stubbin')' + [System.IO.Path]::PathSeparator + `$env:PATH
                & '$script:installScript' -DryRun -Version 9.9.9 -Prefix '$tmp/prefix' 2>&1
                exit 0
            "
            $combined = ($output | Out-String)
            $combined | Should -Match 'Node\.js v18\.20\.0 detected'
            $combined | Should -Not -Match 'would install Node'
        }
        finally {
            Remove-Item -Path $tmp -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
}

Describe 'Release URL construction (-DryRun)' {
    It 'builds releases/download/<tag> URLs' {
        $tmp = Join-Path ([System.IO.Path]::GetTempPath()) ([System.Guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path $tmp | Out-Null
        try {
            $output = & pwsh -NoProfile -Command "
                `$env:PATH = '$tmp'
                & '$script:installScript' -DryRun -SkipNodeCheck -Version 9.9.9 -Prefix '$tmp/prefix' 2>&1
                exit 0
            "
            $combined = ($output | Out-String)
            $combined | Should -Match 'releases/download/v9\.9\.9/wayforge-'
            $combined | Should -Match '\[dry-run\] cosign not found; signed-era releases require cosign or -AllowUnsigned'
            $combined | Should -Not -Match 'releases/v9\.9\.9/download'
        }
        finally {
            Remove-Item -Path $tmp -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
}

Describe 'Latest release resolution (-DryRun, no -Version)' {
    BeforeEach {
        $script:tmp = Join-Path ([System.IO.Path]::GetTempPath()) ([System.Guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path $script:tmp | Out-Null
    }
    AfterEach {
        Remove-Item -Path $script:tmp -Recurse -Force -ErrorAction SilentlyContinue
    }

    It 'resolves the tag from the <Shape> response' -TestCases @(
        @{
            Shape = 'Windows PowerShell 5.1 (BaseResponse.ResponseUri)'
            Stub  = @'
function Invoke-WebRequest {
    [CmdletBinding()]
    param([string]$Uri, [switch]$UseBasicParsing)
    [pscustomobject]@{
        BaseResponse = [pscustomobject]@{
            ResponseUri = [uri]'https://github.com/Macacoders/wayforge/releases/tag/v9.9.9'
        }
    }
}
'@
        }
        @{
            Shape = 'PowerShell 7 (BaseResponse.RequestMessage.RequestUri)'
            Stub  = @'
function Invoke-WebRequest {
    [CmdletBinding()]
    param([string]$Uri, [switch]$UseBasicParsing)
    [pscustomobject]@{
        BaseResponse = [pscustomobject]@{
            ResponseUri = $null
            RequestMessage = [pscustomobject]@{ RequestUri = [uri]'https://github.com/Macacoders/wayforge/releases/tag/v9.9.9' }
        }
    }
}
'@
        }
    ) {
        param($Stub)
        $child = @"
$Stub
& '$script:installScript' -DryRun -SkipNodeCheck -Prefix '$script:tmp/prefix' 2>&1
exit 0
"@
        $combined = (& pwsh -NoProfile -Command $child | Out-String)
        $combined | Should -Match '\[dry-run\] version: 9\.9\.9'
        $combined | Should -Match 'releases/download/v9\.9\.9/wayforge-win32-x64\.exe'
        $combined | Should -Not -Match 'releases/download/latest'
    }
}

Describe 'Checksum verification (full install)' {
    BeforeEach { & $script:setupFixtures }
    AfterEach { & $script:teardownFixtures }

    It 'installs when digests match' {
        # Binary entries carry a dist/ prefix in release checksums; the
        # installer must normalize by basename.
        Set-Content -Path $script:checksumsFixture -Value "$($script:binaryHash)  dist/wayforge-win32-x64.exe`n$($script:shareHash)  wayforge-share-9.9.9.zip"
        $combined = & $script:installChild
        $LASTEXITCODE | Should -Be 0
        Test-Path (Join-Path $script:tmp 'prefix/bin/wfg.exe') | Should -Be $true
        Test-Path (Join-Path $script:tmp 'prefix/share/wayforge/base') -PathType Container | Should -Be $true
        $combined | Should -Match 'verified wayforge-win32-x64\.exe checksum'
    }

    It 'aborts without installing when the binary digest mismatches' {
        Set-Content -Path $script:checksumsFixture -Value "$(('a' * 64))  wayforge-win32-x64.exe`n$($script:shareHash)  wayforge-share-9.9.9.zip"
        $combined = & $script:installChild
        $LASTEXITCODE | Should -Not -Be 0
        $combined | Should -Match 'checksum mismatch'
        Test-Path (Join-Path $script:tmp 'prefix') | Should -Be $false
        Test-Path (Join-Path $script:tmp 'prefix/bin/wfg.exe') | Should -Be $false
    }

    It 'installs with a warning when the checksum asset is missing' {
        # Signed-era releases fail closed on a missing manifest; the legacy
        # warn-and-continue fallback requires the explicit opt-in.
        $combined = & $script:installChild -ExtraArgs '-AllowUnsigned' -ExtraEnv "`$env:FAKE_CHECKSUM_STATUS = '404'"
        $LASTEXITCODE | Should -Be 0
        $combined | Should -Match 'wayforge-checksums\.txt is unavailable for 9\.9\.9; skipping checksum verification'
        Test-Path (Join-Path $script:tmp 'prefix/bin/wfg.exe') | Should -Be $true
        Test-Path (Join-Path $script:tmp 'prefix/share/wayforge/base') -PathType Container | Should -Be $true
    }

    It 'aborts without installing when the checksum download fails for a non-404 reason' {
        $combined = & $script:installChild -ExtraEnv "`$env:FAKE_CHECKSUM_STATUS = '500'"
        $LASTEXITCODE | Should -Not -Be 0
        $combined | Should -Match 'failed to download wayforge-checksums\.txt'
        Test-Path (Join-Path $script:tmp 'prefix') | Should -Be $false
    }

    It 'aborts without installing when the checksum download has no HTTP response' {
        $combined = & $script:installChild -ExtraEnv "`$env:FAKE_CHECKSUM_TIMEOUT = '1'"
        $LASTEXITCODE | Should -Not -Be 0
        $combined | Should -Match 'failed to download wayforge-checksums\.txt'
        Test-Path (Join-Path $script:tmp 'prefix') | Should -Be $false
    }

    It 'aborts when the checksum file has no entry for the binary' {
        Set-Content -Path $script:checksumsFixture -Value "$($script:shareHash)  wayforge-share-9.9.9.zip"
        $combined = & $script:installChild
        $LASTEXITCODE | Should -Not -Be 0
        $combined | Should -Match 'no entry for wayforge-win32-x64\.exe'
        Test-Path (Join-Path $script:tmp 'prefix') | Should -Be $false
        Test-Path (Join-Path $script:tmp 'prefix/bin/wfg.exe') | Should -Be $false
    }

    It 'uses Get-FileHash with SHA256 and references the checksum asset' {
        $script:scriptContent | Should -Match 'Get-FileHash'
        $script:scriptContent | Should -Match '-Algorithm SHA256'
        $script:scriptContent | Should -Match 'wayforge-checksums\.txt'
    }
}

Describe 'Cosign bundle verification (full install)' {
    BeforeEach {
        & $script:setupFixtures
        # Valid manifest so the checksum download succeeds and the cosign
        # matrix is what each test actually exercises.
        Set-Content -Path $script:checksumsFixture -Value "$($script:binaryHash)  dist/wayforge-win32-x64.exe`n$($script:shareHash)  wayforge-share-9.9.9.zip"
    }
    AfterEach { & $script:teardownFixtures }

    It 'installs when the bundle verifies and records the cosign arguments' {
        $log = Join-Path $script:tmp 'cosign-args.log'
        $combined = & $script:installChild -ExtraEnv "`$env:COSIGN_ARGS_LOG = '$log'"
        $LASTEXITCODE | Should -Be 0
        Test-Path (Join-Path $script:tmp 'prefix/bin/wfg.exe') | Should -Be $true
        $combined | Should -Match 'verified wayforge-checksums\.txt signature'
        $cosignArgs = (Get-Content -Path $log) -join ' '
        $cosignArgs | Should -Match 'verify-blob'
        $cosignArgs | Should -Match '--bundle \S+'
        $cosignArgs | Should -Match '--certificate-identity https://github\.com/Macacoders/wayforge/\.github/workflows/release\.yml@refs/heads/main'
        $cosignArgs | Should -Match '--certificate-oidc-issuer https://token\.actions\.githubusercontent\.com'
    }

    It 'aborts on an invalid signature even with -AllowUnsigned' {
        $combined = & $script:installChild -ExtraArgs '-AllowUnsigned' -ExtraEnv "`$env:FAKE_COSIGN_EXIT = '1'"
        $LASTEXITCODE | Should -Not -Be 0
        $combined | Should -Match 'cosign signature verification failed'
        Test-Path (Join-Path $script:tmp 'prefix') | Should -Be $false
    }

    It 'aborts when cosign is missing for a signed-era release' {
        $combined = & $script:installChild -NoCosignStub
        $LASTEXITCODE | Should -Not -Be 0
        $combined | Should -Match 'cosign is required to verify 9\.9\.9'
        Test-Path (Join-Path $script:tmp 'prefix') | Should -Be $false
    }

    It 'continues with -AllowUnsigned when cosign is missing' {
        $combined = & $script:installChild -NoCosignStub -ExtraArgs '-AllowUnsigned'
        $LASTEXITCODE | Should -Be 0
        $combined | Should -Match 'cosign not found; skipping checksum signature verification'
        Test-Path (Join-Path $script:tmp 'prefix/bin/wfg.exe') | Should -Be $true
        Test-Path (Join-Path $script:tmp 'prefix/share/wayforge/base') -PathType Container | Should -Be $true
    }

    It 'warns and continues for legacy releases when the bundle is missing' {
        $combined = & $script:installChild -ExtraEnv "`$env:WAYFORGE_COSIGN_REQUIRED_FROM = '99.0.0'; `$env:FAKE_BUNDLE_STATUS = '404'"
        $LASTEXITCODE | Should -Be 0
        $combined | Should -Match 'cosign signature bundle is unavailable for 9\.9\.9; skipping signature verification'
        Test-Path (Join-Path $script:tmp 'prefix/bin/wfg.exe') | Should -Be $true
    }

    It 'aborts when the bundle is missing (404) for a signed-era release' {
        $combined = & $script:installChild -ExtraEnv "`$env:FAKE_BUNDLE_STATUS = '404'"
        $LASTEXITCODE | Should -Not -Be 0
        $combined | Should -Match 'refusing an unsigned install'
        Test-Path (Join-Path $script:tmp 'prefix') | Should -Be $false
    }

    It 'aborts on a missing checksum manifest (404) for a signed-era release without -AllowUnsigned' {
        $combined = & $script:installChild -ExtraEnv "`$env:FAKE_CHECKSUM_STATUS = '404'"
        $LASTEXITCODE | Should -Not -Be 0
        $combined | Should -Match 'refusing an unverified install'
        Test-Path (Join-Path $script:tmp 'prefix') | Should -Be $false
    }

    It 'aborts on a non-404 bundle download failure' {
        $combined = & $script:installChild -ExtraEnv "`$env:FAKE_BUNDLE_STATUS = '500'"
        $LASTEXITCODE | Should -Not -Be 0
        $combined | Should -Match 'failed to download cosign signature bundle'
        Test-Path (Join-Path $script:tmp 'prefix') | Should -Be $false
    }
}

Describe 'Uninstall removes provisioned Node' {
    It 'dry-run uninstall mentions the node directory and its PATH entry' {
        $tmp = Join-Path ([System.IO.Path]::GetTempPath()) ([System.Guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path $tmp | Out-Null
        try {
            $output = & pwsh -NoProfile -Command "
                & '$script:installScript' -Uninstall -DryRun -Prefix '$tmp/prefix' 2>&1
                exit 0
            "
            $combined = ($output | Out-String)
            $combined | Should -Match '\[dry-run\] would remove: .*node'
            $combined | Should -Match '\[dry-run\] would remove from User PATH: .*node'
        }
        finally {
            Remove-Item -Path $tmp -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
}

Describe 'PATH opt-out (-NoModifyPath)' {
    BeforeEach { & $script:setupFixtures }
    AfterEach { & $script:teardownFixtures }

    It 'dry-run install prints the User PATH skip line' {
        $output = & pwsh -NoProfile -Command "
            `$env:PATH = '$script:tmp'
            & '$script:installScript' -DryRun -SkipNodeCheck -NoModifyPath -Version 9.9.9 -Prefix '$script:tmp/prefix' 2>&1
            exit 0
        "
        $combined = ($output | Out-String)
        $combined | Should -Match '\[dry-run\] would skip User PATH update \(-NoModifyPath\)'
        $combined | Should -Not -Match 'would add to User PATH'
    }

    It 'full install leaves the User PATH unchanged' {
        Set-Content -Path $script:checksumsFixture -Value "$($script:binaryHash)  dist/wayforge-win32-x64.exe`n$($script:shareHash)  wayforge-share-9.9.9.zip"
        $before = [Environment]::GetEnvironmentVariable('Path', 'User')
        $combined = & $script:installChild -ExtraArgs '-NoModifyPath'
        $LASTEXITCODE | Should -Be 0
        Test-Path (Join-Path $script:tmp 'prefix/bin/wfg.exe') | Should -Be $true
        Test-Path (Join-Path $script:tmp 'prefix/share/wayforge/base') -PathType Container | Should -Be $true
        $combined | Should -Match 'User PATH update skipped \(-NoModifyPath\)'
        [Environment]::GetEnvironmentVariable('Path', 'User') | Should -Be $before
    }

    It 'dry-run uninstall prints the User PATH skip line' {
        $output = & pwsh -NoProfile -Command "
            & '$script:installScript' -Uninstall -DryRun -NoModifyPath -Prefix '$script:tmp/prefix' 2>&1
            exit 0
        "
        $combined = ($output | Out-String)
        $combined | Should -Match '\[dry-run\] would skip User PATH update \(-NoModifyPath\)'
        $combined | Should -Not -Match 'would remove from User PATH'
    }
}

Describe 'Unsafe zip entry rejection (full install)' {
    BeforeEach { & $script:setupFixtures }
    AfterEach { & $script:teardownFixtures }

    It 'aborts on an unsafe zip entry <Entry> before any prefix mutation' -TestCases @(
        @{ Entry = '../evil.txt' }
        @{ Entry = '/absolute.txt' }
        @{ Entry = 'C:\evil.txt' }
    ) {
        param($Entry)
        & $script:newZipFixture -Path $script:shareFixture -Entries @('base/README.md', $Entry)
        $shareHash = (Get-FileHash -Path $script:shareFixture -Algorithm SHA256).Hash.ToLowerInvariant()
        Set-Content -Path $script:checksumsFixture -Value "$($script:binaryHash)  dist/wayforge-win32-x64.exe`n${shareHash}  wayforge-share-9.9.9.zip"
        $combined = & $script:installChild
        $LASTEXITCODE | Should -Not -Be 0
        $combined | Should -Match ([regex]::Escape("archive contains unsafe path '${Entry}'"))
        Test-Path (Join-Path $script:tmp 'prefix') | Should -Be $false
    }

    It 'installs a safe zip built with ZipArchive' {
        & $script:newZipFixture -Path $script:shareFixture -Entries @('base/README.md', 'VERSION')
        $shareHash = (Get-FileHash -Path $script:shareFixture -Algorithm SHA256).Hash.ToLowerInvariant()
        Set-Content -Path $script:checksumsFixture -Value "$($script:binaryHash)  dist/wayforge-win32-x64.exe`n${shareHash}  wayforge-share-9.9.9.zip"
        $combined = & $script:installChild
        $LASTEXITCODE | Should -Be 0
        Test-Path (Join-Path $script:tmp 'prefix/bin/wfg.exe') | Should -Be $true
        Test-Path (Join-Path $script:tmp 'prefix/share/wayforge/base') -PathType Container | Should -Be $true
    }
}

Describe 'Node provisioning verifies SHASUMS256.txt (full install)' {
    BeforeEach {
        & $script:setupFixtures
        $script:nodeArchive = 'node-v24.13.0-win-x64.zip'
        $script:nodeFixture = Join-Path $script:fixtureDir $script:nodeArchive
        $script:shasumsFixture = Join-Path $script:fixtureDir 'SHASUMS256.txt'
        # The fixture node.exe is plain text: the matching case is asserted
        # through checksum verification and extraction only; executing a real
        # Node PE stays with the existing manual verification.
        & $script:newZipFixture -Path $script:nodeFixture -Entries @('node-v24.13.0-win-x64/node.exe', 'node-v24.13.0-win-x64/README.md')
        $script:nodeHash = (Get-FileHash -Path $script:nodeFixture -Algorithm SHA256).Hash.ToLowerInvariant()
        # Valid release manifest so the checksum step passes and each test
        # exercises the Node provisioning path itself.
        Set-Content -Path $script:checksumsFixture -Value "$($script:binaryHash)  dist/wayforge-win32-x64.exe`n$($script:shareHash)  wayforge-share-9.9.9.zip"
    }
    AfterEach { & $script:teardownFixtures }

    It 'provisions from a matching SHASUMS256.txt through verification and extraction' {
        Set-Content -Path $script:shasumsFixture -Value "$($script:nodeHash)  $($script:nodeArchive)"
        $combined = & $script:installChild -WithNodeCheck -SanitizePath -ExtraArgs '-NoModifyPath'
        # The child exits nonzero after extraction because the fixture node.exe
        # is not a real PE; the provisioning itself succeeded past verification.
        $combined | Should -Match 'verified node-v24\.13\.0-win-x64\.zip checksum'
        Test-Path (Join-Path $script:tmp 'prefix/node/node.exe') | Should -Be $true
    }

    It 'aborts on a mismatched Node archive digest with no prefix mutation' {
        Set-Content -Path $script:shasumsFixture -Value "$(('b' * 64))  $($script:nodeArchive)"
        $combined = & $script:installChild -WithNodeCheck -SanitizePath
        $LASTEXITCODE | Should -Not -Be 0
        $combined | Should -Match 'failed to provision Node\.js v24\.13\.0'
        Test-Path (Join-Path $script:tmp 'prefix') | Should -Be $false
    }

    It 'aborts when SHASUMS256.txt has no entry for the Node archive' {
        Set-Content -Path $script:shasumsFixture -Value "$($script:binaryHash)  wayforge-win32-x64.exe"
        $combined = & $script:installChild -WithNodeCheck -SanitizePath
        $LASTEXITCODE | Should -Not -Be 0
        $combined | Should -Match 'failed to provision Node\.js v24\.13\.0'
        Test-Path (Join-Path $script:tmp 'prefix') | Should -Be $false
    }

    It 'aborts on a malicious Node zip via Assert-SafeZip with no prefix mutation' {
        & $script:newZipFixture -Path $script:nodeFixture -Entries @('node-v24.13.0-win-x64/node.exe', '../evil.txt')
        $nodeHash = (Get-FileHash -Path $script:nodeFixture -Algorithm SHA256).Hash.ToLowerInvariant()
        Set-Content -Path $script:shasumsFixture -Value "${nodeHash}  $($script:nodeArchive)"
        $combined = & $script:installChild -WithNodeCheck -SanitizePath
        $LASTEXITCODE | Should -Not -Be 0
        $combined | Should -Match 'failed to provision Node\.js v24\.13\.0'
        Test-Path (Join-Path $script:tmp 'prefix') | Should -Be $false
    }
}

Describe 'Real loopback HTTP 404 mapping (full install)' {
    BeforeEach {
        & $script:setupFixtures
        # No wayforge-checksums.txt fixture: the loopback server answers a
        # real 404 for it while binary/share fixtures serve 200.
        $script:port = & $script:startLoopbackServer
    }
    AfterEach {
        & $script:stopLoopbackServer
        & $script:teardownFixtures
    }

    It 'maps a real 404 to the signed-era refusal' {
        $combined = & $script:installChild -NoDownloadStub -NoCosignStub -ExtraArgs "-UrlBase http://127.0.0.1:$script:port"
        $LASTEXITCODE | Should -Not -Be 0
        $combined | Should -Match 'wayforge-checksums\.txt is missing for 9\.9\.9; refusing an unverified install'
        Test-Path (Join-Path $script:tmp 'prefix') | Should -Be $false
    }

    It 'maps a real 404 to the legacy warn-and-continue fallback' {
        $combined = & $script:installChild -NoDownloadStub -NoCosignStub -ExtraArgs "-UrlBase http://127.0.0.1:$script:port" -ExtraEnv "`$env:WAYFORGE_COSIGN_REQUIRED_FROM = '99.0.0'"
        $LASTEXITCODE | Should -Be 0
        $combined | Should -Match 'wayforge-checksums\.txt is unavailable for 9\.9\.9; skipping checksum verification'
        Test-Path (Join-Path $script:tmp 'prefix/bin/wfg.exe') | Should -Be $true
    }
}

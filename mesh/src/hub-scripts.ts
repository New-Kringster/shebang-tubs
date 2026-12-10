// mesh hub: the scripts behind the one-line commands. Each downloads the
// shebang-mesh client for this machine from services, checks it against the
// SHA-256 that services put in the script, and runs it.
//
//   /j/<code>       join this machine for good (Linux, macOS; run with sudo):
//                   installs /usr/local/bin/shebang-mesh and a service.
//   /a/<code>       an assist guest (Linux, macOS): runs from a temporary
//                   folder as the person who ran it, no sudo, and deletes
//                   itself when it stops.
//   /a/<code>.ps1   the same on Windows, from PowerShell.

/** The client builds services can hand out: file name -> SHA-256. */
export type ClientSums = Record<string, string>;

export const clientFile = (os: string, arch: string): string => `shebang-mesh-${os}-${arch}${os === 'windows' ? '.exe' : ''}`;

const sq = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

function sumCases(sums: ClientSums, oses: string[]): string {
  const lines: string[] = [];
  for (const os of oses) for (const arch of ['amd64', 'arm64']) {
    const s = sums[clientFile(os, arch)];
    if (s) lines.push(`  ${os}-${arch}) sum=${s} ;;`);
  }
  return lines.join('\n');
}

/** A script that only explains why nothing will happen. */
export function failScript(message: string): string {
  return `#!/bin/sh\necho ${sq(message)} >&2\nexit 1\n`;
}

export function failPs1(message: string): string {
  return `Write-Host ${sq(message)} -ForegroundColor Red\n`;
}

const detect = `case "$(uname -s)" in
  Linux) os=linux ;;
  Darwin) os=darwin ;;
  *) echo "shebang mesh runs on Linux, macOS and Windows; this system isn't one of them." >&2; exit 1 ;;
esac
case "$(uname -m)" in
  x86_64|amd64) arch=amd64 ;;
  arm64|aarch64) arch=arm64 ;;
  *) echo "This computer's processor ($(uname -m)) isn't supported." >&2; exit 1 ;;
esac`;

const verify = `if command -v sha256sum >/dev/null 2>&1; then got=$(sha256sum "$bin" | cut -d' ' -f1); else got=$(shasum -a 256 "$bin" | cut -d' ' -f1); fi
if [ "$got" != "$sum" ]; then echo "The download was damaged, so nothing was run." >&2; exit 1; fi`;

export function joinScript(server: string, code: string, sums: ClientSums): string {
  return `#!/bin/sh
# shebang mesh: puts this machine on its owner's mesh hub network for good.
# Installs /usr/local/bin/shebang-mesh and a service that keeps the tunnel up.
# Undo with: sudo shebang-mesh leave
set -eu
server=${sq(server)}
code=${sq(code)}
${detect}
case "$os-$arch" in
${sumCases(sums, ['linux', 'darwin'])}
  *) echo "shebang mesh isn't available for $os-$arch yet." >&2; exit 1 ;;
esac
if [ "$(id -u)" != 0 ]; then
  echo "Joining needs root to make the network interface. Run it with sudo:" >&2
  echo "  curl -fsSL $server/j/$code | sudo sh" >&2
  exit 1
fi
dir=$(mktemp -d "\${TMPDIR:-/tmp}/shebang-mesh.XXXXXX")
trap 'rm -rf "$dir"' EXIT
bin="$dir/shebang-mesh"
echo "Downloading shebang mesh..."
curl -fsSL "$server/hub/dl/shebang-mesh-$os-$arch" -o "$bin"
${verify}
mkdir -p /usr/local/bin
install -m 755 "$bin" /usr/local/bin/shebang-mesh
/usr/local/bin/shebang-mesh join "$code" --server "$server" </dev/null
`;
}

export function assistScript(server: string, code: string, sums: ClientSums): string {
  return `#!/bin/sh
# shebang assist: connects this computer for one help session.
# Nothing is installed and nothing needs admin rights: the program runs from a
# temporary folder as you, and that folder is deleted when it stops (Ctrl+C,
# closing the window, the session ending or someone pressing E-Stop).
set -eu
server=${sq(server)}
code=${sq(code)}
${detect}
case "$os-$arch" in
${sumCases(sums, ['linux', 'darwin'])}
  *) echo "shebang assist isn't available for $os-$arch yet." >&2; exit 1 ;;
esac
dir=$(mktemp -d "\${TMPDIR:-/tmp}/shebang-assist.XXXXXX")
trap 'rm -rf "$dir"' EXIT
trap 'exit 130' INT TERM HUP
bin="$dir/shebang-mesh"
echo "Downloading shebang assist..."
curl -fsSL "$server/hub/dl/shebang-mesh-$os-$arch" -o "$bin"
${verify}
chmod 700 "$bin"
"$bin" assist "$code" --server "$server" --remove-dir "$dir" </dev/null
`;
}

export function assistPs1(server: string, code: string, sums: ClientSums): string {
  const amd64 = sums[clientFile('windows', 'amd64')] ?? '';
  const arm64 = sums[clientFile('windows', 'arm64')] ?? '';
  return `# shebang assist: connects this computer for one help session.
# Nothing is installed and nothing needs admin rights: the program runs from a
# temporary folder as you, and that folder is deleted when it stops (Ctrl+C,
# closing the window, the session ending or someone pressing E-Stop).
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor 3072
$server = ${sq(server)}
$code = ${sq(code)}
$sums = @{ amd64 = '${amd64}'; arm64 = '${arm64}' }
$arch = switch ($env:PROCESSOR_ARCHITECTURE) { 'AMD64' { 'amd64' } 'ARM64' { 'arm64' } default { '' } }
if (-not $arch -or -not $sums[$arch]) {
  Write-Host "shebang assist isn't available for this processor ($env:PROCESSOR_ARCHITECTURE) yet." -ForegroundColor Red
  return
}
$dir = Join-Path ([IO.Path]::GetTempPath()) ('shebang-assist-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $dir | Out-Null
try {
  $exe = Join-Path $dir 'shebang-assist.exe'
  Write-Host 'Downloading shebang assist...'
  Invoke-WebRequest -UseBasicParsing -Uri "$server/hub/dl/shebang-mesh-windows-$arch.exe" -OutFile $exe
  if ((Get-FileHash -Algorithm SHA256 -LiteralPath $exe).Hash.ToLower() -ne $sums[$arch]) { throw 'The download was damaged, so nothing was run.' }
  & $exe assist $code --server $server --remove-dir $dir
} finally {
  Start-Sleep -Milliseconds 500
  Remove-Item -Recurse -Force -LiteralPath $dir -ErrorAction SilentlyContinue
}
`;
}

import { execFileSync } from "node:child_process";
import { isAbsolute, join } from "node:path";
import { windowsDirectoryCheckTimeoutMs } from "../src/shared/proactive/protocol.js";

// Windows PowerShell 5.1 exposes the .NET Framework Create(DirectorySecurity)
// overload. Apply the DACL during creation, before any SQLite files can exist.
const ensurePrivateDirectory = `
$ErrorActionPreference = 'Stop'
$path = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd()))
$dir = [IO.DirectoryInfo]::new($path)
$user = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$trusted = @($user, 'S-1-5-18', 'S-1-5-32-544')
if (-not $dir.Exists) {
    $policy = [Security.AccessControl.DirectorySecurity]::new()
    $policy.SetSecurityDescriptorSddlForm("D:P(A;OICI;FA;;;$user)(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)")
    $dir.Create($policy)
}
$dir.Refresh()
if (-not $dir.Exists -or ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'Unsafe state directory'
}
$acl = $dir.GetAccessControl()
$security = [Security.AccessControl.RawSecurityDescriptor]::new($acl.GetSecurityDescriptorBinaryForm(), 0)
if ($null -eq $security.DiscretionaryAcl -or $trusted -notcontains $security.Owner.Value) {
    throw 'Unrestricted DACL or untrusted owner'
}
foreach ($ace in $security.DiscretionaryAcl) {
    if ($ace.AceType -eq 'AccessDenied') { continue }
    if ($ace.AceType -ne 'AccessAllowed') { throw 'Unsupported directory access rule' }
    if ($trusted -contains $ace.SecurityIdentifier.Value) { continue }
    if ($ace.SecurityIdentifier.Value -eq 'S-1-3-0' -and
        ($ace.AceFlags -band [Security.AccessControl.AceFlags]::InheritOnly)) { continue }
    throw 'State directory grants access to another principal'
}
`;

export function ensureWindowsStateDirectory(root: string) {
	const systemRoot = process.env.SystemRoot;
	if (!systemRoot || !isAbsolute(systemRoot))
		throw new Error("Windows system directory unavailable");
	const shell = join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
	try {
		execFileSync(shell, [
			"-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand",
			Buffer.from(ensurePrivateDirectory, "utf16le").toString("base64"),
		], {
			// Keep paths with Unicode or shell metacharacters out of PowerShell code.
			input: Buffer.from(root, "utf8").toString("base64"),
			timeout: windowsDirectoryCheckTimeoutMs,
			windowsHide: true,
			stdio: ["pipe", "ignore", "pipe"],
		});
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ETIMEDOUT")
			throw new Error("Windows directory permission check timed out");
		throw new Error("Unsafe or inaccessible proactive state directory");
	}
}

param([string]$Mode)
Add-Type -AssemblyName Microsoft.VisualBasic
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class FW { [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p); [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr h, StringBuilder sb, int max); [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId(); [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool on); [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h); }
"@
$p = Get-Process msedge -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -like '*e2e7-win*' } | Select-Object -First 1
if (-not $p) { Write-Output 'ACTIVATE_FAIL: no e2e7 window'; exit 1 }
$fpid = 0; $title = ''
for ($try = 0; $try -lt 6; $try++) {
  $null = [Microsoft.VisualBasic.Interaction]::AppActivate($p.Id)
  $hwnd = $p.MainWindowHandle
  $fg = [FW]::GetForegroundWindow(); $fgp = 0; $fgt = [FW]::GetWindowThreadProcessId($fg, [ref]$fgp)
  $ct = [FW]::GetCurrentThreadId()
  if ($fgt -ne 0 -and $fg -ne $hwnd) { $null = [FW]::AttachThreadInput($ct, $fgt, $true); $null = [FW]::SetForegroundWindow($hwnd); $null = [FW]::AttachThreadInput($ct, $fgt, $false) }
  Start-Sleep -Milliseconds 1200
  $h = [FW]::GetForegroundWindow(); $fpid = 0; [FW]::GetWindowThreadProcessId($h, [ref]$fpid) | Out-Null
  $sb = New-Object System.Text.StringBuilder 256; $null = [FW]::GetWindowTextW($h, $sb, 256); $title = $sb.ToString()
  if ($title -like '*e2e7-win*') { break }
}
if ($title -notlike '*e2e7-win*') { Write-Output ('SKIP_FG_NOT_OURS fgPid=' + $fpid + ' fgTitle=' + $title); exit 2 }
if ($Mode -eq 'activate') { Write-Output ('ACTIVATE_OK winPid=' + $p.Id + ' fgPid=' + $fpid); exit 0 }
$ws = New-Object -ComObject wscript.shell
if ($Mode -eq 'paste') {
  $txt = -join ([char[]](0x5FAE,0x4FE1,0x6D4B,0x8BD5,0x7A,0x68,0x61,0x6E,0x67,0x68,0x61))
  Set-Clipboard -Value $txt
  Start-Sleep -Milliseconds 300
  $ws.SendKeys('^v')
  Write-Output ('PASTE winPid=' + $p.Id + ' fgPid=' + $fpid + ' fgTitle=' + $title)
} else {
  $ws.SendKeys('abc123')
  Write-Output ('ABC winPid=' + $p.Id + ' fgPid=' + $fpid + ' fgTitle=' + $title)
}

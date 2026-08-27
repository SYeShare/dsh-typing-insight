Add-Type -AssemblyName Microsoft.VisualBasic
$p = Get-Process msedge -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -like '*typing-e2e*' } | Select-Object -First 1
if ($p) {
  [Microsoft.VisualBasic.Interaction]::AppActivate($p.Id) | Out-Null
  Start-Sleep -Milliseconds 400
  $ws = New-Object -ComObject wscript.shell
  $ws.SendKeys('微信测试zhangha')
}

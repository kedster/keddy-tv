[CmdletBinding()]
param()
$ErrorActionPreference='Stop'
$identity=[Security.Principal.WindowsIdentity]::GetCurrent()
if(-not ([Security.Principal.WindowsPrincipal]::new($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){
    throw 'Run this installer with Windows administrator approval.'
}
$server=Join-Path $PSScriptRoot 'server.js'
$node=(Get-Command node.exe -ErrorAction Stop).Source
$physical=@(Get-NetAdapter -Physical | Where-Object Status -eq Up | Select-Object -ExpandProperty Name)
if(-not $physical.Count){throw 'No active physical LAN adapter was found.'}
$action=New-ScheduledTaskAction -Execute $node -Argument ('"{0}"' -f $server) -WorkingDirectory $PSScriptRoot
$triggers=@((New-ScheduledTaskTrigger -AtLogOn -User $identity.Name),
    (New-ScheduledTaskTrigger -Once -At ((Get-Date).AddMinutes(1)) -RepetitionInterval (New-TimeSpan -Minutes 1)))
$principal=New-ScheduledTaskPrincipal -UserId $identity.Name -LogonType Interactive -RunLevel Limited
$settings=New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName 'ynoTV LAN' -Description 'Host the ynoTV LAN guide and independent browser players at sign-in.' -Action $action -Trigger $triggers -Principal $principal -Settings $settings -Force | Out-Null
$rule='ynoTV-LAN-11471'
Get-NetFirewallRule -Name $rule -ErrorAction SilentlyContinue | Remove-NetFirewallRule
New-NetFirewallRule -Name $rule -DisplayName 'ynoTV LAN viewing' -Direction Inbound -Action Allow -Protocol TCP -LocalPort 11471 -Program $node -RemoteAddress LocalSubnet -InterfaceAlias $physical -Profile Any | Out-Null
Start-ScheduledTask -TaskName 'ynoTV LAN'

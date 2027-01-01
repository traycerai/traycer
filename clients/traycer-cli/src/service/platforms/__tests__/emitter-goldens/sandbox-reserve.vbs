Dim availableBytes, fileSystem
On Error Resume Next
Set fileSystem = CreateObject("Scripting.FileSystemObject")
availableBytes = CDbl(fileSystem.GetDrive("C:").AvailableSpace)
If Err.Number = 0 And availableBytes < 8388608 Then
  shell.Run """C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe"" ""-NoProfile"" ""-NonInteractive"" ""-Command"" ""$ErrorActionPreference = 'Stop'; if ([Security.Principal.WindowsIdentity]::GetCurrent().Name -ne ([Environment]::MachineName + '\traycer')) { exit }; if ([IO.DriveInfo]::new('C').AvailableFreeSpace -ge 8MB) { exit }; foreach ($dir in 'C:\ProgramData','C:\ProgramData\Traycer') { if ([IO.File]::GetAttributes($dir) -band [IO.FileAttributes]::ReparsePoint) { exit } }; $file = Get-Item -LiteralPath 'C:\ProgramData\Traycer\disk-reserve' -Force; if ($file.PSIsContainer -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $file.LinkType) { exit }; [IO.File]::Delete($file.FullName)""", 0, True
End If
Err.Clear
On Error Goto 0

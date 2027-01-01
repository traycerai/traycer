Option Explicit
Dim shell
Dim exitCode
Dim commandLine
Dim findsAdoptionStatus
Dim probeStatus
Dim retryAllowed
Dim attempts
Set shell = CreateObject("WScript.Shell")
attempts = 0
Do
retryAllowed = False
commandLine = """C:\Users\golden-user\.traycer\cli\bin\traycer.exe"" ""host"" ""start"""
On Error Resume Next
findsAdoptionStatus = shell.Run("""C:\Users\golden-user\.traycer\cli\bin\traycer.exe"" ""host"" ""capabilities"" ""--has"" ""host-start-finds-adoption""", 0, True)
If Err.Number <> 0 Then findsAdoptionStatus = 1
Err.Clear
On Error Goto 0
If findsAdoptionStatus = 0 Then
  commandLine = """C:\Users\golden-user\.traycer\cli\bin\traycer.exe"" ""host"" ""start"" ""--service-label"" ""ai.traycer.host"" ""--find-adoption-nonce"""
  If attempts < 2 Then
    commandLine = commandLine & " --launcher-retry"
    retryAllowed = True
  End If
Else
  On Error Resume Next
  probeStatus = shell.Run("""C:\Users\golden-user\.traycer\cli\bin\traycer.exe"" ""host"" ""capabilities"" ""--has"" ""service-label""", 0, True)
  If Err.Number <> 0 Then probeStatus = 1
  Err.Clear
  On Error Goto 0
  If probeStatus = 0 Then
    commandLine = """C:\Users\golden-user\.traycer\cli\bin\traycer.exe"" ""host"" ""start"" ""--service-label"" ""ai.traycer.host"""
  End If
End If
  exitCode = shell.Run(commandLine, 0, True)
  attempts = attempts + 1
Loop While (exitCode = 75 Or (exitCode = 80 And retryAllowed)) And attempts < 3
WScript.Quit exitCode

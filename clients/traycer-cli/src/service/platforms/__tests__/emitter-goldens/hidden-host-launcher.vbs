Option Explicit
Dim shell
Dim exitCode
Dim commandLine
Dim probeStatus
Dim adoptionCapabilityStatus
Dim retryCapabilityStatus
Dim retryAllowed
Dim fileSystem
Dim nonceFile
Dim nonceStatus
Dim nonceStream
Dim adoptionNonce
Dim noncePattern
Dim attempts
Set shell = CreateObject("WScript.Shell")
attempts = 0
Do
nonceFile = ""
Set nonceStream = Nothing
adoptionNonce = ""
retryAllowed = False
commandLine = """C:\Users\golden-user\.traycer\cli\bin\traycer.exe"" ""host"" ""start"""
On Error Resume Next
probeStatus = shell.Run("""C:\Users\golden-user\.traycer\cli\bin\traycer.exe"" ""host"" ""capabilities"" ""--has"" ""service-label""", 0, True)
If Err.Number <> 0 Then probeStatus = 1
Err.Clear
On Error Goto 0
If probeStatus = 0 Then
  On Error Resume Next
  adoptionCapabilityStatus = shell.Run("""C:\Users\golden-user\.traycer\cli\bin\traycer.exe"" ""host"" ""capabilities"" ""--has"" ""host-start-adoption-v2""", 0, True)
  If Err.Number <> 0 Then adoptionCapabilityStatus = 1
  Err.Clear
  If adoptionCapabilityStatus = 0 Then
    Set fileSystem = CreateObject("Scripting.FileSystemObject")
    nonceFile = fileSystem.BuildPath(fileSystem.GetParentFolderName(WScript.ScriptFullName), "host-start-nonce-" & fileSystem.GetTempName)
    If Err.Number = 0 And nonceFile <> "" Then
    nonceStatus = shell.Run("""C:\Windows\System32\cmd.exe"" /d /s /c """"C:\Users\golden-user\.traycer\cli\bin\traycer.exe"" ""host"" ""adoption-nonce"" ""--service-label"" ""ai.traycer.host"" > " & Chr(34) & nonceFile & Chr(34) & " 2>NUL" & Chr(34), 0, True)
    If Err.Number = 0 And nonceStatus = 0 Then
      Set nonceStream = fileSystem.OpenTextFile(nonceFile, 1)
      If Err.Number = 0 Then
      adoptionNonce = Trim(Replace(Replace(nonceStream.ReadAll, vbCr, ""), vbLf, ""))
      nonceStream.Close
      End If
    End If
    fileSystem.DeleteFile nonceFile, True
    End If
  End If
  Err.Clear
  On Error Goto 0
  Set noncePattern = New RegExp
  noncePattern.Pattern = "^[0-9A-Fa-f-]{36}$"
  If noncePattern.Test(adoptionNonce) Then
    commandLine = """C:\Users\golden-user\.traycer\cli\bin\traycer.exe"" ""host"" ""start"" ""--service-label"" ""ai.traycer.host""" & " --adoption-nonce " & Chr(34) & adoptionNonce & Chr(34)
  Else
    commandLine = """C:\Users\golden-user\.traycer\cli\bin\traycer.exe"" ""host"" ""start"" ""--service-label"" ""ai.traycer.host"""
    If attempts < 2 Then
    On Error Resume Next
    retryCapabilityStatus = shell.Run("""C:\Users\golden-user\.traycer\cli\bin\traycer.exe"" ""host"" ""capabilities"" ""--has"" ""host-start-retry""", 0, True)
    If Err.Number <> 0 Then retryCapabilityStatus = 1
    Err.Clear
    On Error Goto 0
    If retryCapabilityStatus = 0 Then
      commandLine = commandLine & " --launcher-retry"
      retryAllowed = True
    End If
    End If
  End If
End If
  exitCode = shell.Run(commandLine, 0, True)
  attempts = attempts + 1
Loop While (exitCode = 75 Or (exitCode = 80 And retryAllowed)) And attempts < 3
WScript.Quit exitCode

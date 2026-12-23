import { powershellSingleQuoted } from "@traycer-clients/shared/platform/powershell-quote";

// Build only in-memory P/Invoke metadata. Windows PowerShell 5.1's Add-Type
// invokes a compiler through TEMP, which can fail before the launcher runs
// when a user profile or chosen TEMP path contains non-ASCII characters.
export const WINDOWS_NATIVE_EMIT_SCRIPT = `function New-TraycerNativeType {
  param([string]$Name, [object[]]$Methods)
  $assemblyName = [System.Reflection.AssemblyName]::new($Name)
  $assembly = [AppDomain]::CurrentDomain.DefineDynamicAssembly(
    $assemblyName, [System.Reflection.Emit.AssemblyBuilderAccess]::Run)
  $module = $assembly.DefineDynamicModule($Name)
  $typeFlags = [System.Reflection.TypeAttributes]::Public -bor
    [System.Reflection.TypeAttributes]::Sealed -bor
    [System.Reflection.TypeAttributes]::Abstract
  $builder = $module.DefineType($Name, $typeFlags)
  $methodFlags = [System.Reflection.MethodAttributes]::Public -bor
    [System.Reflection.MethodAttributes]::Static -bor
    [System.Reflection.MethodAttributes]::PinvokeImpl
  $importCtor = [System.Runtime.InteropServices.DllImportAttribute].GetConstructor([type[]]@([string]))
  $importFields = [System.Reflection.FieldInfo[]]@(
    [System.Runtime.InteropServices.DllImportAttribute].GetField('SetLastError'),
    [System.Runtime.InteropServices.DllImportAttribute].GetField('EntryPoint'),
    [System.Runtime.InteropServices.DllImportAttribute].GetField('CharSet'),
    [System.Runtime.InteropServices.DllImportAttribute].GetField('CallingConvention'),
    [System.Runtime.InteropServices.DllImportAttribute].GetField('ExactSpelling'))
  $createMethod = $null
  $createParameters = $null
  foreach ($spec in $Methods) {
    $parameters = [type[]]$spec.ParameterTypes
    # The convenience P/Invoke API writes an import map before SetCustomAttribute.
    # On .NET Framework that first map keeps SetLastError=false even when
    # the later DllImport attribute says true. DefineMethod plus ONE full
    # import attribute preserves the native error for the immediate wrapper.
    $method = $builder.DefineMethod(
      $spec.Name, $methodFlags, $spec.ReturnType, $parameters)
    $import = [System.Reflection.Emit.CustomAttributeBuilder]::new(
      $importCtor, [object[]]@('kernel32.dll'), $importFields,
      [object[]]@(
        $true, $spec.EntryPoint,
        [System.Runtime.InteropServices.CharSet]::Unicode,
        [System.Runtime.InteropServices.CallingConvention]::Winapi, $true))
    $method.SetCustomAttribute($import)
    $method.SetImplementationFlags(
      $method.GetMethodImplementationFlags() -bor
      [System.Reflection.MethodImplAttributes]::PreserveSig)
    if ($spec.Name -eq 'CreateProcessNative') {
      $createMethod = $method
      $createParameters = $parameters
    }
  }
  if ($null -ne $createMethod) {
    # Capture Marshal's saved native error in the same emitted method as
    # CreateProcessW. PowerShell calls between the P/Invoke and a later
    # GetLastWin32Error query clobber it on Windows PowerShell 5.1.
    $wrapperFlags = [System.Reflection.MethodAttributes]::Public -bor
      [System.Reflection.MethodAttributes]::Static
    $wrapper = $builder.DefineMethod(
      'TryCreateProcess', $wrapperFlags, [int], $createParameters)
    $il = $wrapper.GetILGenerator()
    for ($index = 0; $index -lt $createParameters.Length; $index++) {
      $il.Emit([System.Reflection.Emit.OpCodes]::Ldarg_S, [byte]$index)
    }
    $il.Emit([System.Reflection.Emit.OpCodes]::Call, $createMethod)
    $failed = $il.DefineLabel()
    $il.Emit([System.Reflection.Emit.OpCodes]::Brfalse_S, $failed)
    $il.Emit([System.Reflection.Emit.OpCodes]::Ldc_I4_0)
    $il.Emit([System.Reflection.Emit.OpCodes]::Ret)
    $il.MarkLabel($failed)
    $errorMethod = [System.Runtime.InteropServices.Marshal].GetMethod(
      'GetLastWin32Error', [type[]]@())
    $il.Emit([System.Reflection.Emit.OpCodes]::Call, $errorMethod)
    $il.Emit([System.Reflection.Emit.OpCodes]::Ret)
  }
  return $builder.CreateType()
}`;

// The command and STARTUPINFO are allocated as native Unicode buffers.
// Keeping the P/Invoke signature primitive avoids another emitted struct
// layout, while the offsets below are the documented x86/x64 Win32 layouts.
export function renderWindowsLauncherScript(
  scriptPath: string,
  notArmedPath: string,
): string {
  return `$ErrorActionPreference = 'Stop'
$notArmedPath = ${powershellSingleQuoted(notArmedPath)}
$application = [IntPtr]::Zero
$command = [IntPtr]::Zero
$startup = [IntPtr]::Zero
$processInfo = [IntPtr]::Zero
$exitCode = 1
try {
${WINDOWS_NATIVE_EMIT_SCRIPT}
  $native = New-TraycerNativeType 'TraycerLauncherNative' @(
    @{
      Name = 'CreateProcessNative'
      EntryPoint = 'CreateProcessW'
      ReturnType = [int]
      ParameterTypes = [type[]]@(
        [IntPtr], [IntPtr], [IntPtr], [IntPtr], [int], [uint32],
        [IntPtr], [IntPtr], [IntPtr], [IntPtr])
    },
    @{
      Name = 'CloseHandle'
      EntryPoint = 'CloseHandle'
      ReturnType = [int]
      ParameterTypes = [type[]]@([IntPtr])
    })
  $powershellExe = Join-Path $PSHOME 'powershell.exe'
  $commandLine = '"' + $powershellExe +
    '" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' +
    ${powershellSingleQuoted(scriptPath)} + '"'
  $application = [System.Runtime.InteropServices.Marshal]::StringToHGlobalUni($powershellExe)
  $command = [System.Runtime.InteropServices.Marshal]::StringToHGlobalUni($commandLine)
  $startupSize = if ([IntPtr]::Size -eq 8) { 104 } else { 68 }
  $processInfoSize = if ([IntPtr]::Size -eq 8) { 24 } else { 16 }
  $startup = [System.Runtime.InteropServices.Marshal]::AllocHGlobal($startupSize)
  $processInfo = [System.Runtime.InteropServices.Marshal]::AllocHGlobal($processInfoSize)
  $zeroBytes = [byte[]]([System.Array]::CreateInstance([byte], $startupSize))
  [System.Runtime.InteropServices.Marshal]::Copy($zeroBytes, 0, $startup, $startupSize)
  [System.Runtime.InteropServices.Marshal]::Copy($zeroBytes, 0, $processInfo, $processInfoSize)
  [System.Runtime.InteropServices.Marshal]::WriteInt32($startup, $startupSize)
  $flags = [uint32](0x01000000 -bor 0x08000000)
  $createError = [int]$native.GetMethod('TryCreateProcess').Invoke(
    $null, [object[]]@(
      $application, $command, [IntPtr]::Zero, [IntPtr]::Zero, [int]0,
      $flags, [IntPtr]::Zero, [IntPtr]::Zero, $startup, $processInfo))
  if ($createError -ne 0) {
    $reason = if ($createError -eq 5) { 'create-denied' } else { 'create-failed' }
    [System.IO.File]::WriteAllText($notArmedPath, $reason)
  } else {
    $processHandle = [System.Runtime.InteropServices.Marshal]::ReadIntPtr($processInfo, 0)
    $threadHandle = [System.Runtime.InteropServices.Marshal]::ReadIntPtr(
      $processInfo, [IntPtr]::Size)
    [void]$native.GetMethod('CloseHandle').Invoke($null, [object[]]@($threadHandle))
    [void]$native.GetMethod('CloseHandle').Invoke($null, [object[]]@($processHandle))
    $exitCode = 0
  }
} catch {
  # A binding, allocation or setup failure must also be a prompt, fixed
  # refusal. The scheduler then relaunches the host with upgrade pending.
  try { [System.IO.File]::WriteAllText($notArmedPath, 'launcher-failed') } catch {}
} finally {
  if ($application -ne [IntPtr]::Zero) {
    [System.Runtime.InteropServices.Marshal]::FreeHGlobal($application)
  }
  if ($command -ne [IntPtr]::Zero) {
    [System.Runtime.InteropServices.Marshal]::FreeHGlobal($command)
  }
  if ($startup -ne [IntPtr]::Zero) {
    [System.Runtime.InteropServices.Marshal]::FreeHGlobal($startup)
  }
  if ($processInfo -ne [IntPtr]::Zero) {
    [System.Runtime.InteropServices.Marshal]::FreeHGlobal($processInfo)
  }
}
exit $exitCode`;
}

// `powershell.exe -EncodedCommand` takes base64 of the script's UTF-16LE
// bytes.
export function encodePowerShellCommand(script: string): string {
  return Buffer.from(script, "utf16le").toString("base64");
}

export type HostPlatformKey =
  | "darwin-arm64"
  | "darwin-x64"
  | "linux-arm64"
  | "linux-x64"
  | "win32-arm64"
  | "win32-x64";

// The host release key for an OS and CPU as Node names them, or null for one
// no host is shipped for.
export function hostPlatformKeyFor(
  platform: string,
  arch: string,
): HostPlatformKey | null {
  // Windows ships x64-only: there is no win-arm64 host (sherpa-onnx, the
  // on-device dictation engine, has no win-arm64 binary). Windows 11 on ARM
  // runs the x64 build under emulation, so resolve win32/arm64 to win32-x64
  // for both the host download and CLI self-resolution. macOS/Linux keep
  // their native arm64 builds.
  const resolvedArch = platform === "win32" && arch === "arm64" ? "x64" : arch;
  const key = `${platform}-${resolvedArch}`;
  if (
    key === "darwin-arm64" ||
    key === "darwin-x64" ||
    key === "linux-arm64" ||
    key === "linux-x64" ||
    key === "win32-arm64" ||
    key === "win32-x64"
  ) {
    return key;
  }
  return null;
}

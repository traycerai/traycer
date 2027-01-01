/** Node can expose EDQUOT as an unnamed, platform-specific negative errno. */
export function isDiskFullError(error: unknown): boolean {
  if (error === null || typeof error !== "object") return false;
  const code = "code" in error ? error.code : null;
  if (code === "ENOSPC" || code === "EDQUOT") return true;
  // Sign-in also runs in the browser. Errno numbers are local to the OS.
  if (typeof process === "undefined") return false;
  // A named code takes precedence over an unrelated numeric field.
  const errno = code == null && "errno" in error ? error.errno : null;
  switch (process.platform) {
    case "linux":
      return errno === -122 || code === "Unknown system error -122";
    case "darwin":
      return errno === -69 || code === "Unknown system error -69";
    default:
      return false;
  }
}

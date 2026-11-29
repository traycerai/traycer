import { win32 } from "node:path";

/** Resolve OS process probes without looking in the current directory or PATH. */
export function windowsProcessToolPath(
  tool: "tasklist" | "powershell",
): string | null {
  const root =
    process.env.SystemRoot ?? process.env.SYSTEMROOT ?? "C:\\Windows";
  // A rooted path with no drive still depends on the caller's current drive.
  if (!/^[a-z]:[\\/]/i.test(root)) return null;
  return win32.join(
    root,
    "System32",
    tool === "tasklist"
      ? "tasklist.exe"
      : "WindowsPowerShell\\v1.0\\powershell.exe",
  );
}

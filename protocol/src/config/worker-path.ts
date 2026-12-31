// The active realm owns the worker state even when module instances are reset.
// Executables spawned by tests have a fresh realm and use their normal paths.
export function checkWorkerPath(path: string): string {
  if (!Object.hasOwn(globalThis, "__vitest_worker__")) return path;
  const state: unknown = Reflect.get(globalThis, "__vitest_worker__");
  if (state && typeof state === "object") {
    const context: unknown = Reflect.get(state, "providedContext");
    if (
      context &&
      typeof context === "object" &&
      Object.hasOwn(context, "traycerRunRoot")
    ) {
      const root: unknown = Reflect.get(context, "traycerRunRoot");
      if (typeof root === "string" && contains(root, path)) return path;
    }
  }
  throw new Error("Run the tests from inside the package.");
}

// A missing leaf is safe only if its nearest existing parent resolves inside
// the allocation. lstat distinguishes a missing component from a broken link.
function contains(root: string, candidate: string): boolean {
  try {
    const fs = process.getBuiltinModule("fs");
    const paths = process.getBuiltinModule("path");
    if (
      !paths.isAbsolute(root) ||
      root !== paths.resolve(root) ||
      root === paths.parse(root).root ||
      !paths.isAbsolute(candidate) ||
      candidate.split(paths.sep === "\\" ? /[\\/]/u : "/").includes("..")
    )
      return false;
    // A trailing separator makes lstat follow a dangling directory link.
    const floor = paths.parse(candidate).root.length;
    let end = candidate.length;
    while (
      end > floor &&
      (candidate[end - 1] === paths.sep ||
        (paths.sep === "\\" && candidate[end - 1] === "/"))
    )
      end--;
    let current = candidate.slice(0, end);
    while (!fs.lstatSync(current, { throwIfNoEntry: false })) {
      const parent = paths.dirname(current);
      if (parent === current) return false;
      current = parent;
    }
    const relative = paths.relative(root, fs.realpathSync.native(current));
    return (
      relative !== ".." &&
      !relative.startsWith(".." + paths.sep) &&
      !paths.isAbsolute(relative)
    );
  } catch {
    return false;
  }
}

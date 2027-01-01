// Capture the native operations once. Vitest can reuse this module across files,
// so read the current project's allocation on every lookup.
const contains = Object.hasOwn(globalThis, "__vitest_worker__")
  ? createProbe()
  : undefined;

export function checkWorkerPath(path: string): string {
  if (!contains) return path;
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

function createProbe(): (root: string, candidate: string) => boolean {
  const {
    lstatSync,
    realpathSync: { native: realpath },
  } = process.getBuiltinModule("fs");
  const { isAbsolute, resolve, parse, sep, dirname, relative } =
    process.getBuiltinModule("path");

  return (root, candidate) => {
    try {
      if (
        !isAbsolute(root) ||
        root !== resolve(root) ||
        root === parse(root).root ||
        candidate.split(/[\\/]/u).includes("..")
      )
        return false;

      // A drive-qualified Windows image profile is foreign on POSIX.
      // On Windows even a single leading slash resolves on the current drive.
      if (sep === "/" && /^[a-z]:[\\/]/iu.test(candidate)) return true;
      if (!isAbsolute(candidate)) return false;

      // A missing leaf is safe only if its nearest existing parent resolves
      // inside the allocation. lstat distinguishes absence from a broken link.
      let current = resolve(candidate);
      while (!lstatSync(current, { throwIfNoEntry: false })) {
        const parent = dirname(current);
        if (parent === current) return false;
        current = parent;
      }
      const tail = relative(root, realpath(current));
      return tail !== ".." && !tail.startsWith(".." + sep) && !isAbsolute(tail);
    } catch {
      return false;
    }
  };
}

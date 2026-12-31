// Worker setup loads this module before suite imports. Keep the probe across
// module resets, but look up the current project's allocation on every call.
type Probe = (root: string, candidate: string) => boolean;
const probeKey = Symbol.for("traycer.workerPathProbe");
const realm: typeof globalThis & { [probeKey]?: Probe } = globalThis;
const contains = Object.hasOwn(realm, "__vitest_worker__")
  ? (realm[probeKey] ??= createProbe())
  : undefined;

export class WorkerPathError extends Error {}

export function checkWorkerPath(path: string): string {
  if (!contains) return path;
  const state: unknown = Reflect.get(realm, "__vitest_worker__");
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
  throw new WorkerPathError("Run the tests from inside the package.");
}

function createProbe(): Probe {
  const {
    lstatSync,
    realpathSync: { native: realpath },
  } = process.getBuiltinModule("fs");
  const { isAbsolute, resolve, parse, sep, dirname, relative, win32, posix } =
    process.getBuiltinModule("path");
  const foreign = sep === "/" ? win32 : posix;
  const foreignAbsolute = foreign.isAbsolute;
  const foreignRoot = sep === "/" ? /^[a-z]:[\\/]/iu : /^\/(?![\\/])/u;

  return (root, candidate) => {
    try {
      if (
        !isAbsolute(root) ||
        root !== resolve(root) ||
        root === parse(root).root ||
        candidate.split(/[\\/]/u).includes("..")
      )
        return false;

      // Image inspection can supply an absolute profile in the other OS's
      // syntax. Only native paths identify locations in the worker's tree.
      if (foreignRoot.test(candidate)) return foreignAbsolute(candidate);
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

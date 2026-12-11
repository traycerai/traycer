import { realpath } from "node:fs";
import { lstat } from "node:fs/promises";
import {
  dirname,
  isAbsolute,
  join,
  parse,
  relative,
  resolve,
  sep,
} from "node:path";
import { promisify } from "node:util";
import { isErrnoException } from "../../runner/errors";
import { engineBlocker, stopWith, type EngineBlocker } from "./engine-types";

function refuseAlias(path: string, blockerCode: string): never {
  throw stopWith(
    "blocked",
    blockerCode,
    path,
    "a path the move needs to use is not a plain folder or file",
  );
}

/** Refuse in-root links and leave all other lookup outcomes to the caller. */
export async function assertNoInRootLink(
  root: string,
  path: string,
  blockerCode: string,
): Promise<void> {
  const fromRoot = relative(root, path);
  const parts = fromRoot.split(sep);
  if (fromRoot.length === 0 || parts[0] === ".." || isAbsolute(fromRoot))
    return;

  let current = resolve(path);
  for (const _part of parts) current = dirname(current);
  for (const part of parts) {
    current = join(current, part);
    const stats = await lstat(current).catch(() => null);
    if (stats?.isSymbolicLink()) refuseAlias(current, blockerCode);
    if (!stats?.isDirectory()) return;
  }
}

const nativeRealpath = promisify(realpath.native);

async function canonicalRoot(path: string): Promise<string | null> {
  try {
    return await nativeRealpath(path);
  } catch (error) {
    if (isErrnoException(error) && error.code === "ENOENT") return null;
    throw error;
  }
}

/** Git control paths are canonical, and file images are named beneath the destination root. */
export async function assertMutationPath(
  roots: readonly string[],
  path: string,
  leaf: "directory" | "file",
  blockerCode: string,
): Promise<void> {
  if (roots.length === 0) return;
  const canonicalRoots = (await Promise.all(roots.map(canonicalRoot))).filter(
    (root) => root !== null,
  );
  const windows = process.platform === "win32";
  // Node's path parser treats the extended UNC marker as the share name.
  const absolute = isAbsolute(path) ? path : resolve(path);
  const target = windows
    ? absolute.replace(/^\\\\\?\\UNC\\/iu, "\\\\")
    : absolute;
  const { root } = parse(target);
  const parts = target
    .slice(root.length)
    .split(windows ? /[\\/]/u : /\//u)
    .filter((part) => part.length > 0);
  let parent = await nativeRealpath(root);
  for (const [index, part] of parts.entries()) {
    const current = join(parent, part);
    try {
      const stats = await lstat(current);
      const inside = canonicalRoots.some(
        (dataRoot) =>
          parent === dataRoot ||
          parent.startsWith(dataRoot.endsWith(sep) ? dataRoot : dataRoot + sep),
      );
      const directory = index < parts.length - 1 || leaf === "directory";
      if (inside && (directory ? !stats.isDirectory() : !stats.isFile()))
        refuseAlias(current, blockerCode);
      if (index < parts.length - 1) parent = await nativeRealpath(current);
    } catch (error) {
      if (isErrnoException(error) && error.code === "ENOENT") return;
      throw error;
    }
  }
}

// Root-relative structure the migration opens by name after freezing.
const SKELETON_DIRECTORIES = [
  {
    path: /^(?:cli|host)(?:\/(?:staging|dev|dev-runs(?:\/[^/]+)?))?$/u,
    code: "participant-alias",
  },
  {
    path: /^cli(?:\/(?:staging|dev|dev-runs\/[^/]+))?\/bin$/u,
    code: "participant-alias",
  },
  { path: /^worktrees(?:\/[^/]+){0,2}$/u, code: "git-worktree-is-link" },
];

export function skeletonAliasBlocker(
  relative: string,
  absolute: string,
): EngineBlocker | null {
  const path = relative.toLowerCase();
  const match = SKELETON_DIRECTORIES.find((entry) => entry.path.test(path));
  return match === undefined
    ? null
    : engineBlocker(
        match.code,
        absolute,
        "a folder the move needs to use is a link",
      );
}

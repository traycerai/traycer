import { cp, lstat, realpath, rename, rm } from "node:fs/promises";
import path from "node:path";
import type {
  FileSaveResult,
  LocalPathSaveKind,
  LocalPathSaveTargetResult,
} from "../../ipc-contracts/platform-types";

/**
 * Where a picked item goes. A file's dialog names the file itself; a folder's
 * dialog names the folder to put it IN, so its final name is settled at commit
 * time, when it is known which names are taken.
 */
type PickedLocation =
  | { readonly kind: "file"; readonly filePath: string }
  | {
      readonly kind: "directory";
      readonly parentDirectory: string;
      readonly name: string;
    };

interface PendingTarget {
  readonly location: PickedLocation;
  /** The `webContents` that picked it; no other page may spend it. */
  readonly senderId: number;
  /** The one name a staged copy may carry to be placed by this pick. */
  readonly stagingName: string;
}

/** Abandoned picks are dropped oldest-first past this many. */
const MAX_PENDING_TARGETS = 32;

export interface LocalPathSaveTargets {
  /** Records a location the user just picked and returns the handle for it. */
  remember(
    senderId: number,
    location: PickedLocation,
  ): LocalPathSaveTargetResult;
  /**
   * Moves the pick's staged copy to the picked location and resolves with
   * where it landed. The pick is spent only once the move has succeeded, so a
   * failed move can still be cleared with `discard`.
   */
  commit(
    senderId: number,
    targetId: string,
    stagedPath: string,
  ): Promise<FileSaveResult>;
  /**
   * Forgets the pick and removes whatever was staged for it. A pick that is
   * already gone is not an error.
   */
  discard(
    senderId: number,
    targetId: string,
    stagedPath: string | null,
  ): Promise<void>;
}

/**
 * The picked-location ledger behind the two-step "keep this staged item"
 * flow. The page never holds a destination path: it holds a handle, and the
 * handle places exactly one thing - the item staged under the name main minted
 * for that pick. No path that existed before the pick can carry that name, so
 * the handle cannot be turned on a file the user did not ask for.
 */
export function createLocalPathSaveTargets(deps: {
  readonly dataRoot: () => string;
  readonly newId: () => string;
}): LocalPathSaveTargets {
  const pending = new Map<string, PendingTarget>();

  const find = (senderId: number, targetId: string): PendingTarget | null => {
    const target = pending.get(targetId);
    return target !== undefined && target.senderId === senderId ? target : null;
  };

  return {
    remember(senderId, location) {
      const targetId = deps.newId();
      const stagingName = `traycer-download-${deps.newId()}`;
      pending.set(targetId, { location, senderId, stagingName });
      const oldest = pending.keys().next();
      if (pending.size > MAX_PENDING_TARGETS && oldest.done !== true) {
        pending.delete(oldest.value);
      }
      return {
        targetId,
        stagingName,
        name:
          location.kind === "file"
            ? path.basename(location.filePath)
            : location.name,
      };
    },

    async commit(senderId, targetId, stagedPath) {
      const target = find(senderId, targetId);
      if (target === null) {
        throw new Error("file.localPathSave: the save location was not picked");
      }
      const { location } = target;
      const staged = await resolveStagedPath(
        deps.dataRoot(),
        stagedPath,
        target.stagingName,
      );
      await assertStagedKind(staged, location.kind);
      const destination =
        location.kind === "file"
          ? location.filePath
          : await firstFreePath(location.parentDirectory, location.name);
      await moveInto(staged, destination, location.kind);
      await assertNotSymlink(destination);
      pending.delete(targetId);
      return { name: path.basename(destination), path: destination };
    },

    async discard(senderId, targetId, stagedPath) {
      const target = find(senderId, targetId);
      if (target === null) return;
      pending.delete(targetId);
      if (stagedPath === null) return;
      const staged = await resolveStagedPath(
        deps.dataRoot(),
        stagedPath,
        target.stagingName,
      ).catch(() => null);
      if (staged === null) return;
      await rm(staged, { recursive: true, force: true });
    },
  };
}

/**
 * The real path of a pick's staged copy, or a rejection when the path is
 * anything else: it must carry the name minted for the pick, sit directly in a
 * `scratch` folder, and live under the data root. Symlinks are resolved first,
 * so a link planted under that name cannot point the move at another file.
 *
 * The scratch folder's own place under the data root is the host's to decide
 * and is deliberately not spelled out here.
 */
async function resolveStagedPath(
  dataRoot: string,
  stagedPath: string,
  stagingName: string,
): Promise<string> {
  if (!path.isAbsolute(stagedPath)) {
    throw new Error("file.localPathSave: the staged path must be absolute");
  }
  const [root, staged] = await Promise.all([
    realpath(dataRoot),
    realpath(stagedPath),
  ]);
  if (
    !staged.startsWith(root + path.sep) ||
    path.basename(staged) !== stagingName ||
    path.basename(path.dirname(staged)) !== "scratch"
  ) {
    throw new Error(
      "file.localPathSave: the path is not this download's staged copy",
    );
  }
  return staged;
}

async function assertStagedKind(
  staged: string,
  kind: LocalPathSaveKind,
): Promise<void> {
  const stats = await lstat(staged);
  const matches = kind === "file" ? stats.isFile() : stats.isDirectory();
  if (!matches) {
    throw new Error(`file.localPathSave: the staged item is not a ${kind}`);
  }
}

/**
 * The staged item is checked before it moves, and anything that can write to
 * the scratch folder could swap it for a link in between. A link that reached
 * the picked location is removed rather than left for "Open file" to follow.
 */
async function assertNotSymlink(destination: string): Promise<void> {
  const stats = await lstat(destination);
  if (!stats.isSymbolicLink()) return;
  await rm(destination, { force: true });
  throw new Error("file.localPathSave: the staged item was replaced by a link");
}

/** `<parent>/<name>`, or the first `<name> 2`, `<name> 3`… that is not taken. */
async function firstFreePath(parent: string, name: string): Promise<string> {
  for (let attempt = 1; ; attempt += 1) {
    const candidate = path.join(
      parent,
      attempt === 1 ? name : `${name} ${attempt}`,
    );
    const taken = await lstat(candidate).then(
      () => true,
      () => false,
    );
    if (!taken) return candidate;
  }
}

/**
 * A rename where the picked location shares a volume with the data root, and
 * a copy-then-remove where it does not (`EXDEV`): an external drive or another
 * partition is an ordinary place to keep a download.
 */
async function moveInto(
  staged: string,
  destination: string,
  kind: LocalPathSaveKind,
): Promise<void> {
  try {
    await rename(staged, destination);
  } catch (error) {
    if (!isCrossDeviceError(error)) throw error;
    await cp(staged, destination, {
      recursive: kind === "directory",
      force: true,
    });
    await rm(staged, { recursive: true, force: true });
  }
}

function isCrossDeviceError(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "EXDEV";
}

import { SKILL_ENTRY_FILE } from "@/components/settings/panels/provider-skill-markdown";
import type { SkillFileRef } from "@/hooks/skill-store/use-skill-store-reads";
import type { SkillVersion } from "@/lib/skill-store/skill-store-answers";

/** A path whose content differs between two versions. A side is `null` where the file does not exist. */
export type ChangedSkillFile = {
  readonly path: string;
  readonly before: SkillFileRef | null;
  readonly after: SkillFileRef | null;
};

/** `SKILL.md` first, because it is the skill; the rest by path. */
function compareSkillPaths(left: string, right: string): number {
  if (left === right) return 0;
  if (left === SKILL_ENTRY_FILE) return -1;
  if (right === SKILL_ENTRY_FILE) return 1;
  return left.localeCompare(right);
}

/** A version's files as a row offers them: `SKILL.md` first, the rest by path. */
export function skillFilesInOrder<T extends { readonly path: string }>(
  files: readonly T[],
): T[] {
  return files.toSorted((left, right) =>
    compareSkillPaths(left.path, right.path),
  );
}

/**
 * What one folder of a skill holds, listed as a file system lists it: its
 * files, then its folders, each by name, with `SKILL.md` first in the skill's
 * own folder.
 */
export type SkillFolderListing<T> = {
  readonly files: readonly { readonly name: string; readonly file: T }[];
  readonly folders: readonly {
    readonly name: string;
    readonly listing: SkillFolderListing<T>;
  }[];
};

type FolderBeingListed<T> = {
  readonly files: { readonly name: string; readonly file: T }[];
  readonly folders: Map<string, FolderBeingListed<T>>;
};

/**
 * The skill's folder, nested from the flat paths a version carries
 * (`references/guide.md`).
 */
export function skillFolderListing<T extends { readonly path: string }>(
  files: readonly T[],
): SkillFolderListing<T> {
  const skillFolder: FolderBeingListed<T> = { files: [], folders: new Map() };
  for (const file of files) {
    const lastSlash = file.path.lastIndexOf("/");
    const folderNames =
      lastSlash === -1 ? [] : file.path.slice(0, lastSlash).split("/");
    const folder = folderNames.reduce(
      (parent, name) => subfolder(parent, name),
      skillFolder,
    );
    folder.files.push({ name: file.path.slice(lastSlash + 1), file });
  }
  return listed(skillFolder);
}

/** The file listed first, so the Skill tab opens on `SKILL.md`. */
export function firstListedFile<T>(
  listing: SkillFolderListing<T>,
): T | undefined {
  const firstFile = listing.files.at(0);
  if (firstFile !== undefined) return firstFile.file;
  const firstFolder = listing.folders.at(0);
  return firstFolder === undefined
    ? undefined
    : firstListedFile(firstFolder.listing);
}

function subfolder<T>(
  parent: FolderBeingListed<T>,
  name: string,
): FolderBeingListed<T> {
  const existing = parent.folders.get(name);
  if (existing !== undefined) return existing;
  const created: FolderBeingListed<T> = { files: [], folders: new Map() };
  parent.folders.set(name, created);
  return created;
}

function listed<T extends { readonly path: string }>(
  folder: FolderBeingListed<T>,
): SkillFolderListing<T> {
  return {
    files: folder.files.toSorted((left, right) =>
      compareSkillPaths(left.file.path, right.file.path),
    ),
    folders: Array.from(folder.folders, ([name, child]) => ({
      name,
      listing: listed(child),
    })).toSorted((left, right) => left.name.localeCompare(right.name)),
  };
}

/**
 * The files that differ between two versions, decided by fingerprint so no
 * file is read to learn it. A file that did not change is not listed. A side
 * is null where there is nothing: before a creation, or for a removed skill
 * the caller counts as empty.
 */
export function changedSkillFiles(
  before: SkillVersion | null,
  after: SkillVersion | null,
): ChangedSkillFile[] {
  const beforeByPath = sidesByPath(before);
  const afterByPath = sidesByPath(after);
  const paths = [...new Set([...beforeByPath.keys(), ...afterByPath.keys()])];
  return paths.sort(compareSkillPaths).flatMap((path) => {
    const beforeSide = beforeByPath.get(path) ?? null;
    const afterSide = afterByPath.get(path) ?? null;
    return beforeSide?.sha256 === afterSide?.sha256
      ? []
      : [{ path, before: beforeSide, after: afterSide }];
  });
}

function sidesByPath(version: SkillVersion | null): Map<string, SkillFileRef> {
  if (version === null) return new Map();
  return new Map(
    version.files.map((file) => [
      file.path,
      { version: version.version, sha256: file.sha256 },
    ]),
  );
}

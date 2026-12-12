import { SKILL_ENTRY_FILE } from "@/components/settings/panels/provider-skill-markdown";
import type { SkillFileRef } from "@/hooks/skill-store/use-skill-store-reads";

/** A version's files, each named by its content's fingerprint. */
export type VersionFiles = {
  readonly version: string;
  readonly files: readonly { readonly path: string; readonly sha256: string }[];
};

/** A path whose content differs between two versions. A side is `null` where the file does not exist. */
export type ChangedSkillFile = {
  readonly path: string;
  readonly before: SkillFileRef | null;
  readonly after: SkillFileRef | null;
};

/** `SKILL.md` first, because it is the skill; the rest by path. */
export function compareSkillPaths(left: string, right: string): number {
  if (left === right) return 0;
  if (left === SKILL_ENTRY_FILE) return -1;
  if (right === SKILL_ENTRY_FILE) return 1;
  return left.localeCompare(right);
}

/**
 * The files that differ between two versions, decided by fingerprint so no
 * file is read to learn it. A file that did not change is not listed.
 * `before` is null where there is nothing before.
 */
export function changedSkillFiles(
  before: VersionFiles | null,
  after: VersionFiles,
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

function sidesByPath(version: VersionFiles | null): Map<string, SkillFileRef> {
  if (version === null) return new Map();
  return new Map(
    version.files.map((file) => [
      file.path,
      { version: version.version, sha256: file.sha256 },
    ]),
  );
}

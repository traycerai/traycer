import { SKILL_ENTRY_FILE } from "@/components/settings/panels/provider-skill-markdown";
import {
  useSkillVersionQuery,
  type SkillFileRef,
} from "@/hooks/skill-store/use-skill-store-reads";
import type {
  SkillPlace,
  SkillVersion,
} from "@/lib/skill-store/skill-store-answers";
import { changedSkillFiles, type ChangedSkillFile } from "./skill-files";

/**
 * What a version changes against the one before it, worked out once for the
 * comparison and for what a review says beside it.
 */
export interface VersionChange {
  /** The files that differ, by fingerprint. */
  readonly files: readonly ChangedSkillFile[];
  /**
   * `SKILL.md` on both sides, whether or not it changed, which History shows
   * with every version; null when the later version removes the skill, or
   * nothing is in use here to compare with.
   */
  readonly entryFile: ChangedSkillFile | null;
  readonly gone: boolean;
  /** Against a live version before it: it removes the skill. */
  readonly removes: boolean;
  /** Against a live version before it: the name it gives the skill, or null for the same name. */
  readonly renamedTo: string | null;
  /** Against a live version before it: where the skill applied and applies, or null for the same places. */
  readonly moved: {
    readonly from: readonly SkillPlace[];
    readonly to: readonly SkillPlace[];
  } | null;
  /** It brings back a skill the version before it removed. */
  readonly restores: boolean;
}

/** Two versions being read for a comparison, or what the later one changes once both are read. */
export type ComparedChange =
  | { readonly kind: "reading" }
  | { readonly kind: "failed"; readonly retry: () => void }
  | { readonly kind: "read"; readonly change: VersionChange };

/**
 * The comparison of two versions of one skill, each read by itself so the
 * review knows when the change is on screen. `beforeVersion` is null where
 * there is nothing before (the first version, or a new skill's empty Now);
 * `afterVersion` is null where nothing is in use here now (Activity's Now of
 * a removed skill), which reads as a removal.
 */
export function useComparedChange(input: {
  readonly environmentId: string;
  readonly skillId: string;
  readonly beforeVersion: string | null;
  readonly afterVersion: string | null;
  readonly keepPlaces: boolean;
  /**
   * A team's or a person's own copy of a built-in. A version of it that
   * changes the text too moves it nowhere: a change overrides Traycer's text
   * only where it applies, and every other agent keeps Traycer's own, so
   * neither a change made for some agents nor its undoing takes the
   * built-in from anyone.
   */
  readonly builtInCopy: boolean;
}): ComparedChange {
  const before = useSkillVersionQuery(
    input.environmentId,
    input.skillId,
    input.beforeVersion,
  );
  const after = useSkillVersionQuery(
    input.environmentId,
    input.skillId,
    input.afterVersion,
  );
  if (before.isError || after.isError)
    return {
      kind: "failed",
      retry: () => {
        if (before.isError) void before.refetch();
        if (after.isError) void after.refetch();
      },
    };
  if (
    (input.afterVersion !== null && after.data === undefined) ||
    (input.beforeVersion !== null && before.data === undefined)
  )
    return { kind: "reading" };
  return {
    kind: "read",
    change: changeBetween(
      before.data ?? null,
      after.data ?? null,
      input.keepPlaces,
      input.builtInCopy,
    ),
  };
}

function changeBetween(
  before: SkillVersion | null,
  after: SkillVersion | null,
  keepPlaces: boolean,
  builtInCopy: boolean,
): VersionChange {
  const live = before === null || before.gone ? null : before;
  const liveAfter = after === null || after.gone ? null : after;
  const kept =
    live !== null && liveAfter !== null ? { from: live, to: liveAfter } : null;
  const files = changedSkillFiles(before, after);
  return {
    files,
    entryFile:
      liveAfter === null
        ? null
        : {
            path: SKILL_ENTRY_FILE,
            before: entryFileSide(before),
            after: entryFileSide(liveAfter),
          },
    gone: liveAfter === null,
    removes: live !== null && liveAfter === null,
    renamedTo:
      kept !== null && kept.from.name !== kept.to.name ? kept.to.name : null,
    moved: placesMoved(kept, keepPlaces || (builtInCopy && files.length > 0)),
    restores: before !== null && before.gone && liveAfter !== null,
  };
}

/** Where a skill kept live applied and applies, unless its places are not compared. */
function placesMoved(
  kept: { readonly from: SkillVersion; readonly to: SkillVersion } | null,
  placesIgnored: boolean,
): VersionChange["moved"] {
  return !placesIgnored &&
    kept !== null &&
    !samePlaces(kept.from.places, kept.to.places)
    ? { from: kept.from.places, to: kept.to.places }
    : null;
}

function entryFileSide(version: SkillVersion | null): SkillFileRef | null {
  if (version === null || version.gone) return null;
  const file = version.files.find((each) => each.path === SKILL_ENTRY_FILE);
  return file === undefined
    ? null
    : { version: version.version, sha256: file.sha256 };
}

/** The version changes where the skill applies and no file, as "Applies to" does. */
export function movesOnly(change: VersionChange): boolean {
  return change.moved !== null && change.files.length === 0;
}

function samePlaces(
  left: readonly SkillPlace[],
  right: readonly SkillPlace[],
): boolean {
  const leftKeys = new Set(left.map(placeKey));
  const rightKeys = new Set(right.map(placeKey));
  return (
    leftKeys.size === rightKeys.size &&
    [...leftKeys].every((key) => rightKeys.has(key))
  );
}

function placeKey(place: SkillPlace): string {
  switch (place.kind) {
    case "factory":
      return `factory:${place.taskId}`;
    case "bot":
      return `bot:${place.chatId}`;
    default:
      return place.kind;
  }
}

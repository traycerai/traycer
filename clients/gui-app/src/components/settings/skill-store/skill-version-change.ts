import { useEffect, useEffectEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { SKILL_ENTRY_FILE } from "@/components/settings/panels/provider-skill-markdown";
import {
  skillFileTextQueryOptions,
  skillVersionQueryOptions,
  useSkillStoreViewer,
  useSkillVersionQuery,
  type SkillFileRef,
} from "@/hooks/skill-store/use-skill-store-reads";
import type {
  SkillInUse,
  SkillPlace,
  SkillVersion,
} from "@/lib/skill-store/skill-store-answers";
import { SkillNotHereError } from "@/lib/skill-store/skill-store-call";
import { reachWords } from "@/lib/skill-store/skill-store-words";
import { REMOVES_SKILL, movesBetween, renamesTo } from "./skill-dialog-words";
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
   * with every version; null when the later version removes the skill.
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
  | {
      readonly kind: "failed";
      /** The store says that this environment does not have the later version. */
      readonly notHere: boolean;
      readonly retry: () => void;
    }
  | { readonly kind: "read"; readonly change: VersionChange };

/**
 * The comparison of two versions of one skill, each read by itself so the
 * review knows when the change is on screen. `beforeVersion` is null where
 * there is nothing before (the first version, or a new skill's empty Now).
 */
export function useComparedChange(input: {
  readonly environmentId: string;
  readonly skillId: string;
  readonly beforeVersion: string | null;
  readonly afterVersion: string;
  readonly keepPlaces: boolean;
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
  // The version before one that brought the skill here is not told here, once
  // the skill has left again. For who reads it, that one is the first.
  const beganHere =
    before.error instanceof SkillNotHereError && after.data !== undefined;
  if ((before.isError && !beganHere) || after.isError)
    return {
      kind: "failed",
      notHere: after.error instanceof SkillNotHereError,
      retry: () => {
        if (before.isError) void before.refetch();
        if (after.isError) void after.refetch();
      },
    };
  if (
    after.data === undefined ||
    (input.beforeVersion !== null && before.data === undefined && !beganHere)
  )
    return { kind: "reading" };
  return {
    kind: "read",
    change: changeBetween(
      beganHere ? null : (before.data ?? null),
      after.data,
      input.keepPlaces,
    ),
  };
}

/** A version of a skill and the shared one before it, null for the first. */
export interface ComparedVersions {
  readonly skillId: string;
  readonly beforeVersion: string | null;
  readonly version: string;
}

/**
 * Reads what is shown of each of `entries` before one is chosen, so that
 * choosing it draws it at once: both versions, then the text of the file its
 * comparison opens on, which of a first version is its `SKILL.md`. It waits for
 * nothing and tells of no failure: a read that failed is asked again when its
 * entry is chosen.
 */
export function useComparedChangesReadAhead(
  environmentId: string,
  entries: readonly ComparedVersions[],
): void {
  const viewer = useSkillStoreViewer();
  const queryClient = useQueryClient();
  const readAhead = async (entry: ComparedVersions): Promise<void> => {
    const { skillId } = entry;
    const readVersion = (version: string): Promise<SkillVersion> =>
      queryClient.ensureQueryData(
        skillVersionQueryOptions(viewer, environmentId, skillId, version),
      );
    const [before, after] = await Promise.all([
      entry.beforeVersion === null ? null : readVersion(entry.beforeVersion),
      readVersion(entry.version),
    ]);
    const change = changeBetween(before, after, false);
    const opensOn =
      before === null
        ? change.entryFile
        : (change.files.at(0) ?? change.entryFile);
    await Promise.all(
      [opensOn?.before, opensOn?.after].flatMap((file) =>
        file === null || file === undefined
          ? []
          : [
              queryClient.ensureQueryData(
                skillFileTextQueryOptions(viewer, environmentId, skillId, file),
              ),
            ],
      ),
    );
  };
  const versions = JSON.stringify(
    entries.map(({ skillId, beforeVersion, version }) => [
      skillId,
      beforeVersion,
      version,
    ]),
  );
  const readEach = useEffectEvent(() => {
    if (viewer.auth === null) return;
    for (const entry of entries) readAhead(entry).catch(() => undefined);
  });
  useEffect(() => {
    readEach();
  }, [environmentId, versions]);
}

function changeBetween(
  before: SkillVersion | null,
  after: SkillVersion,
  keepPlaces: boolean,
): VersionChange {
  const live = before === null || before.gone ? null : before;
  const liveAfter = after.gone ? null : after;
  const kept =
    live !== null && liveAfter !== null ? { from: live, to: liveAfter } : null;
  return {
    files: changedSkillFiles(before, after),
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
    moved: placesMoved(kept, keepPlaces),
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

/** The version changes where the skill applies and no file, as "Who gets it" does. */
export function movesOnly(change: VersionChange): boolean {
  return change.moved !== null && change.files.length === 0;
}

/**
 * What a version does besides its files: a removal, or a new name or new
 * places. Null when it does neither, or when there is no live version before
 * it to compare with. A move with a side holding no place the person may see
 * here goes unsaid, as its chips leave that side out.
 */
export function shiftLine(
  change: VersionChange,
  environment: string,
): string | null {
  if (change.removes) return REMOVES_SKILL;
  const from = change.moved === null ? null : nonEmptyPlaces(change.moved.from);
  const to = change.moved === null ? null : nonEmptyPlaces(change.moved.to);
  const sentences = [
    change.renamedTo === null ? null : renamesTo(change.renamedTo),
    from === null || to === null
      ? null
      : movesBetween(
          reachWords(from, environment).text,
          reachWords(to, environment).text,
        ),
  ].filter((sentence) => sentence !== null);
  return sentences.length === 0 ? null : sentences.join(" ");
}

export function nonEmptyPlaces(
  places: readonly SkillPlace[],
): SkillInUse["places"] | null {
  const first = places.at(0);
  return first === undefined ? null : [first, ...places.slice(1)];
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

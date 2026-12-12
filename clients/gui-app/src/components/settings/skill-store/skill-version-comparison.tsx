import { useEffect, useEffectEvent, useState, type ReactNode } from "react";
import { useConfigurationIsPersonal } from "@/components/settings/environment/configuration-source";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  useComparedVersions,
  useSkillFileTextQuery,
  type ComparedVersions,
} from "@/hooks/skill-store/use-skill-store-reads";
import type {
  ListedSkill,
  SkillPlace,
  SkillVersion,
} from "@/lib/skill-store/skill-store-answers";
import { placeWords } from "@/lib/skill-store/skill-store-words";
import {
  NO_CHANGES,
  NO_FILE_CHANGES,
  NO_PREVIEW,
  REMOVES_SKILL,
  movesBetween,
  renamesTo,
  type DiffHeadings,
} from "./skill-dialog-words";
import { changedSkillFiles, type ChangedSkillFile } from "./skill-files";
import { SkillTextDiff } from "./skill-text-diff";

/**
 * What a version changes against the one before it, worked out once for the
 * comparison and for what a review says beside it.
 */
export interface VersionChange {
  /** The files that differ, by fingerprint. */
  readonly files: readonly ChangedSkillFile[];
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
  | Exclude<ComparedVersions, { readonly kind: "read" }>
  | { readonly kind: "read"; readonly change: VersionChange };

/**
 * The comparison of two versions of one skill. `beforeVersion` is null where
 * there is nothing before (the first version, or a new skill's empty Now).
 */
export function useComparedChange(
  environmentId: string,
  skillId: string,
  beforeVersion: string | null,
  afterVersion: string,
): ComparedChange {
  const versions = useComparedVersions(
    environmentId,
    skillId,
    beforeVersion,
    afterVersion,
  );
  if (versions.kind !== "read") return versions;
  return {
    kind: "read",
    change: changeBetween(versions.before, versions.after),
  };
}

function changeBetween(
  before: SkillVersion | null,
  after: SkillVersion,
): VersionChange {
  const live = before === null || before.gone ? null : before;
  const kept = live !== null && !after.gone ? live : null;
  return {
    files: changedSkillFiles(before, after),
    removes: live !== null && after.gone,
    renamedTo: kept !== null && kept.name !== after.name ? after.name : null,
    moved:
      kept !== null && !samePlaces(kept.places, after.places)
        ? { from: kept.places, to: after.places }
        : null,
    restores: before !== null && before.gone && !after.gone,
  };
}

/** The version changes where the skill applies and no file, as a widening does. */
export function movesOnly(change: VersionChange): boolean {
  return change.moved !== null && change.files.length === 0;
}

/**
 * Two versions of one skill side by side, as History and the review of a
 * change show them: what the later one does besides its files, and the files
 * that differ, one at a time.
 */
export function SkillVersionComparison(props: {
  readonly environmentId: string;
  readonly skill: ListedSkill;
  readonly compared: ComparedChange;
  readonly headings: DiffHeadings;
  readonly readFailed: string;
  /** Beside the file switcher: History's "Restore this version", or null. */
  readonly action: ReactNode;
  /**
   * Told once the change is on screen: the shown file's diff drawn, its
   * no-preview line, or, with no file changed, the lines that say what did.
   */
  readonly onDrawn: (() => void) | undefined;
}): ReactNode {
  const { compared } = props;
  if (compared.kind === "failed")
    return (
      <TeamReadFailed message={props.readFailed} onRetry={compared.retry} />
    );
  if (compared.kind === "reading") return <MutedAgentSpinner />;
  return (
    <ReadComparison
      environmentId={props.environmentId}
      skill={props.skill}
      change={compared.change}
      headings={props.headings}
      readFailed={props.readFailed}
      action={props.action}
      onDrawn={props.onDrawn}
    />
  );
}

/** Tells `onDrawn` once `drawn` holds. */
function useReportDrawn(
  onDrawn: (() => void) | undefined,
  drawn: boolean,
): void {
  const report = useEffectEvent(() => onDrawn?.());
  useEffect(() => {
    if (drawn) report();
  }, [drawn]);
}

function ReadComparison(props: {
  readonly environmentId: string;
  readonly skill: ListedSkill;
  readonly change: VersionChange;
  readonly headings: DiffHeadings;
  readonly readFailed: string;
  readonly action: ReactNode;
  readonly onDrawn: (() => void) | undefined;
}): ReactNode {
  const personal = useConfigurationIsPersonal();
  const [chosenPath, setChosenPath] = useState<string | null>(null);
  const changed = props.change.files;
  const chosen =
    changed.find((file) => file.path === chosenPath) ?? changed.at(0);
  useReportDrawn(props.onDrawn, chosen === undefined);
  const shift = shiftLine(
    props.change,
    (place) => placeWords(place, props.skill.owner, personal).text,
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      {chosen === undefined && props.action === null ? null : (
        <div className="flex shrink-0 items-start gap-3">
          <div className="min-w-0 flex-1">
            {chosen === undefined ? null : (
              <SkillFileSwitcher
                paths={changed.map((file) => file.path)}
                chosen={chosen.path}
                onChoose={setChosenPath}
              />
            )}
          </div>
          {props.action}
        </div>
      )}
      {shift === null ? null : (
        <p className="shrink-0 text-muted-foreground">{shift}</p>
      )}
      {chosen === undefined && shift === null ? (
        <p className="text-muted-foreground">{NO_CHANGES}</p>
      ) : null}
      {movesOnly(props.change) ? (
        <p className="rounded-md border border-border/60 py-6 text-center text-ui-xs text-muted-foreground">
          {NO_FILE_CHANGES}
        </p>
      ) : null}
      {chosen === undefined ? null : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <ChangedFileDiff
            key={chosen.path}
            environmentId={props.environmentId}
            skillId={props.skill.skillId}
            file={chosen}
            headings={props.headings}
            readFailed={props.readFailed}
            onDrawn={props.onDrawn}
          />
        </div>
      )}
    </div>
  );
}

/** One changed file shown alone; several, as a row of choices that wraps and scrolls on its own. */
function SkillFileSwitcher(props: {
  readonly paths: readonly string[];
  readonly chosen: string;
  readonly onChoose: (path: string) => void;
}): ReactNode {
  if (props.paths.length === 1) {
    return (
      <p className="truncate py-1 font-mono text-ui-xs text-muted-foreground">
        {props.chosen}
      </p>
    );
  }
  return (
    <div className="flex max-h-[20dvh] flex-wrap gap-1 overflow-y-auto">
      {props.paths.map((path) => (
        <Button
          key={path}
          type="button"
          variant="outline"
          size="xs"
          className="max-w-full"
          aria-pressed={path === props.chosen}
          onClick={() => props.onChoose(path)}
        >
          <span className="min-w-0 truncate font-mono">{path}</span>
        </Button>
      ))}
    </div>
  );
}

/** A file's two sides, each read by its fingerprint; a side the file does not exist on is empty. */
function ChangedFileDiff(props: {
  readonly environmentId: string;
  readonly skillId: string;
  readonly file: ChangedSkillFile;
  readonly headings: DiffHeadings;
  readonly readFailed: string;
  readonly onDrawn: (() => void) | undefined;
}): ReactNode {
  const before = useSkillFileTextQuery(
    props.environmentId,
    props.skillId,
    props.file.before,
  );
  const after = useSkillFileTextQuery(
    props.environmentId,
    props.skillId,
    props.file.after,
  );
  if (before.isError || after.isError) {
    return (
      <TeamReadFailed
        message={props.readFailed}
        onRetry={() => {
          if (before.isError) void before.refetch();
          if (after.isError) void after.refetch();
        }}
      />
    );
  }
  const beforeText = props.file.before === null ? "" : before.data;
  const afterText = props.file.after === null ? "" : after.data;
  if (beforeText === undefined || afterText === undefined) {
    return <MutedAgentSpinner />;
  }
  if (beforeText === null || afterText === null) {
    return <NoPreview onDrawn={props.onDrawn} />;
  }
  return (
    <SkillTextDiff
      path={props.file.path}
      before={beforeText}
      after={afterText}
      headings={props.headings}
      cacheScope={`skill-store:${props.file.before?.sha256 ?? "none"}:${props.file.after?.sha256 ?? "none"}`}
      onDrawn={props.onDrawn}
    />
  );
}

/** A file that is not text: this line is all there is to draw. */
function NoPreview(props: {
  readonly onDrawn: (() => void) | undefined;
}): ReactNode {
  useReportDrawn(props.onDrawn, true);
  return <p className="text-muted-foreground">{NO_PREVIEW}</p>;
}

/**
 * What a version does besides its files: a removal, or a new name or new
 * places. Null when it does neither, or when there is no live version before
 * it to compare with.
 */
function shiftLine(
  change: VersionChange,
  placeText: (place: SkillPlace) => string,
): string | null {
  if (change.removes) return REMOVES_SKILL;
  const sentences = [
    change.renamedTo === null ? null : renamesTo(change.renamedTo),
    change.moved === null
      ? null
      : movesBetween(
          change.moved.from.map(placeText),
          change.moved.to.map(placeText),
        ),
  ].filter((sentence) => sentence !== null);
  return sentences.length === 0 ? null : sentences.join(" ");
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

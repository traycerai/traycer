import { useState, type ReactNode } from "react";
import { useConfigurationIsPersonal } from "@/components/settings/environment/configuration-source";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  useSkillFileTextQuery,
  useSkillVersionQuery,
} from "@/hooks/skill-store/use-skill-store-reads";
import type {
  ListedSkill,
  SkillPlace,
  SkillVersion,
} from "@/lib/skill-store/skill-store-answers";
import { placeWords } from "@/lib/skill-store/skill-store-words";
import {
  NO_CHANGES,
  NO_PREVIEW,
  versionShiftLine,
  type DiffHeadings,
  type VersionShift,
} from "./skill-dialog-words";
import {
  changedSkillFiles,
  type ChangedSkillFile,
  type VersionFiles,
} from "./skill-files";
import { SkillTextDiff } from "./skill-text-diff";

/**
 * Two versions of one skill side by side, as History and the review of a
 * change show them: what the later one does besides its files, and the files
 * that differ, one at a time. `beforeVersion` is null where there is nothing
 * before (the first version, or a new skill's empty Now).
 */
export function SkillVersionComparison(props: {
  readonly environmentId: string;
  readonly skill: ListedSkill;
  readonly beforeVersion: string | null;
  readonly afterVersion: string;
  readonly headings: DiffHeadings;
  readonly readFailed: string;
  /** Beside the file switcher: History's "Restore this version", or null. */
  readonly action: ReactNode;
}): ReactNode {
  const before = useSkillVersionQuery(
    props.environmentId,
    props.skill.skillId,
    props.beforeVersion,
  );
  const after = useSkillVersionQuery(
    props.environmentId,
    props.skill.skillId,
    props.afterVersion,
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
  if (
    after.data === undefined ||
    (props.beforeVersion !== null && before.data === undefined)
  ) {
    return <MutedAgentSpinner />;
  }
  return (
    <LoadedComparison
      environmentId={props.environmentId}
      skill={props.skill}
      before={before.data ?? null}
      after={after.data}
      headings={props.headings}
      readFailed={props.readFailed}
      action={props.action}
    />
  );
}

function LoadedComparison(props: {
  readonly environmentId: string;
  readonly skill: ListedSkill;
  readonly before: SkillVersion | null;
  readonly after: SkillVersion;
  readonly headings: DiffHeadings;
  readonly readFailed: string;
  readonly action: ReactNode;
}): ReactNode {
  const personal = useConfigurationIsPersonal();
  const [chosenPath, setChosenPath] = useState<string | null>(null);
  const changed = changedSkillFiles(
    props.before === null ? null : filesDrawn(props.before),
    filesDrawn(props.after),
  );
  const chosen =
    changed.find((file) => file.path === chosenPath) ?? changed.at(0);
  const shift = versionShift(props.before, props.after, (place) =>
    placeWords(place, props.skill.owner, personal),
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
        <p className="shrink-0 text-muted-foreground">
          {versionShiftLine(shift)}
        </p>
      )}
      {chosen === undefined && shift === null ? (
        <p className="text-muted-foreground">{NO_CHANGES}</p>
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
    return <p className="text-muted-foreground">{NO_PREVIEW}</p>;
  }
  return (
    <SkillTextDiff
      path={props.file.path}
      before={beforeText}
      after={afterText}
      headings={props.headings}
      cacheScope={`skill-store:${props.file.before?.sha256 ?? "none"}:${props.file.after?.sha256 ?? "none"}`}
    />
  );
}

/** A removed skill's version may still list files; it is drawn as having none. */
function filesDrawn(version: SkillVersion): VersionFiles {
  return { version: version.version, files: version.gone ? [] : version.files };
}

/**
 * What a version does besides its files, against the one before it: a removal,
 * or a new name or new places. Null when it does neither, or when there is no
 * live version before it to compare with.
 */
function versionShift(
  before: SkillVersion | null,
  after: SkillVersion,
  wordsFor: (place: SkillPlace) => { readonly text: string },
): VersionShift | null {
  if (before === null || before.gone) return null;
  if (after.gone) return { kind: "removes" };
  const renamedTo = after.name === before.name ? null : after.name;
  const moved = samePlaces(before.places, after.places)
    ? null
    : {
        from: before.places.map((place) => wordsFor(place).text),
        to: after.places.map((place) => wordsFor(place).text),
      };
  if (renamedTo === null && moved === null) return null;
  return { kind: "reshapes", renamedTo, moved };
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

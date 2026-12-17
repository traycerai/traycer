import { useEffect, useEffectEvent, useState, type ReactNode } from "react";
import { useConfigurationIsPersonal } from "@/components/settings/environment/configuration-source";
import { SKILL_ENTRY_FILE } from "@/components/settings/panels/provider-skill-markdown";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useSkillFileTextQuery } from "@/hooks/skill-store/use-skill-store-reads";
import type {
  SkillOwner,
  SkillPlace,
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
import type { ChangedSkillFile } from "./skill-files";
import { SkillTextDiff } from "./skill-text-diff";
import {
  movesOnly,
  type ComparedChange,
  type VersionChange,
} from "./skill-version-change";

/**
 * Two versions of one skill side by side, as History and the review of a
 * change show them: what the later one does besides its files, and the files
 * that differ, one at a time.
 */
export function SkillVersionComparison(props: {
  readonly environmentId: string;
  readonly skillId: string;
  /** Whose the skill is: a team's Everywhere skill goes by its team's name on a person's page. */
  readonly owner: SkillOwner;
  readonly compared: ComparedChange;
  readonly headings: DiffHeadings;
  readonly readFailed: string;
  /** Beside the file switcher: History's "Restore this version", or null. */
  readonly action: ReactNode;
  /**
   * History's: `SKILL.md` is offered first with every version, changed or
   * not, and drawn whole, so its front matter always shows. A review offers
   * only the files the change makes, each around its changed lines.
   */
  readonly entryFileWhole: boolean;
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
      skillId={props.skillId}
      owner={props.owner}
      change={compared.change}
      headings={props.headings}
      readFailed={props.readFailed}
      action={props.action}
      entryFileWhole={props.entryFileWhole}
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
  readonly skillId: string;
  readonly owner: SkillOwner;
  readonly change: VersionChange;
  readonly headings: DiffHeadings;
  readonly readFailed: string;
  readonly action: ReactNode;
  readonly entryFileWhole: boolean;
  readonly onDrawn: (() => void) | undefined;
}): ReactNode {
  const personal = useConfigurationIsPersonal();
  const [chosenPath, setChosenPath] = useState<string | null>(null);
  const changed = props.change.files;
  const offered = props.entryFileWhole ? withEntryFile(props.change) : changed;
  const chosen =
    offered.find((file) => file.path === chosenPath) ?? offered.at(0);
  const chosenWhole = props.entryFileWhole && chosen?.path === SKILL_ENTRY_FILE;
  useReportDrawn(props.onDrawn, chosen === undefined);
  const shift = shiftLine(
    props.change,
    (place) => placeWords(place, props.owner, personal).text,
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      {chosen === undefined && props.action === null ? null : (
        <div className="flex shrink-0 items-start gap-3">
          <div className="min-w-0 flex-1">
            {chosen === undefined ? null : (
              <SkillFileSwitcher
                paths={offered.map((file) => file.path)}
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
      {changed.length === 0 && shift === null ? (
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
            skillId={props.skillId}
            file={chosen}
            headings={props.headings}
            whole={chosenWhole}
            readFailed={props.readFailed}
            onDrawn={props.onDrawn}
          />
        </div>
      )}
    </div>
  );
}

/** `SKILL.md`, changed or not, then the other files the version changed. */
function withEntryFile(change: VersionChange): readonly ChangedSkillFile[] {
  if (change.entryFile === null) return change.files;
  return [
    change.entryFile,
    ...change.files.filter((file) => file.path !== SKILL_ENTRY_FILE),
  ];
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
  readonly whole: boolean;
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
      whole={props.whole}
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

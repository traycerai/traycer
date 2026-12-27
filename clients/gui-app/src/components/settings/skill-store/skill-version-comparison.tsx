import { useState, type ReactNode } from "react";
import { ArrowRight } from "lucide-react";
import { GitStatusBadge } from "@/components/epic-canvas/git-diff/git-status-badge";
import { SKILL_ENTRY_FILE } from "@/components/settings/panels/provider-skill-markdown";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  useSkillFileTextQuery,
  type SkillFileRef,
} from "@/hooks/skill-store/use-skill-store-reads";
import { statusBadgeStyle } from "@/lib/git/status-icon";
import { cn } from "@/lib/utils";
import type {
  SkillOwner,
  SkillPlace,
} from "@/lib/skill-store/skill-store-answers";
import { ownerEnvironmentName } from "@/lib/skill-store/skill-store-words";
import {
  NO_CHANGES,
  NO_FILE_CHANGES,
  NO_PREVIEW,
  type DiffHeadings,
} from "./skill-dialog-words";
import type { ChangedSkillFile } from "./skill-files";
import { SkillFileText, SkillFilesTab } from "./skill-files-tab";
import { SkillPlaceChip } from "./skill-place-chip";
import { SkillTextDiff } from "./skill-text-diff";
import {
  movesOnly,
  nonEmptyPlaces,
  shiftLine,
  type ComparedChange,
  type VersionChange,
} from "./skill-version-change";
import { useReportSettled, type OnSettled } from "./use-report-settled";
import { useWholeSkill } from "./use-whole-skill";

/** The skill compared: which one, and whose, for the words its places are said in. */
interface ComparedSkill {
  readonly skillId: string;
  readonly owner: SkillOwner;
}

/**
 * Two versions of one skill side by side, as History, the review of a change
 * and a row of Activity show them: what the later one does besides its files,
 * and the files that differ, one at a time. A review says a move to other
 * places in a sentence, over the whole skill where no file changes, since
 * whoever approves it may never have read it. `movedAs: "chips"` draws the old
 * and new place chips. Null says nothing besides the files: History says it on
 * top of the comparison.
 */
export function SkillVersionComparison(props: {
  readonly environmentId: string;
  readonly skill: ComparedSkill;
  readonly compared: ComparedChange;
  readonly headings: DiffHeadings;
  readonly movedAs: "sentence" | "chips" | null;
  /** It stands among other things, not in a window of its own, so a skill shown whole gets a frame. */
  readonly framed: boolean;
  readonly readFailed: string;
  /** Beside the file switcher: History's "Restore this version", or null. */
  readonly action: ReactNode;
  /**
   * History's: `SKILL.md` is offered first with every version, changed or
   * not, and drawn whole, so its front matter always shows. The files that
   * changed carry their mark there, and the first of them is the one shown. A
   * review offers only the files the change makes, each around its changed
   * lines.
   */
  readonly entryFileWhole: boolean;
  /**
   * Told once the change is on screen: the shown file's diff drawn, its
   * no-preview line, or, with no file changed, the lines that say what did. Or
   * that it could not be read, which the comparison says in its place.
   */
  readonly onSettled: OnSettled;
}): ReactNode {
  const { compared } = props;
  useReportSettled(
    props.onSettled,
    compared.kind === "failed" ? "failed" : null,
  );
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
      movedAs={props.movedAs}
      framed={props.framed}
      readFailed={props.readFailed}
      action={props.action}
      entryFileWhole={props.entryFileWhole}
      onSettled={props.onSettled}
    />
  );
}

function ReadComparison(props: {
  readonly environmentId: string;
  readonly skill: ComparedSkill;
  readonly change: VersionChange;
  readonly headings: DiffHeadings;
  readonly movedAs: "sentence" | "chips" | null;
  readonly framed: boolean;
  readonly readFailed: string;
  readonly action: ReactNode;
  readonly entryFileWhole: boolean;
  readonly onSettled: OnSettled;
}): ReactNode {
  const [chosenPath, setChosenPath] = useState<string | null>(null);
  const offered = props.entryFileWhole
    ? withEntryFile(props.change)
    : props.change.files;
  const chosen =
    offered.find((file) => file.path === chosenPath) ??
    props.change.files.at(0) ??
    offered.at(0);
  const chosenWhole = props.entryFileWhole && chosen?.path === SKILL_ENTRY_FILE;
  const moved = shownWhole(props.change, props.movedAs);
  useReportSettled(
    props.onSettled,
    chosen === undefined && moved === null ? "drawn" : null,
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      {chosen === undefined && props.action === null ? null : (
        // On a phone the files take the whole width where they need it, and the
        // action goes under them.
        <div className="flex shrink-0 flex-wrap items-start gap-x-3 gap-y-2 sm:flex-nowrap">
          <div className="max-w-full min-w-0 grow sm:flex-1">
            {chosen === undefined ? null : (
              <SkillFileSwitcher
                files={offered}
                marksChanged={props.entryFileWhole}
                chosen={chosen.path}
                onChoose={setChosenPath}
              />
            )}
          </div>
          {props.action}
        </div>
      )}
      {props.movedAs === null ? null : (
        <BesidesFiles
          change={props.change}
          movedAs={props.movedAs}
          owner={props.skill.owner}
        />
      )}
      {moved === null ? null : (
        <MovedSkill
          environmentId={props.environmentId}
          skillId={props.skill.skillId}
          version={moved.version}
          framed={props.framed}
          onSettled={props.onSettled}
        />
      )}
      {chosen === undefined ? null : (
        <div
          role="region"
          aria-label={chosen.path}
          // What the diff is drawn with keeps the browser from making it a stop
          // by itself, and the keyboard could not scroll it.
          // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
          tabIndex={0}
          className="min-h-0 flex-1 overflow-y-auto rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          <ChosenFile
            key={chosen.path}
            environmentId={props.environmentId}
            skillId={props.skill.skillId}
            file={chosen}
            headings={props.headings}
            whole={chosenWhole}
            readFailed={props.readFailed}
            onSettled={props.onSettled}
          />
        </div>
      )}
    </div>
  );
}

/** The version that a review shows whole: it only gives the skill other places. */
function shownWhole(
  change: VersionChange,
  movedAs: "sentence" | "chips" | null,
): SkillFileRef | null {
  if (movedAs !== "sentence" || !movesOnly(change)) return null;
  return change.entryFile?.after ?? null;
}

/** The files of a skill that only gets other places. */
function MovedSkill(props: {
  readonly environmentId: string;
  readonly skillId: string;
  readonly version: string;
  readonly framed: boolean;
  readonly onSettled: OnSettled;
}): ReactNode {
  const { environmentId, skillId } = props;
  const { version, loading, shown } = useWholeSkill(
    environmentId,
    skillId,
    props.version,
  );
  const settled = shown ? "drawn" : "failed";
  useReportSettled(props.onSettled, loading ? null : settled);
  return (
    <div
      className={cn(
        "flex min-h-0 flex-1 flex-col border-border/60",
        // To the window's edges, as a new skill's files stand in its review.
        props.framed
          ? "overflow-hidden rounded-md border"
          : "-mx-5 -mb-4 border-t",
      )}
    >
      <SkillFilesTab
        environmentId={environmentId}
        skillId={skillId}
        version={version}
        renderText={null}
        drafted={[]}
      />
    </div>
  );
}

/**
 * What the later version does besides its files: a move, as chips or a
 * sentence, a rename or a removal; that nothing changed; or, for a move alone
 * whose files are not shown, that none did.
 */
function BesidesFiles(props: {
  readonly change: VersionChange;
  readonly movedAs: "sentence" | "chips";
  readonly owner: SkillOwner;
}): ReactNode {
  const { change } = props;
  const movedChips = props.movedAs === "chips" ? change.moved : null;
  const shift = shiftLine(
    movedChips === null ? change : { ...change, moved: null },
    ownerEnvironmentName(props.owner),
  );
  return (
    <>
      {movedChips === null ? null : (
        <MovedChips
          from={movedChips.from}
          to={movedChips.to}
          owner={props.owner}
        />
      )}
      {shift === null ? null : (
        <p className="shrink-0 text-muted-foreground">{shift}</p>
      )}
      {change.files.length === 0 && shift === null && movedChips === null ? (
        <p className="text-muted-foreground">{NO_CHANGES}</p>
      ) : null}
      {movesOnly(change) && props.movedAs === "chips" ? (
        <p className="rounded-md border border-border/60 py-6 text-center text-ui-xs text-muted-foreground">
          {NO_FILE_CHANGES}
        </p>
      ) : null}
    </>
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

/**
 * Where the skill applied, then where it applies now, as its chip says each.
 * A side with no place the person may see here is left out, with the arrow
 * between them, so no arrow points from or to nothing.
 */
export function MovedChips(props: {
  readonly from: readonly SkillPlace[];
  readonly to: readonly SkillPlace[];
  readonly owner: SkillOwner;
}): ReactNode {
  const from = nonEmptyPlaces(props.from);
  const to = nonEmptyPlaces(props.to);
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-1.5">
      {from === null ? null : (
        <SkillPlaceChip places={from} owner={props.owner} />
      )}
      {from === null || to === null ? null : (
        <>
          <ArrowRight
            className="size-3.5 shrink-0 text-muted-foreground"
            aria-hidden
          />
          <span className="sr-only">to</span>
        </>
      )}
      {to === null ? null : <SkillPlaceChip places={to} owner={props.owner} />}
    </div>
  );
}

/** One changed file shown alone; several, as a row of choices that wraps and scrolls on its own. */
function SkillFileSwitcher(props: {
  readonly files: readonly ChangedSkillFile[];
  /** Not every file offered changed, so those that did say so. */
  readonly marksChanged: boolean;
  readonly chosen: string;
  readonly onChoose: (path: string) => void;
}): ReactNode {
  if (props.files.length === 1) {
    return (
      <p className="truncate py-1 font-mono text-ui-xs text-muted-foreground">
        {props.chosen}
      </p>
    );
  }
  return (
    <div className="flex max-h-[20dvh] flex-wrap gap-1 overflow-y-auto">
      {props.files.map((file) => (
        <Button
          key={file.path}
          type="button"
          variant="outline"
          size="xs"
          className="max-w-full"
          aria-pressed={file.path === props.chosen}
          onClick={() => props.onChoose(file.path)}
        >
          {props.marksChanged ? <ChangedFileMark file={file} /> : null}
          <span className="min-w-0 truncate font-mono">{file.path}</span>
        </Button>
      ))}
    </div>
  );
}

/** Git's own mark of what happened to the file; none for one that is the same on both sides. */
function ChangedFileMark(props: {
  readonly file: ChangedSkillFile;
}): ReactNode {
  const { before, after } = props.file;
  if (sameOnBothSides(props.file) !== null) return null;
  const changed = after === null ? "deleted" : "modified";
  return (
    <GitStatusBadge
      {...statusBadgeStyle(before === null ? "added" : changed)}
      withTooltip={false}
    />
  );
}

/** The file as both sides have it; null for one that changed. */
function sameOnBothSides({
  before,
  after,
}: ChangedSkillFile): SkillFileRef | null {
  return before?.sha256 === after?.sha256 ? after : null;
}

interface ChosenFileProps {
  readonly environmentId: string;
  readonly skillId: string;
  readonly file: ChangedSkillFile;
  readonly headings: DiffHeadings;
  readonly whole: boolean;
  readonly readFailed: string;
  readonly onSettled: OnSettled;
}

/** Two sides of a file that changed; the text once of one that did not, which only History offers. */
function ChosenFile(props: ChosenFileProps): ReactNode {
  const { path } = props.file;
  const unchanged = sameOnBothSides(props.file);
  if (unchanged === null) return <ChangedFileDiff {...props} />;
  return (
    <SkillFileText
      environmentId={props.environmentId}
      skillId={props.skillId}
      version={unchanged.version}
      file={{ path, sha256: unchanged.sha256 }}
      drafted={false}
      renderText={null}
    />
  );
}

/** A file's two sides, each read by its fingerprint; a side the file does not exist on is empty. */
function ChangedFileDiff(props: ChosenFileProps): ReactNode {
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
  const failed = before.isError || after.isError;
  useReportSettled(props.onSettled, failed ? "failed" : null);
  if (failed) {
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
    return <NoPreview onSettled={props.onSettled} />;
  }
  return (
    <SkillTextDiff
      path={props.file.path}
      before={beforeText}
      after={afterText}
      headings={props.headings}
      whole={props.whole}
      cacheScope={`skill-store:${props.file.before?.sha256 ?? "none"}:${props.file.after?.sha256 ?? "none"}`}
      onDrawn={() => props.onSettled?.("drawn")}
    />
  );
}

/** A file that is not text: this line is all there is to draw. */
function NoPreview(props: { readonly onSettled: OnSettled }): ReactNode {
  useReportSettled(props.onSettled, "drawn");
  return <p className="text-muted-foreground">{NO_PREVIEW}</p>;
}

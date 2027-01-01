import { useMemo, useState } from "react";
import { DiffLineDeltas } from "@/components/chat/diff-line-deltas";
import { OpenFullTextDiffControl } from "@/components/chat/segments/open-full-diff-control";
import {
  DiffContentFrame,
  DiffContentPrimitive,
} from "@/components/diff/diff-content-primitive";
import { MaterialFileIcon } from "@/components/material-file-icon";
import { Button } from "@/components/ui/button";
import { useDiffViewerPreferences } from "@/hooks/ui/use-diff-viewer-preferences";
import { useIsNarrowWindow } from "@/hooks/ui/use-narrow-window";
import { buildSnapshotUnifiedPatch } from "@/lib/diff/snapshot-diff-patch";
import {
  type DiffLineCounts,
  diffLineCountsFromContents,
} from "@/lib/file-change-diff-hunks";
import type { SandboxSetupVersion } from "./sandbox-setup-account";
import {
  sandboxSetupScriptFile,
  sandboxSetupVersionName,
} from "./sandbox-setup-card-model";
import { SandboxSetupCardRow } from "./sandbox-setup-card-row";

const scriptTitle = "Setup script";

/**
 * The script, uncut, against the one it was written from or against the
 * previous version's.
 */
export function SandboxSetupScriptRow(props: {
  readonly version: SandboxSetupVersion;
}) {
  const { version } = props;
  const [open, setOpen] = useState(false);
  const { ignoreWhitespace } = useDiffViewerPreferences();
  const filePath = sandboxSetupScriptFile(version.os);
  const [chosen, setChosen] = useState<ScriptComparison>("saved");
  const { previousScript } = version;
  const against = previousScript === undefined ? "saved" : chosen;
  const before =
    (against === "saved" ? version.baseScript : previousScript) ?? "";
  // Each comparison is a diff of its own to the viewer and to its tab.
  const diffId = `setup-script:${version.versionId}${against === "saved" ? "" : ":previous"}`;
  const after = version.content.script;
  const changed = before !== after;
  const counts = changed
    ? diffLineCountsFromContents(before, after, ignoreWhitespace)
    : null;
  const mac = version.os === "macos";
  return (
    <SandboxSetupCardRow
      label="Script"
      stacked={mac}
      value={
        mac ? (
          macScriptSummary(version, against, counts)
        ) : (
          <span className="flex min-w-0 items-center gap-2">
            <MaterialFileIcon
              filename={filePath}
              className="size-4 shrink-0 @max-md:hidden"
            />
            <span className="min-w-0 flex-1">
              <span className="@max-md:hidden">{scriptTitle}</span>
            </span>
            {counts !== null ? (
              <DiffLineDeltas
                counts={counts}
                className={undefined}
                rolling={false}
              />
            ) : (
              <span className="text-muted-foreground">No changes</span>
            )}
          </span>
        )
      }
      action={
        changed && !mac ? (
          <OpenFullTextDiffControl
            textId={diffId}
            filePath={filePath}
            beforeContent={before}
            afterContent={after}
            title={scriptTitle}
          />
        ) : null
      }
      body={
        changed || previousScript !== undefined ? (
          <>
            {previousScript === undefined ? null : (
              <ScriptComparisonSwitch
                version={version}
                value={against}
                onChange={setChosen}
              />
            )}
            {changed ? (
              <div className="@max-md:-ml-4">
                <SandboxSetupScriptDiff
                  diffId={diffId}
                  filePath={filePath}
                  before={before}
                  after={after}
                />
              </div>
            ) : null}
          </>
        ) : null
      }
      open={open}
      onOpenChange={setOpen}
      stickyHeader
    />
  );
}

type ScriptComparison = "saved" | "previous";

function savedComparison(version: SandboxSetupVersion) {
  if (version.baseScript === null) return "Whole script";
  return version.state === "approved"
    ? "Since previous setup"
    : "Since saved setup";
}

function macScriptSummary(
  version: SandboxSetupVersion,
  against: ScriptComparison,
  counts: DiffLineCounts | null,
) {
  const comparison =
    against === "saved"
      ? savedComparison(version)
      : `Since ${sandboxSetupVersionName(version.previousVersion?.versionNumber) ?? "previous version"}`;
  const changes: string[] = [];
  if (counts?.additions)
    changes.push(
      `${counts.additions} ${counts.additions === 1 ? "line" : "lines"} added`,
    );
  if (counts?.deletions)
    changes.push(
      `${counts.deletions} ${counts.deletions === 1 ? "line" : "lines"} removed`,
    );
  return [comparison, ...(changes.length ? changes : ["No changes"])].join(
    " · ",
  );
}

function ScriptComparisonSwitch(props: {
  readonly version: SandboxSetupVersion;
  readonly value: ScriptComparison;
  readonly onChange: (value: ScriptComparison) => void;
}) {
  const { version, value, onChange } = props;
  const previous = sandboxSetupVersionName(
    version.previousVersion?.versionNumber,
  );
  const saved = savedComparison(version);
  const choices = [
    { choice: "saved", label: saved },
    { choice: "previous", label: `Since ${previous ?? "previous version"}` },
  ] as const;
  return (
    <div
      role="group"
      aria-label="Compare with"
      className="flex flex-wrap items-center gap-1 pb-1.5"
    >
      {choices.map(({ choice, label }) => (
        <Button
          key={choice}
          type="button"
          size="xs"
          variant={choice === value ? "secondary" : "ghost"}
          className="@max-md:min-h-11"
          aria-pressed={choice === value}
          onClick={() => onChange(choice)}
        >
          {label}
        </Button>
      ))}
    </div>
  );
}

export function SandboxSetupScriptDiff(props: {
  /** The viewer's id of this diff, one per pair of scripts compared. */
  readonly diffId: string;
  readonly filePath: string;
  readonly before: string;
  readonly after: string;
}) {
  const { filePath, before, after } = props;
  const preferences = useDiffViewerPreferences();
  const narrow = useIsNarrowWindow();
  const lineNumbers = preferences.lineNumbers && !narrow;
  const { ignoreWhitespace } = preferences;
  const patch = useMemo(
    () =>
      buildSnapshotUnifiedPatch({
        filePath,
        beforeContent: before,
        afterContent: after,
        ignoreWhitespace,
      }),
    [after, before, filePath, ignoreWhitespace],
  );
  return (
    <DiffContentFrame
      sizing="content"
      banner={null}
      scrollContainerRef={null}
      onScroll={null}
      fileIdentity={null}
    >
      <DiffContentPrimitive
        patch={patch}
        cacheScope={props.diffId}
        mode="unified"
        wordWrap={false}
        backgrounds={preferences.backgrounds}
        lineNumbers={lineNumbers}
        indicatorStyle={preferences.indicatorStyle}
        fileHeaders={false}
        isEmptyFile={false}
      />
    </DiffContentFrame>
  );
}

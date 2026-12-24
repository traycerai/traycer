import { useMemo, useState } from "react";
import { DiffLineDeltas } from "@/components/chat/diff-line-deltas";
import { OpenFullTextDiffControl } from "@/components/chat/segments/open-full-diff-control";
import {
  DiffContentFrame,
  DiffContentPrimitive,
} from "@/components/diff/diff-content-primitive";
import { MaterialFileIcon } from "@/components/material-file-icon";
import { useDiffViewerPreferences } from "@/hooks/ui/use-diff-viewer-preferences";
import { useIsNarrowWindow } from "@/hooks/ui/use-narrow-window";
import { buildSnapshotUnifiedPatch } from "@/lib/diff/snapshot-diff-patch";
import { diffLineCountsFromContents } from "@/lib/file-change-diff-hunks";
import type { SandboxSetupVersion } from "./sandbox-setup-account";
import { sandboxSetupScriptFile } from "./sandbox-setup-card-model";
import { SandboxSetupCardRow } from "./sandbox-setup-card-row";

const scriptTitle = "Setup script";

/** The script against the one it was written from, uncut. */
export function SandboxSetupScriptRow(props: {
  readonly version: SandboxSetupVersion;
}) {
  const { version } = props;
  const [open, setOpen] = useState(false);
  const { ignoreWhitespace } = useDiffViewerPreferences();
  const filePath = sandboxSetupScriptFile(version.os);
  const before = version.baseScript ?? "";
  const after = version.content.script;
  const changed = before !== after;
  return (
    <SandboxSetupCardRow
      label="Script"
      value={
        <span className="flex min-w-0 items-center gap-2">
          <MaterialFileIcon
            filename={filePath}
            className="size-4 shrink-0 @max-md:hidden"
          />
          <span className="min-w-0 flex-1">
            <span className="@max-md:hidden">{scriptTitle}</span>
          </span>
          {changed ? (
            <DiffLineDeltas
              counts={diffLineCountsFromContents(
                before,
                after,
                ignoreWhitespace,
              )}
              className={undefined}
              rolling={false}
            />
          ) : (
            <span className="text-muted-foreground">No changes</span>
          )}
        </span>
      }
      action={
        changed ? (
          <OpenFullTextDiffControl
            textId={`setup-script:${version.versionId}`}
            filePath={filePath}
            beforeContent={before}
            afterContent={after}
            title={scriptTitle}
          />
        ) : null
      }
      body={
        changed ? (
          <ScriptDiff
            versionId={version.versionId}
            filePath={filePath}
            before={before}
            after={after}
          />
        ) : null
      }
      open={open}
      onOpenChange={setOpen}
      stickyHeader
    />
  );
}

function ScriptDiff(props: {
  readonly versionId: string;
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
    <div className="@max-md:-ml-4">
      <DiffContentFrame
        sizing="content"
        banner={null}
        scrollContainerRef={null}
        onScroll={null}
        fileIdentity={null}
      >
        <DiffContentPrimitive
          patch={patch}
          cacheScope={`setup-script:${props.versionId}`}
          mode="unified"
          wordWrap={false}
          backgrounds={preferences.backgrounds}
          lineNumbers={lineNumbers}
          indicatorStyle={preferences.indicatorStyle}
          fileHeaders={false}
          isEmptyFile={false}
        />
      </DiffContentFrame>
    </div>
  );
}

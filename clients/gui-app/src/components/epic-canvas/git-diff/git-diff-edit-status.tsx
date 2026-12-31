import type { ReactNode } from "react";
import {
  FileAutosaveStatus,
  FileStatusPill,
  type FileStatusAppearance,
} from "@/components/diff/file-autosave-status";
import type { GitDiffEditingModel } from "./git-diff-editing";

export function GitDiffEditStatusContent(props: {
  readonly editing: GitDiffEditingModel;
  readonly appearance: FileStatusAppearance;
}): ReactNode {
  const { editing } = props;
  // All tiles share the file read. A refetch must not unmount another
  // tile's conflict trigger or its open resolution menu.
  if (
    editing.loading &&
    editing.canOfferEdit &&
    !editing.active &&
    editing.state?.status !== "conflict"
  ) {
    return (
      <FileStatusPill
        label="Preparing editor"
        description="Loading the full file contents before editing starts."
        tone="active"
        busy
        appearance={props.appearance}
      />
    );
  }
  if (editing.notice !== null) {
    return (
      <FileStatusPill
        label="Editor unavailable"
        description={editing.notice}
        tone="danger"
        busy={false}
        appearance={props.appearance}
      />
    );
  }
  return (
    <>
      {editing.stale ? (
        <FileStatusPill
          label="Worktree changed"
          description="This editor keeps its pinned comparison; saving will verify the file before replacing it."
          tone="warning"
          busy={false}
          appearance={props.appearance}
        />
      ) : null}
      {editing.editAdapter.awaitsSecondClick ? (
        <FileStatusPill
          label="Text is back. Click to type."
          description="Your unsaved text is back. Click where you want to go on typing."
          tone="active"
          busy={false}
          appearance={props.appearance}
        />
      ) : null}
      <FileAutosaveStatus
        appearance={props.appearance}
        state={editing.state}
        onRetry={editing.retry}
        onKeepMine={editing.keepMine}
        onUseDisk={editing.useDisk}
      />
    </>
  );
}

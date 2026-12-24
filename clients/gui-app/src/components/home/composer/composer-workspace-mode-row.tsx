import type { ReactNode } from "react";
import { ComposerNarrowProvider } from "@/components/home/composer/composer-narrow-context";
import { useComposerNarrowObserver } from "@/components/home/composer/composer-narrow-hooks";
import { cn } from "@/lib/utils";
import { ViewEyeSlot } from "@/components/courier/view-eye-slot";

interface ComposerWorkspaceRowProps {
  /**
   * The collapsed workspace-controls cluster: Location / Mode+branch /
   * Environment chips (and any trailing chip such as context usage). The
   * caller composes the chips; this row only lays them out.
   */
  readonly workspaceControls: ReactNode;
}

interface ComposerReadonlyWorkspaceModeRowProps {
  readonly workspaceSlot: ReactNode;
}

/**
 * The narrow boundary for the controls it lays out. It renders beside
 * `ComposerShell`, not inside it, so the shell's narrow provider covers only
 * the editor and toolbar; the row measures its own width against the same
 * breakpoint and provides it to its controls.
 */
export function ComposerWorkspaceRow(props: ComposerWorkspaceRowProps) {
  const { ref: narrowRef, isNarrow } = useComposerNarrowObserver();
  return (
    <ComposerNarrowProvider isNarrow={isNarrow}>
      {/* Clipped across only: a control's touch hit area (the view eye's)
          reaches above and below the row. */}
      <div
        ref={narrowRef}
        data-composer-workspace-row=""
        className="@container grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 overflow-x-clip"
      >
        {props.workspaceControls}
      </div>
    </ComposerNarrowProvider>
  );
}

export function ComposerReadonlyWorkspaceModeRow(
  props: ComposerReadonlyWorkspaceModeRowProps,
) {
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
      <div className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
        {props.workspaceSlot}
      </div>
    </div>
  );
}

/**
 * The footer row's leading cell: its pickers at the left, as wide as their
 * content up to the cell less the eye at rest, and the view eye, where the
 * row has one (New task's), at its right end, hard against the row's trailing
 * cell (the context ring). A chat's eye floats over its conversation. The eye opens
 * to the left only into the room the pickers leave (`ViewEyeSlot`), so the
 * pickers' width never depends on it. A size container: the pickers measure
 * their caps against this cell, whose width the eye does not change.
 */
export function ComposerRowLead(props: {
  readonly children: ReactNode;
  readonly eye: ReactNode;
}) {
  return (
    <div
      className={cn(
        "@container flex min-w-0 items-center gap-2",
        // New task's: the eye ends on the task list's right edge.
        props.eye !== null && "pe-1.75",
      )}
    >
      <div
        className={cn(
          "flex min-w-0 flex-[0_1_auto] items-center gap-2 overflow-hidden",
          // New task's: the first picker's text starts on the composer's own.
          props.eye !== null && "ps-2.25",
        )}
      >
        {props.children}
      </div>
      {props.eye === null ? null : <ViewEyeSlot>{props.eye}</ViewEyeSlot>}
    </div>
  );
}

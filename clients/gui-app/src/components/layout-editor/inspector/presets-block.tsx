import { useId, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { useAuthStore } from "@/stores/auth/auth-store";
import { create } from "zustand";
import { Check, ChevronRight } from "lucide-react";
import {
  AppMiniature,
  type AppMiniatureFrame,
} from "@/components/layout-editor/inspector/app-miniature";
import { APPLIED_CARD_CLASS } from "@/components/layout-editor/inspector/applied-card";
import type { LayoutArrangement } from "@/lib/layout/layout-arrangement";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { RevertButton } from "@/components/ui/revert-button";
import {
  arrangementChangeLine,
  panelChangeLines,
  styleChangeLines,
  type LayoutChangeLine,
} from "@/components/layout-editor/inspector/layout-change-lines";
import { useLayoutFormHost } from "@/components/layout-editor/inspector/layout-form-host";
import { isMac } from "@/lib/keybindings/platform";
import { cn } from "@/lib/utils";
import {
  layoutChanges,
  layoutModified,
  resetLayout,
  resetWouldChange,
  revertLayoutChange,
  type LayoutChange,
} from "@/lib/layout/layout-diff";
import {
  effectiveLayoutValues,
  LAYOUT_PRESET_IDS,
  PRESET_LABELS,
  PRESET_VALUES,
  type LayoutPresetId,
} from "@/lib/layout/layout-presets";
import type { LayoutSnapshot } from "@/lib/layout/layout-snapshot";
import { useLayoutEditorStore } from "@/stores/layout/layout-editor-store";
import {
  getLayoutSnapshot,
  useLayoutSnapshot,
  useLayoutStore,
} from "@/stores/layout/layout-store";

const PRESET_CAPTIONS: Readonly<Record<LayoutPresetId, string>> = {
  default: "Full rows, standard readings.",
  compact: "Chips, fewer readings.",
  detailed: "Every reading shown.",
};

const PRESET_HELPER =
  "Applying a preset replaces display and style choices. Your panels and arrangement, such as placement, order, widths and provider choices, stay as they are. You can undo it.";

/** A whole app window, as a card a third of the page wide shows it. */
const PRESET_FRAME: AppMiniatureFrame = {
  width: 1000,
  height: 620,
  box: "aspect-1000/620",
};

/** One toast for every apply, so a second apply replaces the first's Undo. */
const PRESET_TOAST_ID = "layout-preset-applied";

/**
 * Whether View changes is open. Shared by both hosts' blocks and the apply
 * toast, whose View changes button opens it wherever the block is drawn.
 */
const useViewChangesOpen = create<{ readonly open: boolean }>(() => ({
  open: false,
}));

function setViewChangesOpen(open: boolean): void {
  useViewChangesOpen.setState({ open });
}

/**
 * The Presets block: one card per preset, the `<Preset> · Modified` status
 * with its View changes list, and in the editor the helper saying what Apply
 * keeps.
 *
 * `reveal` brings the block on screen, for the apply toast's View changes: the
 * page picks its Layout presets section, the editor goes back to All settings.
 */
export function PresetsBlock(props: {
  readonly reveal: () => void;
}): ReactNode {
  const { reveal } = props;
  const snapshot = useLayoutSnapshot();
  // Modified is the VALUES moved off the applied preset (T5), the one kind of
  // change a preset puts back. Arrangement changes still show under View
  // changes, with a note that presets keep them.
  const modified = layoutModified(snapshot);
  const kept = keptChanges(snapshot);
  const changed = modified || kept > 0;
  const page = useLayoutFormHost() === "page";
  const open = useViewChangesOpen((state) => state.open) && changed;
  const listId = useId();
  const keptId = useId();

  return (
    <div data-testid="layout-presets-block" className="flex flex-col">
      {/* One row of three equal columns across the full width, in both hosts.
          On the page, one column where a third would not hold a name. */}
      <div
        className={cn(
          "grid w-full grid-cols-3",
          page
            ? "gap-2 p-4 @max-2xs/section:grid-cols-1"
            : "gap-1.5 px-3.5 py-3",
        )}
      >
        {LAYOUT_PRESET_IDS.map((presetId) => (
          <PresetCard
            key={presetId}
            presetId={presetId}
            arrangement={snapshot.arrangement}
            last={snapshot.basePreset === presetId}
            modified={snapshot.basePreset === presetId && modified}
            keptNoteId={
              snapshot.basePreset === presetId && kept > 0 ? keptId : null
            }
            onApply={() => {
              applyPreset(presetId, reveal);
            }}
          />
        ))}
      </div>
      <div
        className={cn(
          "flex items-center justify-between gap-3 border-t border-border/40",
          page ? "px-4 py-2.5 @max-2xs/section:flex-wrap" : "px-3.5 py-2",
        )}
      >
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-2 text-ui-sm font-medium">
            {modified ? (
              <span
                aria-hidden
                data-testid="changed-dot"
                className="size-1.5 shrink-0 rounded-full bg-info"
              />
            ) : null}
            <span data-testid="preset-status-line" className="truncate">
              {PRESET_LABELS[snapshot.basePreset]}
              {modified ? " · Modified" : ""}
            </span>
          </span>
          {kept > 0 ? (
            <span
              id={keptId}
              data-testid="preset-kept-note"
              className="text-pretty text-ui-xs text-muted-foreground"
            >
              {/* Named for what it counts: every line under Arrangement in
                  View changes - placement, order, widths, the phone footer,
                  provider choices and panels shown - none of which a preset
                  touches. */}
              {`Presets keep your arrangement: ${String(kept)} ${kept === 1 ? "change" : "changes"} under Arrangement.`}
            </span>
          ) : null}
        </span>
        {changed ? (
          <Button
            type="button"
            variant="outline"
            size="xs"
            aria-expanded={open}
            aria-controls={listId}
            onClick={() => {
              setViewChangesOpen(!open);
            }}
          >
            {open ? "Hide changes" : "View changes"}
            <ChevronRight
              aria-hidden
              data-icon="inline-end"
              className={cn("transition-transform", open && "rotate-90")}
            />
          </Button>
        ) : null}
      </div>
      {open ? <ChangeList id={listId} snapshot={snapshot} /> : null}
      {/* The page says it under the section's name (`LAYOUT_AREAS`). */}
      {page ? null : (
        <p className="border-t border-border/40 px-3.5 py-2 text-pretty text-ui-xs text-muted-foreground">
          {PRESET_HELPER}
        </p>
      )}
    </div>
  );
}

/** How many changes a preset leaves as they are: arrangement and panels. */
function keptChanges(snapshot: LayoutSnapshot): number {
  const { arrangement, panels } = layoutChanges(snapshot);
  return arrangement.length + panels.length;
}

function PresetCard(props: {
  readonly presetId: LayoutPresetId;
  readonly arrangement: LayoutArrangement;
  readonly last: boolean;
  /** Whether this is the applied preset and the values have moved off it. */
  readonly modified: boolean;
  /**
   * On the applied card while arrangement changes exist: the note saying a
   * preset keeps them, which the card's button is described by too (T5).
   */
  readonly keptNoteId: string | null;
  readonly onApply: () => void;
}): ReactNode {
  const { presetId, arrangement, last, modified, keptNoteId, onApply } = props;
  const captionId = useId();
  const modifiedId = useId();
  const name = PRESET_LABELS[presetId];
  return (
    // A plain card with the button laid over it as a sibling: the miniature
    // draws real depictions, a few of which render their own `<button>`, and
    // a button around them would nest one in the other. The miniature is
    // `inert`, so the overlay is the one control.
    <div
      className={cn(
        "relative flex min-w-0 flex-col gap-1.5 rounded-lg border border-border p-1 pb-2 text-left transition-colors duration-100 hover:bg-foreground/5",
        last && APPLIED_CARD_CLASS,
      )}
    >
      {/* The preset's own values under the CURRENT arrangement, so the three
        cards differ by density and nothing else. */}
      <AppMiniature
        values={PRESET_VALUES[presetId]}
        arrangement={arrangement}
        frame={PRESET_FRAME}
      />
      {/* On the picture's corner, so the name keeps the card's whole width
        in the 380px dock. */}
      {last ? (
        <span
          aria-hidden
          data-testid="preset-applied-check"
          className="absolute top-2 right-2 flex size-4 items-center justify-center rounded-full bg-foreground text-background"
        >
          <Check className="size-3" strokeWidth={3} />
        </span>
      ) : null}
      <span className="flex min-w-0 flex-col gap-0.5 px-1">
        {/* Wraps: in the 380px dock the label drops under the name rather
          than truncating it. */}
        <span className="flex min-w-0 flex-wrap items-center gap-x-2">
          <span className="truncate text-ui-sm font-medium text-foreground">
            {name}
          </span>
          {modified ? (
            <span
              id={modifiedId}
              data-testid="preset-card-modified"
              className="flex shrink-0 items-center gap-1.5 text-ui-xs text-muted-foreground"
            >
              <span
                aria-hidden
                className="size-1.5 shrink-0 rounded-full bg-info"
              />
              Modified
            </span>
          ) : null}
        </span>
        <span
          id={captionId}
          className="text-pretty text-ui-xs text-muted-foreground"
        >
          {PRESET_CAPTIONS[presetId]}
        </span>
      </span>
      <button
        type="button"
        data-preset={presetId}
        aria-label={`Apply ${name}`}
        aria-describedby={[modified ? modifiedId : null, captionId, keptNoteId]
          .filter((id) => id !== null)
          .join(" ")}
        aria-current={last ? "true" : undefined}
        onClick={onApply}
        className="absolute -inset-px cursor-default rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
    </div>
  );
}

/**
 * Everything that differs, grouped the way the status reads it: Styles
 * against the last-applied preset, Arrangement against what shipped. Each
 * line has its own revert.
 */
function ChangeList(props: {
  readonly id: string;
  readonly snapshot: LayoutSnapshot;
}): ReactNode {
  const { id, snapshot } = props;
  const listRef = useRef<HTMLDivElement | null>(null);
  const changes = layoutChanges(snapshot);
  const values = effectiveLayoutValues(snapshot.basePreset, snapshot.overrides);
  const styles = styleChangeLines(changes.styles, snapshot, values);
  const arrangement = [
    ...panelChangeLines(changes.panels, values),
    ...changes.arrangement.map(arrangementChangeLine),
  ];
  const keys = [...styles, ...arrangement].map((line) => line.key);
  // A line's ↺ takes its line with it, and a focused button that unmounts
  // drops focus to the page. Focus moves first, to the next line's ↺, the
  // previous one's for the last line, or - the list emptying means every value
  // is the applied preset's again, and Modified and View changes go with it -
  // that preset's card, the one control of the block that is sure to stay.
  const revertLine = (line: LayoutChangeLine): void => {
    const index = keys.indexOf(line.key);
    // `at` rather than an index, which types the ends as absent; `index > 0`
    // because `at(-1)` would wrap round to the last line.
    const neighbour =
      keys.at(index + 1) ?? (index > 0 ? keys.at(index - 1) : undefined);
    const list = listRef.current;
    const target =
      neighbour === undefined
        ? list
            ?.closest("[data-testid='layout-presets-block']")
            ?.querySelector<HTMLElement>("[data-preset][aria-current='true']")
        : // Matched on the dataset rather than a selector: a line key is
          // free text, and a selector would need escaping for it.
          [...(list?.querySelectorAll<HTMLElement>("[data-change-line]") ?? [])]
            .find((node) => node.dataset.changeLine === neighbour)
            ?.querySelector<HTMLElement>("button");
    target?.focus();
    // An emptied list closes, so the next change starts it closed again
    // rather than reopening a list nobody asked to see.
    if (neighbour === undefined) setViewChangesOpen(false);
    revertChanges(line.changes);
  };
  return (
    <div
      ref={listRef}
      id={id}
      data-testid="layout-change-list"
      className="border-t border-border/40"
    >
      <ChangeGroup title="Styles" lines={styles} onRevert={revertLine} />
      <ChangeGroup
        title="Arrangement"
        lines={arrangement}
        onRevert={revertLine}
      />
    </div>
  );
}

function ChangeGroup(props: {
  readonly title: string;
  readonly lines: ReadonlyArray<LayoutChangeLine>;
  readonly onRevert: (line: LayoutChangeLine) => void;
}): ReactNode {
  const { title, lines, onRevert } = props;
  const page = useLayoutFormHost() === "page";
  const gutter = page ? "px-4" : "px-3.5";
  if (lines.length === 0) return null;
  return (
    <section aria-label={title}>
      <h4
        className={cn(
          "pt-2.5 pb-1 text-ui-xs font-medium text-muted-foreground",
          gutter,
        )}
      >
        {title}
      </h4>
      <ul>
        {lines.map((line) => (
          <li
            key={line.key}
            data-change-line={line.key}
            className={cn(
              "flex items-center gap-2 border-t border-border/40 py-1.5",
              gutter,
            )}
          >
            <span className="min-w-0 flex-1">
              <span className="block truncate text-ui-sm">{line.label}</span>
              <span className="block truncate text-ui-xs text-muted-foreground">
                {line.baseline}
              </span>
            </span>
            <span className="shrink-0 text-ui-sm">{line.current}</span>
            <span className="flex size-6 shrink-0 items-center justify-center">
              <RevertButton
                label={`Revert ${line.label}`}
                onRevert={() => {
                  onRevert(line);
                }}
              />
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** One line's changes put back as one step. */
function revertChanges(changes: ReadonlyArray<LayoutChange>): void {
  useLayoutEditorStore.getState().recordGesture(() => {
    useLayoutStore
      .getState()
      .replaceAll(
        changes.reduce(
          (snapshot, change) => revertLayoutChange(snapshot, change),
          getLayoutSnapshot(),
        ),
      );
  });
}

/**
 * Applies a preset as one step, then offers Undo, and View changes when the
 * preset kept any: its own values are never one.
 *
 * Undo puts back the values alone: an apply never touches the arrangement, so
 * an arrangement change made after it survives the Undo. The toast is only
 * good while the values are still the ones the apply wrote: any later change
 * to them - an edit, an editor Undo or Discard, a reset - dismisses it, so its
 * Undo can never bring back values that were meant to be gone.
 */
function applyPreset(presetId: LayoutPresetId, reveal: () => void): void {
  const before = getLayoutSnapshot();
  useLayoutEditorStore.getState().recordGesture(() => {
    useLayoutStore.getState().applyPreset(presetId);
  });
  const applied = getLayoutSnapshot();
  if (sameValues(before, applied)) return;
  stopWatchingPresetToast();
  const stopWatching = useLayoutStore.subscribe(() => {
    if (!sameValues(getLayoutSnapshot(), applied)) {
      stopWatchingPresetToast();
      toast.dismiss(PRESET_TOAST_ID);
    }
  });
  const stopWatchingAccount = useAuthStore.subscribe((next, previous) => {
    if (next.contextMetadata?.userId !== previous.contextMetadata?.userId)
      stopWatchingPresetToast();
  });
  presetToastWatch = () => {
    stopWatching();
    stopWatchingAccount();
  };
  toast(
    `${PRESET_LABELS[presetId]} applied. Placement, order and panels kept.`,
    {
      id: PRESET_TOAST_ID,
      onAutoClose: stopWatchingPresetToast,
      onDismiss: stopWatchingPresetToast,
      action: {
        label: "Undo",
        onClick: () => {
          stopWatchingPresetToast();
          if (!sameValues(getLayoutSnapshot(), applied)) return;
          useLayoutEditorStore.getState().recordGesture(() => {
            useLayoutStore.getState().replaceAll({
              ...getLayoutSnapshot(),
              basePreset: before.basePreset,
              overrides: before.overrides,
            });
          });
        },
      },
      cancel:
        keptChanges(applied) > 0
          ? {
              label: "View changes",
              onClick: () => {
                reveal();
                setViewChangesOpen(true);
              },
            }
          : undefined,
    },
  );
}

/** The watch that keeps the one preset toast honest, while it is up. */
let presetToastWatch: (() => void) | null = null;

function stopWatchingPresetToast(): void {
  presetToastWatch?.();
  presetToastWatch = null;
}

/** Whether two snapshots hold the same preset and values. */
function sameValues(left: LayoutSnapshot, right: LayoutSnapshot): boolean {
  return (
    left.basePreset === right.basePreset &&
    JSON.stringify(left.overrides) === JSON.stringify(right.overrides)
  );
}

/**
 * `Reset layout…`: every value and the whole arrangement back to what shipped,
 * behind the same confirm in both hosts. In the editor it is one undo step.
 */
export function ResetLayoutButton(): ReactNode {
  const snapshot = useLayoutSnapshot();
  const editor = useLayoutFormHost() === "inspector";
  const [confirming, setConfirming] = useState(false);
  return (
    <>
      <Button
        type="button"
        variant="destructive"
        size="sm"
        disabled={!resetWouldChange(snapshot)}
        onClick={() => {
          setConfirming(true);
        }}
      >
        Reset layout…
      </Button>
      <ConfirmDestructiveDialog
        open={confirming}
        onOpenChange={setConfirming}
        title="Reset layout?"
        description={
          editor
            ? `${RESET_LAYOUT_DESCRIPTION} In the editor you can undo this with ${isMac() ? "⌘Z" : "Ctrl+Z"}.`
            : RESET_LAYOUT_DESCRIPTION
        }
        cascadeSummary={null}
        actionLabel="Reset layout"
        isPending={false}
        blockedReason={null}
        onConfirm={() => {
          setConfirming(false);
          useLayoutEditorStore.getState().recordGesture(() => {
            useLayoutStore
              .getState()
              .replaceAll(resetLayout(getLayoutSnapshot()));
          });
        }}
      />
    </>
  );
}

const RESET_LAYOUT_DESCRIPTION =
  "Where things sit and how much shows goes back to how the app shipped, including panel order, stacks, dividers, provider choices and the pinned breakdown. Themes and fonts stay.";

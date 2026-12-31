import { useState, type ButtonHTMLAttributes, type Ref } from "react";
import { ChevronDown, TriangleAlert } from "lucide-react";
import { Slot } from "radix-ui";
import {
  PickerPopover,
  PickerPopoverContent,
  PickerPopoverTrigger,
} from "@/components/home/pickers/picker-popover";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { HoverCard } from "@/components/ui/hover-card";
import { cn } from "@/lib/utils";
import { WorkspaceFolderHoverList } from "./workspace-folder-hover-list";
import { WorkspaceFolderPreviewSheet } from "./workspace-folder-preview-sheet";
import { useWorkspaceFolderPreviewReveal } from "./use-workspace-folder-preview-reveal";
import { WorkspaceFolderRows } from "./workspace-folder-rows";
import { WorkspaceModeIcon } from "./workspace-mode-icon";
import {
  workspaceRunBranchSourceLabel,
  type WorkspaceRunItem,
} from "./workspace-run-item";
import { WorkspaceBranchLabel } from "./workspace-branch-label";

const NOOP = (): void => undefined;
const NOOP_ADD = (): Promise<boolean> => Promise.resolve(false);

function folderSummary(
  items: ReadonlyArray<WorkspaceRunItem>,
  bindingResolved: boolean,
  inheritedFolder: string | null | undefined,
) {
  // Resolve by the marked `isPrimary` row, not array order: the host
  // normalizes binding flags without reordering entries, so the collapsed
  // chip must agree with the primary pin/row rather than always reading
  // position 0.
  const primary =
    items.length === 0
      ? null
      : (items.find((item) => item.isPrimary) ?? items[0]);
  const busy =
    primary?.metadataPending ?? (!bindingResolved || inheritedFolder === "");
  return { primary, busy };
}

/**
 * In-epic collapsed summary: `📁 folder · branch (+N)` from `items[0]`, the mode
 * glyph, and a missing indicator. Interactive (opens the folder-rows popover)
 * unless `readOnly`, where hover keeps the compact preview and click opens an
 * inspect-only folder list with no binding controls.
 */
export function WorkspaceSummaryTrigger(
  props: ButtonHTMLAttributes<HTMLButtonElement> & {
    readonly items: ReadonlyArray<WorkspaceRunItem>;
    readonly readOnly: boolean;
    /** Why the folders are read-only, shown above the inspect-only list. */
    readonly readOnlyNote?: string;
    readonly inheritedFolder?: string | null | undefined;
    readonly bindingResolved: boolean;
    readonly draftPending?: boolean;
    readonly ref?: Ref<HTMLButtonElement>;
  },
) {
  const {
    items,
    readOnly,
    readOnlyNote,
    bindingResolved,
    inheritedFolder,
    draftPending,
    className,
    ref,
    ...rest
  } = props;
  const { primary, busy } = folderSummary(
    items,
    bindingResolved,
    inheritedFolder,
  );
  const extraCount = Math.max(0, items.length - 1);
  const anyMissing = items.some((item) => item.missing);
  const [readOnlyPopoverOpen, setReadOnlyPopoverOpen] = useState(false);
  const preview = useWorkspaceFolderPreviewReveal();

  const triggerButton = (
    <button
      type="button"
      ref={ref}
      data-testid="workspace-summary-trigger"
      aria-busy={busy}
      aria-disabled={readOnly && items.length === 0 ? true : undefined}
      className={cn(
        "inline-flex min-w-0 max-w-full items-center gap-2 rounded-md px-1.5 py-1 text-ui-sm text-muted-foreground opacity-70 transition-[background-color,opacity] hover:bg-accent/50 hover:opacity-100 focus-visible:opacity-100 disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:bg-transparent disabled:hover:opacity-60",
        readOnly &&
          items.length === 0 &&
          "cursor-default hover:bg-transparent hover:opacity-70",
        className,
      )}
      {...rest}
    >
      {primary === null ? (
        <SummaryEmptyState
          inherited={inheritedFolder}
          bindingResolved={bindingResolved}
        />
      ) : (
        <>
          {anyMissing ? (
            <TriangleAlert
              className="size-3.5 shrink-0 text-destructive"
              aria-hidden
              data-testid="workspace-summary-missing"
            />
          ) : null}
          <WorkspaceModeIcon mode={primary.mode} />
          <span className="min-w-0 max-w-[min(30vw,11rem)] truncate">
            {primary.displayName}
          </span>
          <span className="shrink-0 text-lg leading-none text-current/70">
            ·
          </span>
          <span className="flex min-w-0 max-w-[min(44vw,18rem)] flex-1">
            <WorkspaceBranchLabel
              target={primary.branchLabel}
              source={workspaceRunBranchSourceLabel(primary.currentIntent)}
              className={undefined}
            />
          </span>
          {extraCount > 0 ? (
            <span className="shrink-0 rounded-md bg-foreground/7 px-1.5 py-0.5 text-overline font-medium text-current">
              +{extraCount}
            </span>
          ) : null}
          {draftPending === true ? (
            <span
              className="size-1.5 shrink-0 rounded-full bg-foreground"
              data-testid="workspace-summary-draft"
              aria-label="Uncommitted folder draft"
            />
          ) : null}
        </>
      )}
      <ChevronDown className="size-3.5 shrink-0 text-current" />
    </button>
  );
  // The interactive (non-read-only) summary is wrapped by the parent's hover
  // card (`WorkspaceFolderSummaryControl`), which is shut while the click-open
  // picker is; the read-only branch below owns its own hover+popover pair.
  const trigger = triggerButton;

  // Read-only: hover keeps the compact preview; click expands
  // the normal folder rows with every binding control suppressed.
  if (readOnly) {
    if (items.length === 0) return trigger;
    return (
      <>
        <PickerPopover
          open={readOnlyPopoverOpen}
          onOpenChange={setReadOnlyPopoverOpen}
        >
          <HoverCard
            trigger={
              <PickerPopoverTrigger asChild>
                {/* Innermost, so the press guard runs BEFORE the popover's own
                    open handler and can prevent it - `Slot` composes a child's
                    handler ahead of the slot's. */}
                <Slot.Root {...preview.triggerProps}>{trigger}</Slot.Root>
              </PickerPopoverTrigger>
            }
            content={<WorkspaceFolderHoverList items={items} />}
            appearance="preview"
            semantics={{ role: "dialog", label: "Folders" }}
            side="bottom"
            sideOffset={4}
            align="start"
            enabled={!readOnlyPopoverOpen}
            open={null}
            onOpenChange={null}
            testId={null}
            className={null}
          />
          <PickerPopoverContent
            sheetTitle="Folder and branch"
            side="bottom"
            align="start"
            collisionPadding={12}
            // Same desktop-scrolls-here / phone-scrolls-the-list split as the
            // editable panel in `WorkspaceFolderSummaryControl` - see the note there.
            className="w-[min(92vw,42rem)] max-w-[var(--radix-popover-content-available-width)] max-h-[min(var(--radix-popover-content-available-height),32rem)] overflow-y-auto max-md:overflow-hidden"
            data-testid="workspace-readonly-folders-popover"
            onOpenAutoFocus={(event) => event.preventDefault()}
          >
            <ReadOnlyNote note={readOnlyNote} />
            <WorkspaceFolderRows
              items={items}
              trailingSlot={null}
              addFolderPending={false}
              addFolderDisabled
              addFolderDisabledReason={null}
              onAddFolder={NOOP_ADD}
              discardDisabled={false}
              onEditEnvironment={NOOP}
              environmentDisabledReason={null}
              readOnly
              bindingResolved={bindingResolved}
              recentWorkspaces={null}
              moveToRecent={false}
            />
          </PickerPopoverContent>
        </PickerPopover>
        <WorkspaceFolderPreviewSheet
          items={items}
          open={preview.open}
          onClose={preview.close}
        />
      </>
    );
  }

  return trigger;
}

function ReadOnlyNote(props: { readonly note: string | undefined }) {
  if (props.note === undefined) return null;
  return (
    <p
      className="px-3 pt-2 text-ui-xs text-muted-foreground"
      data-testid="workspace-readonly-note"
    >
      {props.note}
    </p>
  );
}

function SummaryEmptyState(props: {
  readonly inherited: string | null | undefined;
  readonly bindingResolved: boolean;
}) {
  if (props.inherited)
    return <span className="truncate">{props.inherited}</span>;
  if (props.bindingResolved && props.inherited !== "") {
    return <span className="text-current/70">No folder attached</span>;
  }
  return (
    <>
      <AgentSpinningDots
        className="size-4 shrink-0"
        testId={undefined}
        variant="dots"
      />
      <span className="truncate text-current/70">Linking folder…</span>
    </>
  );
}

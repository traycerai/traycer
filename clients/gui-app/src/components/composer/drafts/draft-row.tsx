import type { MouseEvent, ReactNode } from "react";
import { Copy, Trash2 } from "lucide-react";

import { ComposerContentPreview } from "@/components/chat/composer/composer-content-preview";
import { Badge } from "@/components/ui/badge";
import { CommandItem } from "@/components/ui/command";
import { Kbd } from "@/components/ui/kbd";
import { Separator } from "@/components/ui/separator";
import { ShortcutHint } from "@/components/ui/shortcut-hint";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import type { AnalyticsDraftInput } from "@/lib/analytics";
import type { DraftInventoryRow } from "@/lib/drafts/draft-inventory";
import { useRelativeTimestamp } from "@/lib/relative-time";
import { cn } from "@/lib/utils";

/**
 * Marks a row element for the list's keyboard scroll-into-view. The control
 * reads it back through `dataset.draftRowId`, so the two spellings of the same
 * attribute live next to each other.
 */
export const DRAFT_ROW_SELECTOR = "[data-draft-row-id]";

interface DraftRowProps {
  readonly row: DraftInventoryRow;
  /** Where the draft came from, or `null` when the list is already scoped. */
  readonly sourceChip: string | null;
  /** Phones swap the actions for tappable trailing buttons. */
  readonly mobile: boolean;
  /** Whether C and D act on the highlighted row, so its buttons say so. */
  readonly rowKeys: boolean;
  readonly onHighlight: () => void;
  readonly onOpen: (input: AnalyticsDraftInput) => void;
  readonly onCopy: (input: AnalyticsDraftInput) => void;
  readonly onDelete: ((input: AnalyticsDraftInput) => void) | null;
  readonly deleteDisabledReason: string | null;
}

/**
 * The draft's text, wrapped and clamped to three lines, then a line with its
 * age, where it came from and, on the highlighted row, its actions. (an
 * earlier row drew a derived title above a one-line preview; for the usual
 * one-line draft that printed the same words twice.) The actions keep their
 * place on every row, so nothing moves as the highlight does.
 */
export function DraftRow(props: DraftRowProps) {
  const {
    row,
    sourceChip,
    mobile,
    rowKeys,
    onHighlight,
    onOpen,
    onCopy,
    onDelete,
    deleteDisabledReason,
  } = props;
  const relative = useRelativeTimestamp(row.lastTouchedAt);
  return (
    <CommandItem
      value={row.id}
      data-draft-row-id={row.id}
      className="group/draft-row flex cursor-pointer flex-col items-stretch gap-0.5 overflow-hidden [&>svg:last-child]:hidden"
      // Desktop keeps editor focus while the list is open; on a phone the tap
      // has to reach vaul's own pointer handling.
      onPointerDown={mobile ? undefined : (event) => event.preventDefault()}
      onMouseMove={onHighlight}
      onSelect={() => onOpen("pointer")}
    >
      {/* The same read-only renderer the queue and the sent message use, so
          mention, slash-command and image chips survive the round trip
          instead of flattening to `@epic:<id>`. `emptyLabel` is the per-kind
          fallback for a draft with no nodes at all. */}
      <ComposerContentPreview
        content={row.content}
        emptyLabel={row.preview}
        testId="draft-row-content"
        className="line-clamp-3 w-full text-ui-sm leading-5 break-words"
      />
      <span className="flex w-full min-w-0 items-center gap-1.5 text-ui-xs leading-5 text-muted-foreground">
        <span className="shrink-0 tabular-nums">{relative}</span>
        {sourceChip === null ? null : (
          <Badge variant="secondary" size="xs" className="min-w-0">
            <span className="truncate">{sourceChip}</span>
          </Badge>
        )}
        {row.open ? (
          <Badge variant="secondary" size="xs" className="shrink-0">
            In a tab
          </Badge>
        ) : null}
        <span className="flex-1" />
        <DraftRowActions
          mobile={mobile}
          rowKeys={rowKeys}
          onOpen={onOpen}
          onCopy={onCopy}
          onDelete={onDelete}
          deleteDisabledReason={deleteDisabledReason}
        />
      </span>
    </CommandItem>
  );
}

function DraftRowActions(props: {
  readonly mobile: boolean;
  readonly rowKeys: boolean;
  readonly onOpen: (input: AnalyticsDraftInput) => void;
  readonly onCopy: (input: AnalyticsDraftInput) => void;
  readonly onDelete: ((input: AnalyticsDraftInput) => void) | null;
  readonly deleteDisabledReason: string | null;
}) {
  const { mobile, rowKeys, onOpen, onCopy, onDelete, deleteDisabledReason } =
    props;
  if (mobile) {
    return (
      <span className="pointer-events-none relative flex shrink-0 items-center gap-0.5">
        <DraftRowIconButton
          label="Copy draft"
          onPress={onCopy}
          disabledReason={null}
        >
          <Copy className="size-3.5" aria-hidden />
        </DraftRowIconButton>
        <DraftRowIconButton
          label="Delete draft"
          onPress={onDelete}
          disabledReason={deleteDisabledReason}
        >
          <Trash2 className="size-3.5" aria-hidden />
        </DraftRowIconButton>
      </span>
    );
  }
  return (
    // On the highlighted row alone: the keys act on that row, whichever one
    // the pointer rests over after a scroll.
    <span className="invisible flex shrink-0 items-center gap-1 group-data-[selected=true]/draft-row:visible pointer-coarse:visible">
      <DraftRowButton
        label="Open draft"
        word="Open"
        shortcut={{ glyph: "↵", aria: "Enter" }}
        destructive={false}
        onPress={onOpen}
        disabledReason={null}
      />
      <DraftRowButton
        label="Copy draft"
        word="Copy"
        shortcut={rowKeys ? { glyph: "C", aria: "C" } : null}
        destructive={false}
        onPress={onCopy}
        disabledReason={null}
      />
      <Separator orientation="vertical" className="mx-0.5 h-3" />
      <DraftRowButton
        label="Delete draft"
        word="Delete"
        shortcut={rowKeys ? { glyph: "D", aria: "D" } : null}
        destructive
        onPress={onDelete}
        disabledReason={deleteDisabledReason}
      />
    </span>
  );
}

function DraftRowButton(props: {
  readonly label: string;
  readonly word: string;
  readonly shortcut: { readonly glyph: string; readonly aria: string } | null;
  readonly destructive: boolean;
  readonly onPress: ((input: AnalyticsDraftInput) => void) | null;
  readonly disabledReason: string | null;
}) {
  const { label, word, shortcut, destructive, onPress, disabledReason } = props;
  const button = (
    <button
      type="button"
      aria-label={label}
      aria-disabled={onPress === null}
      aria-keyshortcuts={shortcut?.aria}
      className={cn(
        "inline-flex h-5 items-center gap-1 rounded px-1 text-ui-xs aria-disabled:cursor-not-allowed aria-disabled:opacity-50 focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-ring",
        destructive
          ? "text-destructive hover:bg-destructive/10"
          : "text-muted-foreground hover:bg-foreground/8 hover:text-foreground",
      )}
      onPointerDown={(event: MouseEvent<HTMLButtonElement>) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      // cmdk would take Enter for the highlighted row; see the icon button.
      onKeyDown={(event) => {
        if (event.key === "Enter") event.stopPropagation();
      }}
      onClick={(event: MouseEvent<HTMLButtonElement>) => {
        event.preventDefault();
        event.stopPropagation();
        onPress?.(event.detail === 0 ? "keyboard" : "pointer");
      }}
    >
      {word}
      {shortcut === null ? null : (
        <ShortcutHint>
          <Kbd variant="mono" size="xs">
            {shortcut.glyph}
          </Kbd>
        </ShortcutHint>
      )}
    </button>
  );
  return (
    <TooltipWrapper
      label={onPress === null ? disabledReason : null}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      {button}
    </TooltipWrapper>
  );
}

function DraftRowIconButton(props: {
  readonly label: string;
  readonly onPress: ((input: AnalyticsDraftInput) => void) | null;
  readonly disabledReason: string | null;
  readonly children: ReactNode;
}) {
  const { label, onPress, disabledReason, children } = props;
  const button = (
    <button
      type="button"
      aria-label={label}
      aria-disabled={onPress === null}
      className="pointer-events-auto inline-flex size-7 items-center justify-center rounded text-muted-foreground hover:bg-foreground/8 hover:text-foreground aria-disabled:cursor-not-allowed aria-disabled:opacity-50 focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-ring"
      // cmdk selects the highlighted row on any Enter that bubbles to its root
      // and cancels the native click; keep the key here so the button acts.
      onKeyDown={(event) => event.stopPropagation()}
      onClick={(event: MouseEvent<HTMLButtonElement>) => {
        event.preventDefault();
        event.stopPropagation();
        onPress?.(event.detail === 0 ? "keyboard" : "pointer");
      }}
    >
      {children}
    </button>
  );
  return (
    <TooltipWrapper
      label={onPress === null ? disabledReason : label}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      {button}
    </TooltipWrapper>
  );
}

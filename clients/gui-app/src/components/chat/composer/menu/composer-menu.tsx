import { ChevronLeft } from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { RemoveScroll } from "react-remove-scroll";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { autoUpdate, computePosition } from "@floating-ui/dom";

import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { usePaneFocused } from "@/components/epic-tabs/pane-visibility-context";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { DialogOverlayBoundaryContext } from "@/providers/dialog-overlay-boundary-context";
import {
  type MentionFlowStep,
  type MentionMenuCopy,
  type MentionStepChrome,
  type MentionStepChromeStatus,
} from "@/lib/composer/mentions";
import type { MentionPreview } from "@/lib/composer/types";
import { subscribeNativeKeyboardState } from "@/lib/native-keyboard";
import { cn } from "@/lib/utils";

import {
  MentionStepChromeBanner,
  MentionStepChromeBar,
  MentionStepChromeStatusRow,
} from "./mention-step-chrome-bar";

import {
  activePickerItemDisabledReason,
  pickerItemDisabledReason,
  pickerItemPreview,
  type ComposerPickerItem,
  type ComposerPickerStore,
  type ComposerSlashTrigger,
} from "../picker/composer-picker-store";

import { MentionMenuItem } from "./mention-menu-item";
import { MentionPreviewPanel } from "./mention-preview-panel";
import {
  clearOfRow,
  COMPOSER_MENU_ROWS_ABOVE_ROW,
  composerMenuMiddleware,
  initialComposerMenuPlacement,
  readComposerMenuReservedEdges,
} from "./composer-menu-middleware";
import { composerMenuOptionId } from "./composer-menu-option-id";
import { SlashMenuItem } from "./slash-menu-item";
import { ZERO_DOM_RECT } from "./zero-dom-rect";
import { fitWholeRows } from "@/lib/dom/fit-whole-rows";

const SLASH_MENU_COPY = {
  header: "Slash commands",
  empty: "No commands match",
};
const LOAD_FAILED_LABEL = "Couldn't load commands";

interface MenuSlice {
  readonly open: boolean;
  readonly kind: "mention" | "slash" | null;
  readonly slashTrigger: ComposerSlashTrigger | null;
  readonly items: ReadonlyArray<ComposerPickerItem>;
  readonly activeIndex: number;
  readonly loading: boolean;
  readonly fetching: boolean;
  readonly loadFailed: boolean;
  readonly step: MentionFlowStep;
  readonly stepChrome: MentionStepChrome | null;
}

function selectMenuSlice(state: {
  open: boolean;
  kind: "mention" | "slash" | null;
  slashTrigger: ComposerSlashTrigger | null;
  items: ReadonlyArray<ComposerPickerItem>;
  activeIndex: number;
  loading: boolean;
  fetching: boolean;
  loadFailed: boolean;
  step: MentionFlowStep;
  stepChrome: MentionStepChrome | null;
}): MenuSlice {
  return {
    open: state.open,
    kind: state.kind,
    slashTrigger: state.slashTrigger,
    items: state.items,
    activeIndex: state.activeIndex,
    loading: state.loading,
    fetching: state.fetching,
    loadFailed: state.loadFailed,
    step: state.step,
    stepChrome: state.stepChrome,
  };
}

export interface ComposerMenuProps {
  readonly pickerStore: ComposerPickerStore;
  /** The composer's one row on the focus layout, which the menu ends above; `null` elsewhere. */
  readonly replyRow: RefObject<HTMLElement | null> | null;
  /** A mention step's header and empty line: the prompt's are `mentionProviderRegistry.menuCopy`. */
  readonly menuCopy: (step: MentionFlowStep) => MentionMenuCopy;
  /**
   * The listbox's id, for an editor that points at it and at its rows
   * (`composerMenuOptionId`); `null` lets the menu name its own.
   */
  readonly listboxId: string | null;
}

export function ComposerMenu(props: ComposerMenuProps) {
  const { pickerStore, replyRow, menuCopy, listboxId } = props;
  const slice = useStore(pickerStore, useShallow(selectMenuSlice));
  const {
    open,
    kind,
    slashTrigger,
    items,
    activeIndex,
    loading,
    fetching,
    loadFailed,
    step,
    stepChrome,
  } = slice;
  const paneFocused = usePaneFocused();

  const baseMenuId = useId();
  const menuId = listboxId ?? `${baseMenuId}-menu`;

  if (!open || !paneFocused) return null;
  if (typeof document === "undefined") return null;

  return (
    <ComposerMenuPortal
      pickerStore={pickerStore}
      replyRow={replyRow}
      menuCopy={menuCopy}
      kind={kind}
      slashTrigger={slashTrigger}
      items={items}
      activeIndex={activeIndex}
      loading={loading}
      fetching={fetching}
      loadFailed={loadFailed}
      step={step}
      stepChrome={stepChrome}
      menuId={menuId}
    />
  );
}

interface ComposerMenuPortalProps {
  readonly pickerStore: ComposerPickerStore;
  readonly replyRow: RefObject<HTMLElement | null> | null;
  readonly menuCopy: (step: MentionFlowStep) => MentionMenuCopy;
  readonly kind: "mention" | "slash" | null;
  readonly slashTrigger: ComposerSlashTrigger | null;
  readonly items: ReadonlyArray<ComposerPickerItem>;
  readonly activeIndex: number;
  readonly loading: boolean;
  readonly fetching: boolean;
  readonly loadFailed: boolean;
  readonly step: MentionFlowStep;
  readonly stepChrome: MentionStepChrome | null;
  readonly menuId: string;
}

function ComposerMenuPortal(props: ComposerMenuPortalProps) {
  const {
    pickerStore,
    replyRow,
    menuCopy,
    kind,
    slashTrigger,
    items,
    activeIndex,
    loading,
    fetching,
    loadFailed,
    step,
    stepChrome,
    menuId,
  } = props;
  const listRef = useRef<HTMLDivElement | null>(null);
  const floatingRef = useRef<HTMLDivElement | null>(null);
  const previewPanelRef = useRef<HTMLDivElement | null>(null);
  const isMobile = useIsMobileViewport();

  const renderedItems = useMemo<ReadonlyArray<RenderedItem>>(
    () =>
      items.map((item, index) =>
        renderPickerItem(item, index, menuId, slashTrigger ?? "/"),
      ),
    [items, menuId, slashTrigger],
  );

  const activePreview = useMemo<MentionPreview | null>(() => {
    if (activeIndex < 0 || activeIndex >= items.length) return null;
    return pickerItemPreview(items[activeIndex]);
  }, [items, activeIndex]);

  const activeDisabledReason = useMemo<string | null>(
    () => activePickerItemDisabledReason({ items, activeIndex }),
    [items, activeIndex],
  );

  const copy = useMemo(() => {
    if (kind === "mention") return menuCopy(step);
    // Both triggers list the same catalog, so the header does not vary with the
    // trigger - only the row prefixes echo which character was typed.
    return SLASH_MENU_COPY;
  }, [kind, menuCopy, step]);

  const chrome = kind === "mention" ? stepChrome : null;
  const inCategory = kind === "mention" && step.kind !== "root";
  // Focus goes back to the EDITOR, never to the popover's trigger: the caret
  // lives in the composer and Radix's default restore would strand it in the
  // menu chrome. `dismiss`/`commit` are already how this layer reaches the
  // editor, so the picker's own commit path owns the handle.
  const returnFocusToEditor = useCallback(
    (resumeText: string | null) => {
      pickerStore.getState().focusEditor?.(resumeText);
    },
    [pickerStore],
  );

  // MentionPreviewPanel does its own pre-paint scrollIntoView for rows that
  // have a preview (see its layout effect), but it early-returns before
  // that when there's no preview - this passive effect is what still
  // scrolls the active row into view for those.
  useEffect(() => {
    const list = listRef.current;
    if (list === null) return;
    const active = list.querySelector<HTMLElement>('[data-active="true"]');
    if (active !== null) active.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  useLayoutEffect(() => {
    const list = listRef.current;
    return list === null ? undefined : fitWholeRows(list, '[role="option"]');
  }, []);

  // Floating-ui positioning. The caret rect can be unavailable at open, so
  // recompute placement on each update and let the middleware keep the menu
  // inside the usable viewport. The menu never occupies the strip the
  // software keyboard covers: the keyboard inset is read on every pass, and a
  // keyboard opening or closing - which moves nothing `autoUpdate` observes -
  // repositions it too. On the focus layout's one row it keeps clear of the
  // row as well, while three rows fit above it (`clearOfRow`).
  useLayoutEffect(() => {
    const floating = floatingRef.current;
    if (floating === null) return;

    const virtualReference = {
      getBoundingClientRect: (): DOMRect => {
        const rect = pickerStore.getState().clientRect?.() ?? null;
        return rect ?? ZERO_DOM_RECT;
      },
    };

    const reposition = (): void => {
      const edges = readComposerMenuReservedEdges();
      const row = replyRow?.current ?? null;
      const reserved =
        row === null
          ? edges
          : clearOfRow(
              edges,
              row.getBoundingClientRect().top,
              window.innerHeight,
              firstRowsHeight(floating),
            );
      void computePosition(virtualReference, floating, {
        placement: initialComposerMenuPlacement(
          pickerStore.getState().clientRect?.() ?? null,
          window.innerHeight,
          reserved,
        ),
        middleware: composerMenuMiddleware(reserved),
      }).then(({ x, y }) => {
        floating.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(
          y,
        )}px, 0)`;
      });
    };

    reposition();
    const stopAutoUpdate = autoUpdate(virtualReference, floating, reposition);
    const unsubscribeKeyboard = subscribeNativeKeyboardState(reposition);
    return () => {
      stopAutoUpdate();
      unsubscribeKeyboard();
    };
  }, [pickerStore, replyRow]);

  const headerLabel = copy.header;
  // A step can say something truer than the provider's generic copy - an empty
  // GitHub scope is not "no matching pull requests".
  const emptyLabel = chrome?.emptyLabel ?? copy.empty;
  const dialogContentShard = useMemo(() => activeDialogContentShard(), []);
  const removeScrollShards = useMemo(
    () =>
      dialogContentShard === null
        ? [previewPanelRef]
        : [dialogContentShard, previewPanelRef],
    [dialogContentShard],
  );
  const isolateOutsideScroll = dialogContentShard !== null;

  // The menu portals to `document.body`, so it lives OUTSIDE the Radix modal
  // Dialog's scroll-lock subtree (the Dialog's `react-remove-scroll` node and
  // its `contentRef` shard). That lock installs a document-level, non-passive
  // wheel/touch listener that `preventDefault()`s any scroll whose target is
  // neither the lock node nor a shard - so without intervention this list can't
  // scroll while the new-conversation modal is open. Giving the menu its own
  // lock pushes it to the top of react-remove-scroll's `lockStack` while open,
  // so its own overflow region is honored and the Dialog's lock is suspended -
  // the same way nested Radix modal popovers coexist with a modal Dialog.
  // When opened from inside a Dialog, the Dialog content is registered as a
  // shard so modal scroll containment still applies outside both the menu and
  // the modal content. Inline composers keep `noIsolation`, preserving their
  // background/page scroll behavior. `removeScrollBar={false}` avoids
  // re-managing the scrollbar the Dialog already owns.
  const menu = (
    <RemoveScroll
      ref={floatingRef}
      forwardProps
      enabled
      noIsolation={!isolateOutsideScroll}
      shards={removeScrollShards}
      removeScrollBar={false}
      allowPinchZoom
    >
      <div
        role="presentation"
        data-slot="composer-menu"
        // The editor's own popup: tapping it must not dismiss the soft
        // keyboard (see `isWithinTextEntryPopup`).
        data-text-entry-popup=""
        // top-0/left-0 so floating-ui's translate3d is the source of truth.
        // Width fits content (w-max) so short menus stay compact and long command
        // names render in full, with a comfortable floor (min-w) and a
        // viewport-aware ceiling (max-w) past which items truncate. floating-ui's
        // shift() clamps the grown menu inside the usable viewport horizontally
        // and vertically, and size() writes a max-height no taller than that
        // area, which the column layout takes out of the list (CLAUDE.md
        // sizing).
        className="pointer-events-auto fixed top-0 left-0 z-50 flex w-max min-w-[min(90vw,18rem)] max-w-[min(90vw,26rem)] flex-col overflow-hidden rounded-xl border border-border/70 bg-popover text-popover-foreground shadow-lg"
      >
        <div
          // The marker Shift+Tab's explicit focus move targets (see
          // `focusMentionStepChrome` in suggestion-render.ts): the chrome's
          // buttons live in this portal AFTER the editor in DOM order, so no
          // native traversal direction can reach them from the composer.
          // Present only when a step actually published chrome, so the query
          // cannot land on a button-less header.
          data-mention-step-chrome={chrome === null ? undefined : true}
          className="flex shrink-0 items-center gap-2 border-b border-border/60 px-3 py-1.5"
        >
          <div className="flex min-w-0 shrink items-center gap-1.5">
            {inCategory ? (
              <>
                <MentionBackButton pickerStore={pickerStore} />
                <span aria-hidden className="h-4 w-px shrink-0 bg-border" />
              </>
            ) : null}
            <div
              className={cn(
                "min-w-0 truncate",
                inCategory
                  ? "text-ui-sm font-semibold text-foreground"
                  : "text-ui-xs font-medium text-muted-foreground",
              )}
            >
              {headerLabel}
            </div>
            {fetching && !loading ? (
              <AgentSpinningDots
                testId={undefined}
                variant={undefined}
                className={undefined}
                tone="muted"
              />
            ) : null}
          </div>
          {chrome === null ? <span className="flex-1" /> : null}
          {chrome === null ? null : (
            <MentionStepChromeBar
              chrome={chrome}
              onReturnFocus={returnFocusToEditor}
            />
          )}
        </div>
        <div
          ref={listRef}
          id={menuId}
          role="listbox"
          // The first menu stays compact: tall enough for the full category
          // roster without a scrollbar, while typed-query results and slash
          // commands scroll behind the cap. A provider
          // submenu gets more room than root - several providers (files, the
          // GitHub sections) fill their 25-row result limit routinely, and a
          // roster reads better with more of it on screen - and its cap is
          // viewport-relative per the repo's fluid-sizing rule, so a taller
          // display shows more of the list instead of scrolling it behind a
          // fixed ceiling.
          className={cn(
            "min-h-0 overflow-x-hidden overflow-y-auto py-1",
            menuListMaxHeightClass(kind, step),
          )}
        >
          {/* One child, which `fitWholeRows` measures the rows in. */}
          <div role="presentation">
            {chrome === null ? null : (
              <MentionStepChromeBanner chrome={chrome} />
            )}
            <ComposerMenuBody
              renderedItems={renderedItems}
              loading={loading}
              loadFailed={loadFailed}
              emptyLabel={emptyLabel}
              activeIndex={activeIndex}
              pickerStore={pickerStore}
              appendedStatus={chrome?.appendedStatus ?? null}
            />
          </div>
        </div>
      </div>
    </RemoveScroll>
  );

  return (
    <>
      {/* The menu portals to `document.body`, so overlays it opens (the
          GitHub filter) portal there too and paint above it rather than
          inside a dialog it covers (see `DialogOverlayBoundaryContext`). */}
      {createPortal(
        <DialogOverlayBoundaryContext.Provider value={null}>
          {menu}
        </DialogOverlayBoundaryContext.Provider>,
        document.body,
      )}
      {/* Pointer-and-keyboard chrome only. The panel is a SIDE surface - it
          anchors beside the active row - and a phone has no side room for
          any row, because the menu already spans the width. Every placement
          there covers the list, and the panel's fit gate does not measure
          side room (see `panelFitFor`), so the panel simply does not exist
          below `md`. */}
      {isMobile ? null : (
        <MentionPreviewPanel
          panelRef={previewPanelRef}
          listRef={listRef}
          activeIndex={activeIndex}
          title={previewTitle(items, activeIndex, slashTrigger)}
          preview={activePreview}
          disabledReason={activeDisabledReason}
        />
      )}
    </>
  );
}

/** The preview is beside the list, so it names the command it describes. */
function previewTitle(
  items: ReadonlyArray<ComposerPickerItem>,
  activeIndex: number,
  slashTrigger: ComposerSlashTrigger | null,
): string | null {
  const active = activeIndex < 0 ? undefined : items.at(activeIndex);
  if (active?.kind !== "slash") return null;
  return `${slashTrigger ?? "/"}${active.command.name}`;
}

function menuListMaxHeightClass(
  kind: "mention" | "slash" | null,
  step: MentionFlowStep,
): string {
  if (kind !== "mention") return "max-h-[min(50vh,16rem)]";
  return step.kind === "provider" ? "max-h-[70vh]" : "max-h-[min(60vh,25rem)]";
}

/**
 * How tall the menu has to be to show its first `COMPOSER_MENU_ROWS_ABOVE_ROW`
 * result rows, from its top, as laid out with the list unscrolled; all of it
 * when it has fewer rows than that, or none.
 */
function firstRowsHeight(menu: HTMLElement): number {
  const top = menu.getBoundingClientRect().top;
  const list = menu.querySelector<HTMLElement>('[role="listbox"]');
  if (list === null) return menu.scrollHeight;
  const rows = list.querySelectorAll<HTMLElement>('[role="option"]');
  const last =
    rows.length === 0
      ? null
      : rows.item(Math.min(rows.length, COMPOSER_MENU_ROWS_ABOVE_ROW) - 1);
  if (last === null) {
    return list.getBoundingClientRect().top - top + list.scrollHeight;
  }
  return last.getBoundingClientRect().bottom + list.scrollTop - top;
}

function activeDialogContentShard(): HTMLElement | null {
  const activeElement = document.activeElement;
  if (activeElement instanceof HTMLElement) {
    const activeDialog = activeElement.closest<HTMLElement>(
      '[data-slot="dialog-content"]',
    );
    if (activeDialog !== null) return activeDialog;
  }

  const dialogs = document.querySelectorAll<HTMLElement>(
    '[data-slot="dialog-content"]',
  );
  if (dialogs.length === 0) return null;
  return dialogs[dialogs.length - 1];
}

interface RenderedItem {
  readonly id: string;
  readonly node: ReactNode;
  readonly disabledReason: string | null;
}

function renderPickerItem(
  item: ComposerPickerItem,
  index: number,
  menuId: string,
  trigger: ComposerSlashTrigger,
): RenderedItem {
  return {
    id: composerMenuOptionId(menuId, index),
    node:
      item.kind === "mention" ? (
        <MentionMenuItem entry={item.entry} />
      ) : (
        <SlashMenuItem command={item.command} trigger={trigger} />
      ),
    // One reader for both kinds - the store blocks a disabled row's commit
    // through this same predicate, and a second hand-written answer here is
    // how a held mention row rendered as actionable while Enter did nothing.
    disabledReason: pickerItemDisabledReason(item),
  };
}

/**
 * Inert rows still take the highlight as you arrow past them - skipping them
 * makes the selection look like it teleports - but at a weaker weight so
 * "selected" never reads as "actionable".
 */
function rowHighlightClass(isActive: boolean, disabled: boolean): string {
  if (!isActive) return "";
  return disabled
    ? "bg-foreground/5"
    : "bg-row-highlight inset-ring inset-ring-row-cue";
}

interface ComposerMenuBodyProps {
  readonly renderedItems: ReadonlyArray<RenderedItem>;
  readonly loading: boolean;
  readonly loadFailed: boolean;
  readonly emptyLabel: string;
  readonly activeIndex: number;
  readonly pickerStore: ComposerPickerStore;
  /**
   * A status row appended BELOW the rows - `Searching GitHub…` while busy, or
   * a plain failure statement. Distinct from `loading`, which means "nothing
   * to show yet": local results are never blocked on a remote search, so this
   * covers the wait (or reports the failure) without the list collapsing.
   */
  readonly appendedStatus: MentionStepChromeStatus | null;
}

function ComposerMenuBody(props: ComposerMenuBodyProps): ReactNode {
  const {
    renderedItems,
    loading,
    loadFailed,
    emptyLabel,
    activeIndex,
    pickerStore,
    appendedStatus,
  } = props;
  const loadingRow = (
    <div className="flex items-center gap-2 px-3 py-2 text-ui-xs text-muted-foreground">
      <AgentSpinningDots
        testId={undefined}
        variant="orbit"
        className={undefined}
        tone="muted"
      />
      Loading…
    </div>
  );
  if (loading && renderedItems.length === 0) return loadingRow;
  // A failed catalog load with nothing to show is an error state, not an
  // empty result - "No commands match" would misreport a provider failure
  // as a legitimately empty catalog.
  if (loadFailed && renderedItems.length === 0) {
    return (
      <div className="flex items-center justify-between gap-2 px-3 py-2 text-ui-xs text-muted-foreground">
        <span className="min-w-0 truncate">{LOAD_FAILED_LABEL}</span>
        <Button
          type="button"
          variant="muted"
          size="xs"
          className="-my-1 shrink-0 opacity-70"
          onMouseDown={(event) => {
            event.preventDefault();
          }}
          onClick={() => {
            pickerStore.getState().retryLoad?.();
          }}
        >
          Retry
        </Button>
      </div>
    );
  }
  const statusRow =
    appendedStatus === null ? null : (
      <MentionStepChromeStatusRow
        label={appendedStatus.label}
        busy={appendedStatus.busy}
      />
    );
  if (renderedItems.length === 0) {
    // `appendedStatus` is non-null while a remote search is in flight OR after
    // one failed, and "No pull requests match" is a SETTLED claim - true in
    // neither state, so the verdict waits.
    return (
      <>
        {appendedStatus === null ? (
          <div className="px-3 py-2 text-center text-ui-xs text-muted-foreground">
            {emptyLabel}
          </div>
        ) : null}
        {statusRow}
      </>
    );
  }
  const rows = renderedItems.map((item, index) => {
    const disabled = item.disabledReason !== null;
    const isActive = index === activeIndex;
    return (
      <div
        key={item.id}
        id={item.id}
        role="option"
        tabIndex={-1}
        aria-selected={isActive}
        aria-disabled={disabled}
        data-active={isActive}
        data-disabled={disabled}
        className={cn(
          "px-2 py-0.5 text-ui-sm outline-none",
          disabled ? "cursor-default opacity-50" : "cursor-pointer",
          rowHighlightClass(isActive, disabled),
        )}
        onMouseEnter={() => {
          pickerStore.getState().setActiveIndex(index);
        }}
        onMouseDown={(event) => {
          event.preventDefault();
          if (disabled) return;
          const state = pickerStore.getState();
          state.setActiveIndex(index);
          state.commitActiveItem();
        }}
      >
        {item.node}
        {item.disabledReason === null ? null : (
          // `aria-disabled` says a row is unavailable but never why, and the
          // preview panel that carries the reason is `aria-hidden` and drops
          // out of view entirely when it cannot fit. Without this the reason
          // reaches no screen reader at all.
          <span className="sr-only">{`Disabled. ${item.disabledReason}`}</span>
        )}
      </div>
    );
  });
  if (loading) {
    return (
      <>
        {rows}
        {loadingRow}
      </>
    );
  }
  return (
    <>
      {rows}
      {statusRow}
    </>
  );
}

/** Out of a mention category, in the header, which the list scrolls under. */
function MentionBackButton(props: {
  readonly pickerStore: ComposerPickerStore;
}): ReactNode {
  const { pickerStore } = props;
  return (
    <Button
      type="button"
      variant="muted"
      size="sm"
      className="-ml-1.5"
      aria-label="Back to mentions"
      // The caret stays in the editor, and with it a phone's keyboard.
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        pickerStore.getState().goBack();
      }}
    >
      <ChevronLeft data-icon="inline-start" />
      Mentions
    </Button>
  );
}

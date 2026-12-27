import {
  use,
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
import {
  autoUpdate,
  computePosition,
  getOverflowAncestors,
} from "@floating-ui/dom";

import { useComposerFocusSurfaceId } from "@/components/home/composer/composer-focus-surface-context";

import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { usePaneFocusedWhileOpen } from "@/components/epic-tabs/pane-visibility-context";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { DialogOverlayBoundaryContext } from "@/providers/dialog-overlay-boundary-context";
import {
  type MentionFlowStep,
  type MentionMenuCopy,
  type MentionStepChrome,
  type MentionStepChromeStatus,
} from "@/lib/composer/mentions";
import type { MentionPreview } from "@/lib/composer/types";
import { AsleepSandboxContext } from "@/lib/host/asleep-sandbox-context";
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
  registerComposerMenuElement,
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
import { useDismissMenuOnPhone } from "./use-dismiss-menu-on-phone";
import { ZERO_DOM_RECT } from "./zero-dom-rect";

const SLASH_MENU_COPY = {
  header: "Slash commands",
  empty: "No matching commands",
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
  readonly anchorElement: Element | null;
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
  anchorElement: Element | null;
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
    anchorElement: state.anchorElement,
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
    anchorElement,
  } = slice;
  const presented = usePaneFocusedWhileOpen(open);

  const baseMenuId = useId();
  const menuId = listboxId ?? `${baseMenuId}-menu`;

  if (!presented) return null;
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
      anchorElement={anchorElement}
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
  readonly anchorElement: Element | null;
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
    anchorElement,
    menuId,
  } = props;
  const composerId = useComposerFocusSurfaceId();
  const listRef = useRef<HTMLDivElement | null>(null);
  const floatingRef = useRef<HTMLDivElement | null>(null);
  const previewPanelRef = useRef<HTMLDivElement | null>(null);
  const isMobile = useIsMobileViewport();
  useDismissMenuOnPhone(() => pickerStore.getState().dismiss?.());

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

  const showEmptyLabelWithItems = useMemo(
    () =>
      kind === "mention" &&
      items.length === 1 &&
      items[0].kind === "mention" &&
      items[0].entry.action.kind === "back",
    [items, kind],
  );

  const chrome = kind === "mention" ? stepChrome : null;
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

  // Floating-ui positioning. The caret rect can be unavailable at open, so
  // recompute placement on each update and let the middleware keep the menu
  // inside the usable viewport. The menu never occupies the strip the
  // software keyboard covers: the keyboard inset is read on every pass, and a
  // keyboard opening or closing - which moves nothing `autoUpdate` observes -
  // repositions it too. On the focus layout's one row it keeps clear of the
  // row as well, and elsewhere on a phone of the line being typed when it opens
  // above it, while two rows fit there (`clearOfRow`).
  useLayoutEffect(() => {
    const floating = floatingRef.current;
    if (floating === null) return;
    registerComposerMenuElement(pickerStore, floating);

    const virtualReference = {
      getBoundingClientRect: (): DOMRect => {
        const rect = pickerStore.getState().clientRect?.() ?? null;
        return rect ?? ZERO_DOM_RECT;
      },
      ...(anchorElement === null ? {} : { contextElement: anchorElement }),
    };

    const reposition = (): void => {
      const edges = readComposerMenuReservedEdges();
      const caret = pickerStore.getState().clientRect?.() ?? null;
      const placement = initialComposerMenuPlacement(
        caret,
        window.innerHeight,
        edges,
      );
      const row = replyRow?.current?.getBoundingClientRect() ?? null;
      const typedLine = isMobile && placement === "top-start" ? caret : null;
      const keptClear = row ?? typedLine;
      const reserved =
        keptClear === null
          ? edges
          : clearOfRow(
              edges,
              keptClear.top,
              window.innerHeight,
              firstRowsHeight(floating),
            );
      void computePosition(virtualReference, floating, {
        placement,
        middleware: composerMenuMiddleware(reserved),
      }).then(({ x, y }) => {
        floating.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(
          y,
        )}px, 0)`;
      });
    };

    // Only a scroll may close the menu. The first placement and layout changes
    // can read rects from a box that is still being laid out.
    const scrollers =
      anchorElement === null
        ? []
        : [anchorElement, ...getOverflowAncestors(anchorElement)];
    const dismissIfScrolledAway = (): void => {
      if (anchorElement === null) return;
      const state = pickerStore.getState();
      const caret = state.caretRect?.() ?? state.clientRect?.() ?? null;
      if (caret === null || !isCaretClippedByScroller(caret, anchorElement)) {
        return;
      }
      if (state.dismiss !== null) state.dismiss();
      else state.close();
    };
    reposition();
    const stopAutoUpdate = autoUpdate(virtualReference, floating, reposition);
    const unsubscribeKeyboard = subscribeNativeKeyboardState(reposition);
    // `autoUpdate` observes ancestors of `contextElement`, not `anchorElement`
    // itself; multiline answer editors scroll on the root node itself.
    anchorElement?.addEventListener("scroll", reposition, { passive: true });
    for (const scroller of scrollers) {
      scroller.addEventListener("scroll", dismissIfScrolledAway, {
        passive: true,
      });
    }
    return () => {
      registerComposerMenuElement(pickerStore, null);
      anchorElement?.removeEventListener("scroll", reposition);
      for (const scroller of scrollers) {
        scroller.removeEventListener("scroll", dismissIfScrolledAway);
      }
      stopAutoUpdate();
      unsubscribeKeyboard();
    };
  }, [pickerStore, replyRow, isMobile, anchorElement]);

  // Pressing Escape while focus sits on menu chrome (after Shift+Tab to
  // Filter/Refresh, with no child popover open) dismisses the menu and returns
  // focus to the editor, matching Escape inside the editor itself. Capture on
  // `window` so Radix Tooltip's `document` capture listener on a focused
  // chrome button does not swallow the first Escape. Radix's open Filter
  // popover portals to `document.body`, outside `floating`, so Escape there
  // continues to close only the popover.
  useEffect(() => {
    const floating = floatingRef.current;
    if (floating === null) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (!(event.target instanceof Node) || !floating.contains(event.target)) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      const state = pickerStore.getState();
      state.focusEditor?.(null);
      if (state.dismiss !== null) state.dismiss();
      else state.close();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [pickerStore]);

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
        // keyboard (see `isWithinTextEntryPopup`), and focus moves into it
        // stay within the owning answer editor surface.
        data-text-entry-popup=""
        data-composer-menu-owner={composerId ?? undefined}
        // top-0/left-0 so floating-ui's translate3d is the source of truth.
        // Width fits content (w-max) so short menus stay compact and long command
        // names render in full, with a comfortable floor (min-w) and a
        // viewport-aware ceiling (max-w) past which items truncate. floating-ui's
        // shift() clamps the grown menu inside the usable viewport horizontally
        // and vertically, and size() writes a max-height no taller than that
        // area, which the column layout takes out of the list (CLAUDE.md
        // sizing).
        className="pointer-events-auto fixed top-0 left-0 z-50 flex w-max min-w-[min(90vw,16rem)] max-w-[min(90vw,26rem)] flex-col overflow-hidden rounded-xl border border-border/70 bg-popover text-popover-foreground shadow-lg"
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
            <div className="min-w-0 truncate text-overline font-medium uppercase text-muted-foreground/70">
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
          // The first menu (mention categories, slash commands) stays compact:
          // tall enough for the full category roster without a scrollbar,
          // while typed-query results scroll behind the cap. A provider
          // submenu gets more room than root - several providers (files, the
          // GitHub sections) fill their 25-row result limit routinely, and a
          // roster reads better with more of it on screen - and its cap is
          // viewport-relative per the repo's fluid-sizing rule, so a taller
          // display shows more of the list instead of scrolling it behind a
          // fixed ceiling.
          className={cn(
            "min-h-0 overflow-y-auto py-1",
            kind === "mention" && step.kind === "provider"
              ? "max-h-[70vh]"
              : "max-h-[min(50vh,16rem)]",
          )}
        >
          {chrome === null ? null : <MentionStepChromeBanner chrome={chrome} />}
          <ComposerMenuBody
            renderedItems={renderedItems}
            loading={loading}
            loadFailed={loadFailed}
            emptyLabel={emptyLabel}
            showEmptyLabelWithItems={showEmptyLabelWithItems}
            activeIndex={activeIndex}
            pickerStore={pickerStore}
            composerId={composerId}
            appendedStatus={chrome?.appendedStatus ?? null}
          />
          <AsleepSandboxRow />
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
          preview={activePreview}
          disabledReason={activeDisabledReason}
        />
      )}
    </>
  );
}

/** Says that the list is what was read before the sandbox went to sleep. */
function AsleepSandboxRow(): ReactNode {
  const asleep = use(AsleepSandboxContext);
  if (asleep === null || !asleep.listsFromIt) return null;
  return (
    <div className="px-3 py-2 text-ui-xs text-muted-foreground/80">
      The rest is listed once {asleep.name} is running.
    </div>
  );
}

/**
 * Whether `caret` has scrolled completely outside `anchorElement` itself or
 * a non-zero clipping scroll ancestor, so the portalled menu would otherwise
 * float over unrelated rows.
 */
function isCaretClippedByScroller(
  caret: DOMRect,
  anchorElement: Element,
): boolean {
  if (caret.width === 0 && caret.height === 0) return false;
  const containers: Array<Element | Window | VisualViewport> = [
    anchorElement,
    ...getOverflowAncestors(anchorElement),
  ];
  for (const container of containers) {
    if (!(container instanceof Element)) continue;
    const rect = container.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    if (
      caret.bottom <= rect.top ||
      caret.top >= rect.bottom ||
      caret.right <= rect.left ||
      caret.left >= rect.right
    ) {
      return true;
    }
  }
  return false;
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
  if (!isActive) return "hover:bg-accent/40";
  return disabled ? "bg-accent/25" : "bg-accent/60";
}

interface ComposerMenuBodyProps {
  readonly renderedItems: ReadonlyArray<RenderedItem>;
  readonly loading: boolean;
  readonly loadFailed: boolean;
  readonly emptyLabel: string;
  readonly showEmptyLabelWithItems: boolean;
  readonly activeIndex: number;
  readonly pickerStore: ComposerPickerStore;
  readonly composerId: string | null;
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
    showEmptyLabelWithItems,
    activeIndex,
    pickerStore,
    composerId,
    appendedStatus,
  } = props;
  const loadingRow = (
    <div className="flex items-center gap-2 px-3 py-2 text-ui-xs text-muted-foreground/80">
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
  // empty result - "No matching commands" would misreport a provider failure
  // as a legitimately empty catalog.
  if (loadFailed && renderedItems.length === 0) {
    return (
      <div className="flex items-center justify-between gap-2 px-3 py-2 text-ui-xs text-muted-foreground/80">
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
    // Same rule as the Back-row-only branch below: a settled "nothing matched"
    // must not be shown beside a search that has not answered yet.
    return (
      <>
        {appendedStatus === null ? emptyRow(emptyLabel, false) : null}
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
          "flex items-center px-2 py-0.5 text-ui-sm outline-none pointer-coarse:min-h-11",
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
          // Return focus to the editor before committing when focus sits in
          // menu chrome or its filter popover (e.g. Shift+Tab to Filter then
          // clicking Back, which unmounts the chrome and would otherwise
          // strand focus on `document.body`).
          if (isFocusInOwnedMenu(composerId)) {
            state.focusEditor?.(null);
          }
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
  if (showEmptyLabelWithItems) {
    // `appendedStatus` is non-null while a remote search is in flight OR after
    // one failed, and "No matching pull requests" is a SETTLED claim - true in
    // neither state. Rendering both at once told the user nothing matched and
    // that the search was still running, in that order - so the
    // honest-but-premature verdict is the one that waits.
    return (
      <>
        {rows}
        {appendedStatus === null ? emptyRow(emptyLabel, true) : null}
        {statusRow}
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

/**
 * Whether DOM focus currently sits inside this composer's mention menu or its
 * filter popover.
 */
function isFocusInOwnedMenu(composerId: string | null): boolean {
  const active = document.activeElement;
  if (!(active instanceof Element)) return false;
  const owned = active.closest<HTMLElement>("[data-composer-menu-owner]");
  if (owned !== null) {
    return composerId === null
      ? true
      : owned.getAttribute("data-composer-menu-owner") === composerId;
  }
  return active.closest('[data-slot="composer-menu"]') !== null;
}

function emptyRow(emptyLabel: string, centered: boolean): ReactNode {
  return (
    <div
      className={cn(
        "px-3 py-2 text-ui-xs text-muted-foreground/80",
        centered ? "text-center" : undefined,
      )}
    >
      {emptyLabel}
    </div>
  );
}

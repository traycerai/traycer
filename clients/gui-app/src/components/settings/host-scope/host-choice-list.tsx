import { usePricedPress } from "@/components/host/priced-press";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import {
  ArrowLeft,
  Box,
  Check,
  ChevronRight,
  LayoutGrid,
  Laptop,
  Monitor,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Command, CommandInput } from "@/components/ui/command";
import { isCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import { listNavigationKey } from "@/lib/keybindings/list-navigation-key";
import { cn } from "@/lib/utils";
import { HostChoiceFilters } from "./host-choice-filters";
import type { HostChoice, HostTypeFilter } from "./host-choice-model";
import { HostChoiceResults } from "./host-choice-results";
import {
  HOST_PICKER_ACTION_ICON,
  HOST_PICKER_ACTION_ROW,
} from "./host-picker-action-row";
import { sameChoice, useHostChoiceGestures } from "./use-host-choice-gestures";
import {
  HostChoiceFooterCardContext,
  type HostChoiceFooterCard,
} from "./host-choice-footer-card";
import { useHostChoiceInfo } from "./use-host-choice-info";
import { useHostChoiceRows } from "./use-host-choice-rows";

interface HostChoiceListProps {
  readonly choices: readonly HostChoice[];
  readonly selectedId: string | null;
  readonly recentIds: readonly string[];
  readonly heading: string;
  readonly alwaysShowSearch: boolean;
  readonly onChoose: (hostId: string) => void;
  readonly onDismiss: () => void;
  /** Primary content only. The option owns detail, consequence, selection and gestures. */
  readonly renderRow: ((choice: HostChoice) => ReactNode) | null;
  readonly renderAction?: (choice: HostChoice) => ReactNode;
  readonly getRowDetails?: (choice: HostChoice) => string | null;
  readonly footer: ReactNode;
  /**
   * The picker's refresh button, which re-reads what this list shows; `null`
   * when it has none to offer.
   */
  readonly refreshControl: ReactNode;
}

function DefaultHostContent({
  choice,
}: {
  readonly choice: HostChoice;
}): ReactNode {
  let glyph: ReactNode = (
    <Monitor aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
  );
  if (choice.kind !== "computer")
    glyph = (
      <Box aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
    );
  else if (choice.local)
    glyph = (
      <Laptop aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
    );
  return (
    <span className="flex min-w-0 items-center gap-2">
      {glyph}
      <span data-slot="host-choice-name" className="min-w-0 truncate">
        {choice.name}
      </span>
    </span>
  );
}

function localComputerId(choices: readonly HostChoice[]): string | null {
  const local = choices.find((row) => row.kind === "computer" && row.local);
  if (!local) return null;
  return choices.some(
    (row) => row.kind === "computer" && row.hostId !== local.hostId,
  )
    ? local.hostId
    : null;
}

function compactCue(choice: HostChoice): string | null {
  if (choice.local && choice.compactLabel === "This computer") return null;
  if (choice.compactLabel !== undefined) return choice.compactLabel;
  if (choice.offline) return "Offline";
  if (choice.disabled) return "Unavailable";
  return null;
}

function HostChoiceCue(props: {
  readonly choice: HostChoice;
  readonly extra: string | null;
}): ReactNode {
  const { choice, extra } = props;
  const wake = choice.wakeLabel;
  const cue = wake ?? compactCue(choice);
  const detail = [
    choice.local &&
    choice.kind === "computer" &&
    !choice.detail?.includes("This computer") &&
    choice.name !== "This computer"
      ? "This computer"
      : null,
    choice.detail,
    choice.consequence ?? wake,
    extra,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <>
      {cue ? (
        <span
          data-slot="host-choice-cue"
          aria-hidden={detail ? true : undefined}
          className={cn(
            "shrink-0 text-ui-xs",
            wake
              ? "relative max-w-[65%] text-end whitespace-nowrap text-muted-foreground"
              : "max-w-[45%]",
            // What tells two rows apart is never cut.
            !wake &&
              (choice.identityCue === true
                ? "text-end wrap-anywhere whitespace-normal text-foreground"
                : "truncate text-muted-foreground"),
          )}
        >
          {wake ? (
            <>
              <span
                data-host-wake=""
                className="peer block overflow-hidden data-overflow:invisible"
              >
                {choice.wakeCue ?? wake}
              </span>
              <span className="absolute inset-0 hidden peer-data-overflow:block">
                Wake details…
              </span>
            </>
          ) : (
            cue
          )}
        </span>
      ) : null}
      {detail ? (
        <span className="sr-only" data-slot="host-choice-description">
          {detail}
        </span>
      ) : null}
    </>
  );
}

/** What a pick of a paid row starts paying for, for the eye: the description says it too. */
function HostChoicePrice(props: {
  readonly choice: HostChoice;
  readonly phone: boolean;
}): ReactNode {
  const offer = props.choice.wakeOffer ?? null;
  if (props.phone || offer === null || !offer.priced) return null;
  return (
    <span
      aria-hidden
      data-slot="host-choice-price"
      className="ps-5.5 text-ui-xs wrap-anywhere whitespace-normal text-muted-foreground"
    >
      {offer.cost}
    </span>
  );
}

/** Arrow navigation scrolls this list, even when the enclosing menu or dialog can scroll too. */
function revealChoice(viewport: HTMLElement, id: string): void {
  const option = viewport.ownerDocument.getElementById(id);
  if (!option) return;
  const item = option.getBoundingClientRect();
  const bounds = viewport.getBoundingClientRect();
  if (item.top < bounds.top) viewport.scrollTop += item.top - bounds.top;
  else if (item.bottom > bounds.bottom)
    viewport.scrollTop += item.bottom - bounds.bottom;
}

function printableKey(event: KeyboardEvent<HTMLElement>): boolean {
  return (
    event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey
  );
}

function canInspect(event: KeyboardEvent<HTMLDivElement>): boolean {
  if (
    event.key !== "ArrowRight" ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey
  )
    return false;
  const target = event.target;
  return (
    !(target instanceof HTMLInputElement) ||
    (target.selectionStart === target.value.length &&
      target.selectionEnd === target.value.length)
  );
}

function hostCountLabel(count: number, searching: boolean): string {
  if (searching) return `${count} ${count === 1 ? "match" : "matches"}`;
  return `${count} ${count === 1 ? "host" : "hosts"}`;
}

function navigationKey(event: KeyboardEvent<HTMLElement>, inList: boolean) {
  const key = listNavigationKey(event);
  if (key === "ArrowUp" || key === "ArrowDown") return key;
  if (inList && (key === "Home" || key === "End")) return key;
  return null;
}

function HostChoiceHeading(props: {
  readonly heading: string;
  readonly expanded: boolean;
  readonly countLabel: string;
  readonly onBack: () => void;
  /** Close and refresh sit at the header's end: it keeps clear of them. */
  readonly hasRefresh: boolean;
}): ReactNode {
  if (!props.heading && !props.expanded) return null;
  return (
    <div
      className={cn(
        props.heading && props.hasRefresh ? "pe-16" : "pe-9",
        "flex shrink-0 items-center gap-1 py-1.5",
        // The title, or the back arrow's glyph, starts on the rows' icon column.
        props.expanded ? "ps-1.75" : "ps-3",
      )}
    >
      {props.expanded ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Back to shortlist"
          onClick={props.onBack}
        >
          <ArrowLeft aria-hidden />
        </Button>
      ) : null}
      {props.heading ? (
        <h3 className="min-w-0 text-ui-sm font-semibold wrap-anywhere">
          {props.heading}
        </h3>
      ) : null}
      {props.expanded ? (
        <span
          role="status"
          className="ms-auto shrink-0 ps-2 text-ui-xs text-muted-foreground"
        >
          {props.countLabel}
        </span>
      ) : null}
    </div>
  );
}

/**
 * The refresh button and Close, last in the document so the popover opens on
 * the search field. With a header they sit at its end; without one the button
 * has a row of its own above the list, never over the search or a row.
 */
function HostChoiceEndControls(props: {
  readonly heading: string;
  readonly expanded: boolean;
  readonly refreshControl: ReactNode;
  readonly onDismiss: () => void;
}): ReactNode {
  const close = props.heading ? (
    <Button
      type="button"
      aria-label="Close picker"
      variant="ghost"
      size="icon-xs"
      onClick={props.onDismiss}
    >
      <X aria-hidden />
    </Button>
  ) : null;
  if (props.refreshControl === null && close === null) return null;
  if (props.heading || props.expanded) {
    return (
      <div
        data-slot="host-choice-end-controls"
        className="absolute end-1 top-1 flex items-center gap-1"
      >
        {props.refreshControl}
        {close}
      </div>
    );
  }
  return (
    <div
      data-slot="host-choice-refresh"
      className="order-first flex shrink-0 justify-end px-1 pt-1"
    >
      {props.refreshControl}
    </div>
  );
}

function HostChoiceListFeedback(props: {
  readonly empty: boolean;
  readonly expanded: boolean;
  readonly showHint: boolean;
  readonly clear: () => void;
}): ReactNode {
  if (props.empty) {
    return (
      <div
        className="shrink-0 px-3 py-2 text-ui-sm text-muted-foreground"
        role="status"
      >
        {props.expanded ? "No hosts match." : "No available hosts."}
        {props.expanded ? (
          <Button type="button" size="xs" variant="link" onClick={props.clear}>
            Clear search and filters
          </Button>
        ) : null}
      </div>
    );
  }
  if (!props.showHint) return null;
  return (
    <p
      role="status"
      className="shrink-0 px-3 py-1 text-ui-xs text-muted-foreground"
    >
      Choose a host with ↑ or ↓, then press Enter.
    </p>
  );
}

/** Inner picker only. The enclosing popover, sheet or menu owns open state and focus restoration. */
export function HostChoiceList(props: HostChoiceListProps): ReactNode {
  const { choices, selectedId, recentIds, getRowDetails } = props;
  const localId = useMemo(() => localComputerId(choices), [choices]);
  const [search, setSearch] = useState("");
  const [searchFocused, setSearchFocused] = useState(false);
  const [browse, setBrowse] = useState(false);
  const [filter, setFilter] = useState<HostTypeFilter>("all");
  const [ownerKey, setOwnerKey] = useState<string | null>(null);
  const expanded = browse || search.trim() !== "";
  const { rows, hasMore } = useHostChoiceRows({
    choices,
    selectedId,
    recentIds,
    search,
    expanded,
    filter,
    ownerKey,
  });
  const showSearch =
    props.alwaysShowSearch ||
    hasMore ||
    browse ||
    search !== "" ||
    searchFocused;
  const listId = useId();
  const optionId = (id: string): string =>
    `${listId}-${encodeURIComponent(id)}`;
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const focusResults = useRef(false);
  const [review, setReview] = useState<HostChoice | null>(null);
  if (review) {
    const live = rows.find((row) => row.hostId === review.hostId);
    if (!sameChoice(review, live) || live?.wakeLabel !== review.wakeLabel)
      setReview(null);
  }

  // A paid row names its price, and a pick that began on it wakes. The first
  // pick of one whose price is not known says so, for the next to answer.
  const phone = useIsMobileViewport();
  const press = usePricedPress();

  function offerOnScreen(row: HostChoice): string | null {
    const offer = row.wakeOffer ?? null;
    return offer !== null && (offer.priced || review?.hostId === row.hostId)
      ? offer.key
      : null;
  }

  function bringsUpOffer(hostId: string): boolean {
    const row = rows.find((candidate) => candidate.hostId === hostId);
    if (phone || !row?.wakeOffer) return false;
    if (press.answersOffer(offerOnScreen(row))) return false;
    if (review?.hostId !== hostId) {
      if (gestures.active?.hostId !== hostId) gestures.clearIntent();
      press.offerBroughtUp();
      setReview(row);
    }
    return true;
  }

  function choose(hostId: string): void {
    info.dismiss();
    if (bringsUpOffer(hostId)) return;
    const option = list.current?.ownerDocument.getElementById(optionId(hostId));
    const wake = option?.querySelector<HTMLElement>("[data-host-wake]");
    // Only a disclosure that cannot fit needs a second gesture. Check the
    // live size too, in case the viewport changed before resize delivery.
    if (
      wake &&
      (wake.hasAttribute("data-overflow") ||
        wake.scrollWidth > wake.clientWidth) &&
      review?.hostId !== hostId
    ) {
      // A click preserves search focus. Enter must not retain the old
      // arrow destination while this row's terms are displayed.
      if (gestures.active?.hostId !== hostId) gestures.clearIntent();
      setReview(rows.find((row) => row.hostId === hostId) ?? null);
      return;
    }
    setReview(null);
    props.onChoose(hostId);
  }

  const gestures = useHostChoiceGestures({
    rows,
    search,
    selectedId,
    shortlist: !expanded,
    onChoose: choose,
  });
  // Composer details can scan the full inventory. The option and its card
  // share one lookup per displayed choice, independent of hover and focus.
  const readDetails = useMemo(() => {
    if (!getRowDetails) return undefined;
    const details = new Map(rows.map((row) => [row, getRowDetails(row)]));
    return (row: HostChoice) => details.get(row) ?? null;
  }, [rows, getRowDetails]);
  const closeFooterCard = useRef<(() => void) | null>(null);
  const info = useHostChoiceInfo({
    rows,
    getRowDetails: readDetails,
    onInspect: () => {
      closeFooterCard.current?.();
      gestures.clearIntent();
      setReview(null);
    },
  });
  const footerCard: HostChoiceFooterCard = {
    opened: (close) => {
      info.dismiss();
      closeFooterCard.current = close;
    },
    closed: (close) => {
      if (closeFooterCard.current === close) closeFooterCard.current = null;
    },
  };
  const { active } = gestures;
  const activeId = active && optionId(active.hostId);

  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = 0;
  }, [browse, filter, ownerKey, search]);

  useLayoutEffect(() => {
    if (focusResults.current) {
      focusResults.current = false;
      (isCoarsePointer()
        ? list.current
        : (input.current ?? list.current)
      )?.focus({ preventScroll: true });
    }
  });

  useEffect(() => {
    // Radix dismisses on document capture, before the list's React key handler.
    // An overlay portalled out of this list keeps its own Escape.
    const node = root.current;
    const view = node?.ownerDocument.defaultView;
    if (!node || !view) return;
    const protectEscape = (event: globalThis.KeyboardEvent): void => {
      if (
        event.key !== "Escape" ||
        !(event.target instanceof Node) ||
        !node.contains(event.target)
      )
        return;
      if (event.isComposing) event.stopPropagation();
      else event.preventDefault();
    };
    view.addEventListener("keydown", protectEscape, true);
    return () => view.removeEventListener("keydown", protectEscape, true);
  }, []);

  function changeSearch(value: string): void {
    info.dismiss();
    setReview(null);
    gestures.editSearch();
    setSearch(value);
  }

  function resetInteraction(): void {
    info.dismiss();
    setReview(null);
    gestures.clearIntent();
  }

  function resetFilters(toBrowse: boolean): void {
    resetInteraction();
    setSearch("");
    setFilter("all");
    setOwnerKey(null);
    setBrowse(toBrowse);
    focusResults.current = true;
  }

  function dismissTopLayer(): void {
    info.dismiss();
    if (info.inspecting) return;
    if (review) setReview(null);
    else if (expanded) resetFilters(false);
    else props.onDismiss();
  }

  function handleBlur(event: FocusEvent<HTMLDivElement>): void {
    if (event.target !== input.current && event.target !== list.current) return;
    const next = event.relatedTarget;
    if (
      next instanceof Element &&
      next.closest(
        '[data-slot="host-choice-info"], [data-slot="host-choice-card"]',
      )
    )
      return;
    info.dismiss();
  }

  function handleKeys(event: KeyboardEvent<HTMLDivElement>): void {
    // A portalled child (e.g. the owner selector) still bubbles through this React tree.
    event.stopPropagation();
    if (
      !(event.target instanceof Node) ||
      !event.currentTarget.contains(event.target) ||
      event.nativeEvent.isComposing
    )
      return;
    if (event.key === "Escape") {
      event.preventDefault();
      dismissTopLayer();
      return;
    }
    if (event.target !== input.current && event.target !== list.current) return;

    if (event.key === "Tab") {
      info.dismiss();
      return;
    }
    if (
      info.inspecting &&
      (event.key === "PageUp" || event.key === "PageDown")
    ) {
      event.preventDefault();
      info.scrollPage(event.key);
      return;
    }
    handleResultKey(event);
  }

  function handleResultKey(event: KeyboardEvent<HTMLDivElement>): void {
    if (active && canInspect(event)) {
      event.preventDefault();
      info.showForKeyboard(active);
      return;
    }
    if (event.key === "Enter") {
      press.reset();
      if (info.inspecting) event.preventDefault();
      else gestures.enter(event);
      return;
    }
    const key = navigationKey(event, event.target === list.current);
    if (key !== null) {
      event.preventDefault();
      info.dismiss();
      setReview(null);
      const row = gestures.navigate(key, info.keyboardOrigin);
      if (row !== null && list.current)
        revealChoice(list.current, optionId(row.hostId));
    } else if (event.target === list.current && printableKey(event)) {
      event.preventDefault();
      focusResults.current = true;
      changeSearch(search + event.key);
    }
  }

  const countLabel = hostCountLabel(rows.length, search.trim() !== "");
  return (
    <Command
      label="Search hosts"
      variant="embedded"
      selection="flat"
      shouldFilter={false}
      data-host-browse={expanded || undefined}
      className="relative h-auto min-h-0 data-host-browse:grow max-h-(--radix-popover-content-available-height,75dvh) overflow-y-auto overscroll-contain [overflow-anchor:none]"
    >
      <div
        ref={root}
        role="presentation"
        className="contents"
        onBlur={handleBlur}
        onKeyDown={handleKeys}
        onKeyUp={(event) => event.stopPropagation()}
      >
        <HostChoiceHeading
          heading={props.heading}
          expanded={expanded}
          countLabel={countLabel}
          onBack={() => resetFilters(false)}
          hasRefresh={props.refreshControl !== null}
        />
        {showSearch ? (
          <CommandInput
            ref={input}
            asChild
            value={search}
            onValueChange={changeSearch}
            placeholder="Search computers and sandboxes"
          >
            <input
              aria-controls={listId}
              onFocus={() => setSearchFocused(true)}
              onBlur={() => setSearchFocused(false)}
              aria-activedescendant={activeId}
              aria-describedby={info.detailsId}
            />
          </CommandInput>
        ) : null}
        {expanded ? (
          <HostChoiceFilters
            choices={choices}
            filter={filter}
            ownerKey={ownerKey}
            onFilter={(next) => {
              resetInteraction();
              setBrowse(true);
              setFilter(next);
            }}
            onOwner={(next) => {
              resetInteraction();
              setBrowse(true);
              setOwnerKey(next);
            }}
          />
        ) : null}
        <HostChoiceResults
          list={list}
          listId={listId}
          activeId={activeId}
          detailsId={info.detailsId}
          showSearch={showSearch}
          rows={rows}
          review={review}
          onScroll={info.dismiss}
        >
          {rows.map((choice) => {
            const selected = choice.hostId === selectedId;
            const current = selected || undefined;
            const highlighted = active?.hostId === choice.hostId;
            const reviewing = review?.hostId === choice.hostId;
            return (
              <div
                key={choice.hostId}
                data-slot="host-choice-row"
                data-highlighted={highlighted || undefined}
                className={cn(
                  "group/host-choice flex min-w-0 items-center rounded-md pe-0.5 hover:bg-foreground/5 focus-within:bg-foreground/5 has-[[aria-expanded=true]]:bg-foreground/5",
                  selected && "bg-primary/10",
                  highlighted && "bg-row-highlight row-ink",
                )}
              >
                <button
                  id={optionId(choice.hostId)}
                  role="option"
                  aria-keyshortcuts="ArrowRight"
                  aria-selected={selected}
                  aria-current={current}
                  aria-disabled={choice.disabled}
                  data-scoped={selected}
                  data-reviewing={reviewing || undefined}
                  data-checked={current}
                  data-testid={`settings-host-switcher-option-${choice.hostId}`}
                  className={cn(
                    "flex min-h-9 min-w-0 flex-1 items-center gap-2 rounded-sm py-1.5 ps-2 pe-0.5 text-start text-ui-sm whitespace-nowrap pointer-coarse:min-h-11",
                    "has-data-[slot=host-choice-price]:py-1 has-data-[slot=host-choice-price]:leading-tight",
                    choice.disabled
                      ? "cursor-not-allowed text-muted-foreground [&_svg]:opacity-60"
                      : "cursor-pointer",
                    reviewing &&
                      "bg-foreground/8 ring-1 ring-inset ring-primary/40",
                  )}
                  tabIndex={-1}
                  type="button"
                  onMouseDown={(event) => event.preventDefault()}
                  onPointerDown={() => {
                    info.dismiss();
                    press.begin(offerOnScreen(choice));
                    gestures.pointerDown(choice);
                  }}
                  onPointerCancel={() => {
                    press.reset();
                    gestures.cancelPointer();
                  }}
                  onClick={(event) => gestures.click(choice, event.detail)}
                >
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="flex min-w-0 items-center gap-2">
                      {props.renderRow ? (
                        props.renderRow(choice)
                      ) : (
                        <DefaultHostContent choice={choice} />
                      )}
                      {choice.hostId === localId ? (
                        <Badge
                          data-slot="host-choice-local"
                          aria-hidden
                          variant="muted"
                          size="sm"
                        >
                          Local
                        </Badge>
                      ) : null}
                    </span>
                    <HostChoicePrice choice={choice} phone={phone} />
                  </span>{" "}
                  <HostChoiceCue
                    choice={choice}
                    extra={readDetails?.(choice) ?? null}
                  />
                  {selected ? (
                    <Check
                      aria-hidden
                      className="size-4 shrink-0 text-primary"
                    />
                  ) : null}
                </button>
                {props.renderAction?.(choice)}
                {info.trigger(choice)}
              </div>
            );
          })}
        </HostChoiceResults>
        {info.card}
        <HostChoiceListFeedback
          empty={rows.length === 0}
          expanded={expanded}
          showHint={gestures.showHint}
          clear={() => resetFilters(true)}
        />
        {hasMore ? (
          <div className="shrink-0 p-1">
            <button
              type="button"
              className={HOST_PICKER_ACTION_ROW}
              onClick={() => resetFilters(true)}
            >
              <LayoutGrid aria-hidden className={HOST_PICKER_ACTION_ICON} />
              Browse all hosts
              <ChevronRight
                aria-hidden
                className={cn(HOST_PICKER_ACTION_ICON, "ms-auto")}
              />
            </button>
          </div>
        ) : null}
        {props.footer !== null && (
          <div className="max-h-48 shrink-0 overflow-y-auto overscroll-contain border-t p-1 empty:hidden">
            <HostChoiceFooterCardContext value={footerCard}>
              {props.footer}
            </HostChoiceFooterCardContext>
          </div>
        )}
        <HostChoiceEndControls
          heading={props.heading}
          expanded={expanded}
          refreshControl={props.refreshControl}
          onDismiss={props.onDismiss}
        />
      </div>
    </Command>
  );
}

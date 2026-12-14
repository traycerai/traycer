import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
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
import { Button } from "@/components/ui/button";
import { Command, CommandInput } from "@/components/ui/command";
import { isCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import { listNavigationKey } from "@/lib/keybindings/list-navigation-key";
import { cn } from "@/lib/utils";
import { HostChoiceFilters } from "./host-choice-filters";
import type { HostChoice, HostTypeFilter } from "./host-choice-model";
import { HostChoiceResults } from "./host-choice-results";
import { sameChoice, useHostChoiceGestures } from "./use-host-choice-gestures";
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
  readonly getRowDetails?: (choice: HostChoice) => string | null;
  readonly footer: ReactNode;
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
    <span className="flex min-w-0 flex-1 items-center gap-2">
      {glyph}
      <span data-slot="host-choice-name" className="min-w-0 flex-1 truncate">
        {choice.name}
      </span>
    </span>
  );
}

function compactCue(choice: HostChoice): string | null {
  if (choice.compactLabel !== undefined) return choice.compactLabel;
  if (choice.offline) return "Offline";
  if (choice.disabled) return "Unavailable";
  return choice.local ? "This computer" : null;
}

function HostChoiceCue(props: {
  readonly choice: HostChoice;
  readonly extra: string | null;
}): ReactNode {
  const { choice, extra } = props;
  const wake = choice.wakeLabel;
  const cue = wake ?? compactCue(choice);
  const detail = [choice.detail, choice.consequence ?? wake, extra]
    .filter(Boolean)
    .join(" · ");
  return (
    <>
      {cue ? (
        <span
          data-slot="host-choice-cue"
          aria-hidden={detail ? true : undefined}
          className={cn(
            "shrink-0 text-ui-xs whitespace-nowrap text-muted-foreground",
            wake ? "relative max-w-[65%] text-end" : "max-w-[45%] truncate",
          )}
        >
          {wake ? (
            <>
              <span
                data-host-wake=""
                className="peer block overflow-hidden data-overflow:invisible"
              >
                {wake}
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
  readonly onBack: () => void;
}): ReactNode {
  if (!props.heading && !props.expanded) return null;
  return (
    <div className="flex shrink-0 items-center gap-1 px-2 py-1.5 pr-9">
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
  const { choices, selectedId, recentIds } = props;
  const [search, setSearch] = useState("");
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
    props.alwaysShowSearch || hasMore || browse || search !== "";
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

  function choose(hostId: string): void {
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
    setReview(null);
    gestures.editSearch();
    setSearch(value);
  }

  function resetFilters(toBrowse: boolean): void {
    setReview(null);
    gestures.clearIntent();
    setSearch("");
    setFilter("all");
    setOwnerKey(null);
    setBrowse(toBrowse);
    focusResults.current = true;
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
      if (review) setReview(null);
      else if (expanded) resetFilters(false);
      else props.onDismiss();
      return;
    }
    if (event.target !== input.current && event.target !== list.current) return;

    if (event.key === "Enter") {
      gestures.enter(event);
      return;
    }
    const key = navigationKey(event, event.target === list.current);
    if (key !== null) {
      event.preventDefault();
      setReview(null);
      const row = gestures.navigate(key);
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
      className="relative h-auto min-h-0 max-h-[min(75dvh,var(--radix-popover-content-available-height,75dvh))] overflow-y-auto overscroll-contain [overflow-anchor:none]"
    >
      <div
        ref={root}
        role="presentation"
        className="contents"
        onKeyDown={handleKeys}
        onKeyUp={(event) => event.stopPropagation()}
      >
        <HostChoiceHeading
          heading={props.heading}
          expanded={expanded}
          onBack={() => resetFilters(false)}
        />
        {showSearch ? (
          <CommandInput
            ref={input}
            asChild
            value={search}
            onValueChange={changeSearch}
            placeholder="Search computers and sandboxes"
          >
            <input aria-controls={listId} aria-activedescendant={activeId} />
          </CommandInput>
        ) : null}
        {expanded ? (
          <HostChoiceFilters
            choices={choices}
            filter={filter}
            ownerKey={ownerKey}
            countLabel={countLabel}
            onFilter={(next) => {
              setReview(null);
              gestures.clearIntent();
              setBrowse(true);
              setFilter(next);
            }}
            onOwner={(next) => {
              setReview(null);
              gestures.clearIntent();
              setBrowse(true);
              setOwnerKey(next);
            }}
          />
        ) : null}
        <HostChoiceResults
          list={list}
          listId={listId}
          activeId={activeId}
          showSearch={showSearch}
          rows={rows}
          review={review}
          cancelPointer={() => gestures.cancelPointer()}
        >
          {rows.map((choice) => (
            <button
              key={choice.hostId}
              id={optionId(choice.hostId)}
              role="option"
              aria-selected={choice.hostId === selectedId}
              aria-current={choice.hostId === selectedId || undefined}
              aria-disabled={choice.disabled}
              data-scoped={choice.hostId === selectedId}
              data-reviewing={review?.hostId === choice.hostId || undefined}
              data-checked={choice.hostId === selectedId || undefined}
              data-testid={`settings-host-switcher-option-${choice.hostId}`}
              className={cn(
                "flex min-h-9 w-full min-w-0 items-center gap-2 rounded-sm px-2 py-1.5 text-start text-ui-sm whitespace-nowrap pointer-coarse:min-h-11",
                choice.disabled
                  ? "cursor-not-allowed opacity-60"
                  : "cursor-pointer hover:bg-foreground/5",
                active?.hostId === choice.hostId && "bg-foreground/8",
                review?.hostId === choice.hostId &&
                  "bg-foreground/8 ring-1 ring-inset ring-primary/40",
              )}
              tabIndex={-1}
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onPointerDown={() => gestures.pointerDown(choice)}
              onPointerCancel={() => gestures.cancelPointer()}
              onClick={(event) => gestures.click(choice, event.detail)}
            >
              {props.renderRow ? (
                props.renderRow(choice)
              ) : (
                <DefaultHostContent choice={choice} />
              )}{" "}
              <HostChoiceCue
                choice={choice}
                extra={props.getRowDetails?.(choice) ?? null}
              />
              {choice.hostId === selectedId && (
                <Check aria-hidden className="size-4 shrink-0 text-primary" />
              )}
            </button>
          ))}
        </HostChoiceResults>
        <HostChoiceListFeedback
          empty={rows.length === 0}
          expanded={expanded}
          showHint={gestures.showHint}
          clear={() => resetFilters(true)}
        />
        {hasMore ? (
          <div className="shrink-0 p-1">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="w-full justify-start"
              onClick={() => resetFilters(true)}
            >
              <LayoutGrid aria-hidden />
              Browse all hosts
              <ChevronRight aria-hidden className="ms-auto" />
            </Button>
          </div>
        ) : null}
        {props.footer !== null && (
          <div className="max-h-48 shrink-0 overflow-y-auto overscroll-contain border-t p-1 empty:hidden">
            {props.footer}
          </div>
        )}
        {props.heading ? (
          <Button
            type="button"
            aria-label="Close picker"
            variant="ghost"
            size="icon-xs"
            className="absolute end-1 top-1"
            onClick={props.onDismiss}
          >
            <X aria-hidden />
          </Button>
        ) : null}
      </div>
    </Command>
  );
}

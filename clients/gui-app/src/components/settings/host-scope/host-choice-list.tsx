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
import { useHostChoiceGestures } from "./use-host-choice-gestures";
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
  readonly footer: ReactNode;
}

function DefaultHostContent({
  choice,
}: {
  readonly choice: HostChoice;
}): ReactNode {
  let glyph: ReactNode = (
    <Monitor aria-hidden className="size-4 shrink-0 text-muted-foreground" />
  );
  if (choice.kind !== "computer")
    glyph = (
      <Box aria-hidden className="size-4 shrink-0 text-muted-foreground" />
    );
  else if (choice.local)
    glyph = (
      <Laptop aria-hidden className="size-4 shrink-0 text-muted-foreground" />
    );
  return (
    <span className="flex min-w-0 items-start gap-2">
      {glyph}
      <span className="min-w-0 wrap-anywhere">{choice.name}</span>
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
  const gestures = useHostChoiceGestures({
    rows,
    search,
    selectedId,
    shortlist: !expanded,
    onChoose: props.onChoose,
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
    gestures.editSearch();
    setSearch(value);
  }

  function resetFilters(toBrowse: boolean): void {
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
      if (expanded) resetFilters(false);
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
              gestures.clearIntent();
              setBrowse(true);
              setFilter(next);
            }}
            onOwner={(next) => {
              gestures.clearIntent();
              setBrowse(true);
              setOwnerKey(next);
            }}
          />
        ) : null}
        {/* Keep absolute screen-reader labels inside the results' scrollable
            overflow. Otherwise an offscreen option can scroll the outer menu. */}
        <div
          role="listbox"
          ref={list}
          aria-label="Hosts"
          id={listId}
          tabIndex={showSearch ? -1 : 0}
          aria-activedescendant={activeId}
          className="relative min-h-12 max-h-72 overflow-x-hidden overflow-y-auto overscroll-contain scroll-py-1 p-1 outline-none [overflow-anchor:none] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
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
              data-checked={choice.hostId === selectedId || undefined}
              data-testid={`settings-host-switcher-option-${choice.hostId}`}
              className={cn(
                "flex w-full min-w-0 items-start gap-2 rounded-sm px-2 py-1.5 text-ui-sm",
                choice.disabled
                  ? "cursor-not-allowed opacity-60"
                  : "cursor-pointer hover:bg-foreground/5",
                active?.hostId === choice.hostId && "bg-foreground/8",
              )}
              tabIndex={-1}
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onPointerDown={() => gestures.pointerDown(choice)}
              onPointerCancel={() => gestures.cancelPointer()}
              onClick={(event) => gestures.click(choice, event.detail)}
            >
              <div className="min-w-0 flex-1 text-start">
                {props.renderRow ? (
                  props.renderRow(choice)
                ) : (
                  <DefaultHostContent choice={choice} />
                )}
                <div className="min-w-0 ps-6 text-ui-xs wrap-anywhere text-muted-foreground">
                  {choice.detail ? <div>{choice.detail}</div> : null}
                  {choice.consequence ? <div>{choice.consequence}</div> : null}
                </div>
              </div>
              {choice.hostId === selectedId && (
                <Check aria-hidden className="size-4 shrink-0 text-primary" />
              )}
            </button>
          ))}
        </div>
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

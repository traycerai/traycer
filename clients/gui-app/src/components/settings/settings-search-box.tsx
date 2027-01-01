import {
  environmentSectionShown,
  type EnvironmentPick,
} from "@/lib/settings-environment-pages";
import { useId, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronRight, Search, X } from "lucide-react";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import { listNavigationKey } from "@/lib/keybindings/list-navigation-key";
import { cn } from "@/lib/utils";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import {
  isSettingsSearchActive,
  searchSettings,
  settingsSearchResultKey,
  type SettingsSearchResult,
} from "@/lib/settings-search/settings-search";
import {
  navigateToLayoutRegion,
  navigateToSettingsAnchor,
} from "@/lib/settings-navigation";
import type { SettingsSearchEntry } from "@/lib/settings-search/settings-definitions";
import { useSettingsAvailabilityContext } from "@/hooks/settings/use-settings-availability-context";

/** Scopes the highlight's scroll query to this list. See `moveHighlight`. */
const RESULTS_SELECTOR = "[data-settings-search-results]";

export interface SettingsSearchProps {
  readonly environmentPick: EnvironmentPick;
  readonly canReviewMessages?: boolean;
  readonly connectorEntries?: readonly SettingsSearchEntry[] | null;
  readonly query: string;
  readonly onQueryChange: (query: string) => void;
}

/**
 * Keep the highlight with the input that receives arrow keys so typing can
 * refine the query without refocusing. The caller owns the query to hide the
 * section list during search.
 */
export function SettingsSearch(props: SettingsSearchProps): ReactNode {
  const { query, onQueryChange } = props;
  // Highlighting does not pick a result. Enter or a click does.
  // Reset on edits because a new result list can reorder the options.
  const [highlighted, setHighlighted] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  // While focus stays on the input, `aria-activedescendant` names the
  // highlighted option by id.
  const listboxId = useId();
  // The shell decides which entries exist at all — a row this build never
  // draws must not be offered. The same context the panels gate their rows on.
  const availability = useSettingsAvailabilityContext();

  const results = useMemo(
    () =>
      searchSettings(query, {
        ...availability,
        connectorEntries: props.connectorEntries,
      }).filter(({ entry }) =>
        entry.section === "members"
          ? environmentSectionShown(props.environmentPick, entry.section)
          : entry.section !== "message-review" ||
            props.canReviewMessages === true,
      ),
    [
      query,
      availability,
      props.environmentPick,
      props.canReviewMessages,
      props.connectorEntries,
    ],
  );
  const active = isSettingsSearchActive(query);
  // Clamp during render so a shrinking list never points past its end.
  const activeIndex =
    results.length === 0 ? -1 : Math.min(highlighted, results.length - 1);

  const select = (result: SettingsSearchResult): void => {
    const { entry } = result;
    Analytics.getInstance().track(AnalyticsEvent.SettingsOpened, {
      source: "direct_ui",
      section: entry.section,
    });
    // Use the shared navigator because the modal has no route. Even the current
    // page needs a reveal request to scroll to the top on a null anchor.
    if (entry.region === null)
      navigateToSettingsAnchor(entry.section, entry.anchor);
    else navigateToLayoutRegion(entry.region);
  };

  const moveHighlight = (delta: number): void => {
    if (results.length === 0) return;
    const next =
      ((((activeIndex < 0 ? 0 : activeIndex) + delta) % results.length) +
        results.length) %
      results.length;
    setHighlighted(next);
    // Only one rail is mounted. Passing a ref to the list triggers a
    // render-time react-hooks/refs diagnostic. A repeat can outrun mount,
    // so keep the highlight and skip scrolling a missing row.
    document
      .querySelector(`${RESULTS_SELECTOR} [data-result-index="${next}"]`)
      ?.scrollIntoView({ block: "nearest" });
  };

  return (
    // Prevent the section list from squeezing the search field over the first
    // heading. Only the results branch should shrink to let results scroll
    // under the pinned input.
    <div
      className={cn(
        "mb-3 flex flex-col gap-2",
        active ? "min-h-0" : "shrink-0",
      )}
      data-settings-search-box
    >
      <InputGroup className="h-8 w-full">
        <InputGroupAddon align="inline-start">
          <Search className="size-3.5" aria-hidden />
        </InputGroupAddon>
        <InputGroupInput
          ref={inputRef}
          type="text"
          value={query}
          onChange={(event) => {
            onQueryChange(event.target.value);
            setHighlighted(0);
          }}
          onKeyDown={(event) => {
            const navigationKey = listNavigationKey(event);
            if (navigationKey === "ArrowDown") {
              event.preventDefault();
              moveHighlight(1);
              return;
            }
            if (navigationKey === "ArrowUp") {
              event.preventDefault();
              moveHighlight(-1);
              return;
            }
            if (event.key === "Enter") {
              if (activeIndex < 0) return;
              event.preventDefault();
              select(results[activeIndex]);
              return;
            }
            if (event.key === "Escape" && active) {
              // The modal handles Escape during capture. In the tab, clear the
              // search and keep Escape inside the rail.
              event.preventDefault();
              event.stopPropagation();
              onQueryChange("");
            }
          }}
          placeholder="Search settings"
          aria-label="Search settings"
          role="combobox"
          aria-expanded={active}
          aria-controls={listboxId}
          aria-autocomplete="list"
          aria-activedescendant={
            active && activeIndex >= 0
              ? settingsSearchOptionId(listboxId, activeIndex)
              : undefined
          }
          autoComplete="off"
          spellCheck={false}
        />
        {query.length > 0 ? (
          <InputGroupAddon align="inline-end">
            <InputGroupButton
              type="button"
              size="icon-xs"
              aria-label="Clear settings search"
              // Clearing unmounts this button. Prevent mouse focus transfer and
              // restore input focus after keyboard activation.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                onQueryChange("");
                setHighlighted(0);
                inputRef.current?.focus();
              }}
            >
              <X className="size-3.5" aria-hidden />
            </InputGroupButton>
          </InputGroupAddon>
        ) : null}
      </InputGroup>
      {active ? (
        <SettingsSearchResults
          listboxId={listboxId}
          query={query}
          results={results}
          activeIndex={activeIndex}
          onHighlight={setHighlighted}
          onSelect={select}
        />
      ) : null}
      <p className="sr-only" role="status" aria-live="polite">
        {searchStatusMessage(active, results.length)}
      </p>
    </div>
  );
}

function SettingsSearchResults(props: {
  readonly listboxId: string;
  readonly query: string;
  readonly results: ReadonlyArray<SettingsSearchResult>;
  readonly activeIndex: number;
  readonly onHighlight: (index: number) => void;
  readonly onSelect: (result: SettingsSearchResult) => void;
}): ReactNode {
  if (props.results.length === 0) {
    return (
      // Still the listbox, just an empty one: the combobox's `aria-controls`
      // names it for as long as the search is expanded.
      <div
        id={props.listboxId}
        role="listbox"
        aria-label="Settings search results"
        className="px-3 py-6 text-center text-ui-xs text-muted-foreground"
      >
        Nothing in settings matches “{props.query.trim()}”.
      </div>
    );
  }
  return (
    <div
      id={props.listboxId}
      data-settings-search-results
      role="listbox"
      aria-label="Settings search results"
      className="flex min-h-0 flex-col gap-0.5 overflow-y-auto"
    >
      {props.results.map((result, index) => (
        <SettingsSearchResultRow
          key={settingsSearchResultKey(result.entry)}
          optionId={settingsSearchOptionId(props.listboxId, index)}
          result={result}
          index={index}
          active={index === props.activeIndex}
          onHighlight={props.onHighlight}
          onSelect={props.onSelect}
        />
      ))}
    </div>
  );
}

function SettingsSearchResultRow(props: {
  readonly optionId: string;
  readonly result: SettingsSearchResult;
  readonly index: number;
  readonly active: boolean;
  readonly onHighlight: (index: number) => void;
  readonly onSelect: (result: SettingsSearchResult) => void;
}): ReactNode {
  const { result, index, active } = props;
  return (
    <button
      id={props.optionId}
      type="button"
      role="option"
      aria-selected={active}
      data-result-index={index}
      data-testid={`settings-search-result-${settingsSearchResultKey(result.entry)}`}
      // Options are pointed at, never focused: focus stays on the combobox,
      // so after a click the arrows, typing and Escape all keep working.
      tabIndex={-1}
      onMouseDown={(event) => event.preventDefault()}
      onMouseEnter={() => props.onHighlight(index)}
      onClick={() => props.onSelect(result)}
      className={cn(
        "flex w-full min-w-0 flex-col items-start gap-0.5 rounded-md px-3 py-2 text-left transition-colors",
        active
          ? "bg-accent text-accent-foreground"
          : "text-foreground/80 hover:bg-accent/60 hover:text-accent-foreground",
      )}
    >
      <span className="w-full min-w-0 truncate text-ui-sm">
        {result.entry.label}
      </span>
      <span className="flex w-full min-w-0 items-center gap-1 text-ui-xs text-muted-foreground">
        <Breadcrumb result={result} />
      </span>
    </button>
  );
}

/**
 * Include the scope to distinguish matching names across sections, such as
 * the Application Diagnostics page and the Diagnostics tab under Hosts.
 */
function Breadcrumb(props: {
  readonly result: SettingsSearchResult;
}): ReactNode {
  const { scopeLabel, sectionLabel, entry } = props.result;
  const parts = [scopeLabel, sectionLabel, entry.group].filter(
    (part): part is string => part !== null && part.length > 0,
  );
  return (
    <>
      {parts.map((part, index) => (
        <span key={part} className="flex min-w-0 items-center gap-1">
          {index === 0 ? null : (
            <ChevronRight className="size-3 shrink-0 opacity-60" aria-hidden />
          )}
          <span className="truncate">{part}</span>
        </span>
      ))}
    </>
  );
}

function settingsSearchOptionId(listboxId: string, index: number): string {
  return `${listboxId}-option-${index}`;
}

function searchStatusMessage(active: boolean, count: number): string {
  if (!active) return "";
  if (count === 0) return "No settings match.";
  return `${count} ${count === 1 ? "result" : "results"}.`;
}

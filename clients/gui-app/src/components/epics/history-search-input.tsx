import {
  useEffect,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { Search, X } from "lucide-react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import { cn } from "@/lib/utils";

/**
 * Where the box stands. `results` is History's own, which searches tasks and
 * messages; `picker` searches tasks.
 */
type HistorySearchPlacement = "results" | "picker";

const PLACEMENT_CLASS: Readonly<Record<HistorySearchPlacement, string>> = {
  results: "flex-1",
  picker: "flex-1 sm:max-w-sm",
};

export interface HistorySearchBoxProps {
  /** Owned by the panel body so ArrowUp off the first row can return here. */
  readonly inputRef: RefObject<HTMLInputElement | null>;
  readonly value: string;
  readonly onChange: (next: string) => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  /** Off while selecting, when Escape is not the search box's to take. */
  readonly clearOnEscape: boolean;
  /** The typed query is being answered, not any read of the list. */
  readonly isSearching: boolean;
  readonly focusOnMount: boolean;
}

export function HistorySearchInput(
  props: HistorySearchBoxProps & {
    readonly placement: HistorySearchPlacement;
  },
): ReactNode {
  const { focusOnMount, inputRef, placement } = props;
  const searchesMessages = placement === "results";
  const clearOnEscape = searchesMessages && props.clearOnEscape;
  // Defer the focus to the next frame so it lands after Radix Dialog's
  // own mount focus-trap runs (the modal host wraps this surface). A
  // synchronous focus here would be clobbered by the dialog's
  // ancestor-level focus scope; the rAF wins the race.
  useEffect(() => {
    if (!focusOnMount) return;
    const frame = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, [focusOnMount, inputRef]);
  return (
    <div className={cn("min-w-0", PLACEMENT_CLASS[placement])}>
      <InputGroup>
        <InputGroupAddon align="inline-start">
          {props.isSearching ? (
            <AgentSpinningDots
              testId="epics-list-search-spinner"
              variant="orbit"
              className={undefined}
              tone="muted"
            />
          ) : (
            <Search />
          )}
        </InputGroupAddon>
        <InputGroupInput
          ref={inputRef}
          type="text"
          role="searchbox"
          value={props.value}
          onChange={(event) => {
            props.onChange(event.target.value);
          }}
          onKeyDown={(event) => {
            if (
              clearOnEscape &&
              event.key === "Escape" &&
              props.value.length > 0
            ) {
              event.preventDefault();
              event.stopPropagation();
              props.onChange("");
              return;
            }
            props.onKeyDown(event);
          }}
          data-history-search-clear-on-escape={clearOnEscape ? "" : undefined}
          aria-keyshortcuts={clearOnEscape ? "Escape" : undefined}
          placeholder={
            searchesMessages
              ? "Search tasks and messages"
              : "Search by title, repo, branch, or PR"
          }
          aria-label={
            searchesMessages ? "Search tasks and messages" : "Search tasks"
          }
        />
        {props.value.length > 0 ? (
          <InputGroupAddon align="inline-end">
            <InputGroupButton
              size="icon-xs"
              className={cn(searchesMessages && "size-6.5")}
              tabIndex={searchesMessages ? -1 : 0}
              aria-label="Clear search"
              onClick={() => {
                props.onChange("");
                if (searchesMessages) inputRef.current?.focus();
              }}
            >
              <X />
            </InputGroupButton>
          </InputGroupAddon>
        ) : null}
      </InputGroup>
    </div>
  );
}

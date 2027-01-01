import { ArrowDown, Keyboard, Search, Settings } from "lucide-react";
import {
  useCallback,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import type { ProviderProfile } from "@traycer/protocol/host/provider-schemas";
import {
  profileCommitId,
  profileDisplayLabel,
  profileOtherNames,
  profilePickerSection,
  profilePickerSections,
  type ProfilePickerSection,
} from "@/components/providers/provider-profile-model";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { isCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { cn } from "@/lib/utils";

const focusableItem = '[role="menuitem"]:not([data-disabled])';
const BELOW_FOLD_TEXT: Record<ProfilePickerSection, (count: number) => string> =
  {
    "At limit": (count) => `${String(count)} at limit`,
    "Needs sign-in": (count) =>
      `${String(count)} ${count === 1 ? "needs" : "need"} sign-in`,
    Disabled: (count) => `${String(count)} disabled`,
  };

/** Names each section whose rows lie below the visible list, with how many. */
function sectionsBelowFold(scroller: HTMLElement): string {
  // An unlaid-out list has no fold to be below.
  if (scroller.clientHeight === 0) return "";
  const fold = scroller.getBoundingClientRect().bottom;
  const parts: string[] = [];
  for (const section of profilePickerSections) {
    const hidden = Array.from(
      scroller.querySelectorAll<HTMLElement>(
        `[data-profile-section="${section}"] [data-profile-choice]`,
      ),
    ).filter((row) => row.getBoundingClientRect().top >= fold).length;
    if (hidden > 0) parts.push(BELOW_FOLD_TEXT[section](hidden));
  }
  return parts.join(" · ");
}

/** Rows a long list opens with; the next row shows half, so the list reads as scrollable. */
const OPEN_ROWS = 5;
/** How far the cut reaches into that row at most: through its name, even when a second line sits below. */
const CUT_DEPTH_PX = 16;

/** Caps a list of more than six profiles partway through its sixth row, wherever the section lines fall. */
function capToOpenRows(scroller: HTMLElement): void {
  const rows = scroller.querySelectorAll<HTMLElement>("[data-profile-choice]");
  const cut = rows.length > OPEN_ROWS + 1 ? rows[OPEN_ROWS] : null;
  if (cut === null) {
    scroller.style.maxHeight = "";
    return;
  }
  // An unlaid-out row has no height to cut through.
  if (cut.offsetHeight === 0) return;
  // Layout offsets from the scroller, so the menu's opening zoom and the
  // scroll position leave the cap unchanged.
  const depth = Math.min(cut.offsetHeight / 2, CUT_DEPTH_PX);
  scroller.style.maxHeight = `${String(cut.offsetTop + depth)}px`;
}

/** Sizes the list and re-reads the fold whenever the list changes size or its rows change. */
function watchFold(
  scroller: HTMLDivElement | null,
  onChange: (below: string) => void,
): (() => void) | undefined {
  if (scroller === null) return undefined;
  const read = (): void => {
    capToOpenRows(scroller);
    onChange(sectionsBelowFold(scroller));
  };
  const resized = new ResizeObserver(read);
  resized.observe(scroller);
  // A row can change section without changing the list's height.
  const rows = new MutationObserver(read);
  rows.observe(scroller, { childList: true, subtree: true });
  read();
  return () => {
    resized.disconnect();
    rows.disconnect();
  };
}

function matches(profile: ProviderProfile, query: string): boolean {
  return (
    query === "" ||
    [profileDisplayLabel(profile), ...profileOtherNames(profile)].some((name) =>
      name.toLowerCase().includes(query),
    )
  );
}

function focusSearch(input: HTMLInputElement | null): void {
  if (input !== null && !isCoarsePointer())
    input.focus({ preventScroll: true });
}

function returnToProfileSearch(event: KeyboardEvent<HTMLElement>): void {
  if (event.key !== "ArrowUp" && event.key !== "Tab") return;
  const menu = event.currentTarget;
  if (event.target !== menu.querySelector(focusableItem)) return;
  if (event.key === "Tab" && !event.shiftKey) return;
  event.preventDefault();
  event.stopPropagation();
  menu.querySelector<HTMLInputElement>('input[type="search"]')?.focus();
}

function searchKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
  if (event.key === "Escape" || event.metaKey || event.ctrlKey || event.altKey)
    return;
  // Keep text editing (including spaces and R) out of Radix typeahead and the outer model search.
  event.stopPropagation();
  if (event.nativeEvent.isComposing) return;
  const menu = event.currentTarget.closest('[role="menu"]');
  if (!menu) return;
  if (["ArrowDown", "ArrowUp", "Tab"].includes(event.key)) {
    event.preventDefault();
    const items = menu.querySelectorAll<HTMLElement>(focusableItem);
    if (items.length === 0) return;
    const last = event.key === "ArrowUp" || event.shiftKey;
    items[last ? items.length - 1 : 0].focus();
  } else if (event.key === "Enter") {
    event.preventDefault();
    menu
      .querySelector<HTMLElement>(
        '[data-profile-choice]:not([aria-disabled="true"])',
      )
      ?.click();
  }
}

export function ProfilePickerList(props: {
  readonly profiles: readonly ProviderProfile[];
  /** The rows say who pays. They are no logins, so there is nothing to manage. */
  readonly listsPayers: boolean;
  readonly selected: ProviderProfile | null;
  readonly renderRow: (
    profile: ProviderProfile,
    showHints: boolean,
    grouped: boolean,
  ) => ReactNode;
  readonly addProfile: ReactNode;
  readonly onManageProfiles: () => void;
  readonly clearPreview: () => void;
  readonly hasHints: boolean;
}) {
  const [text, setText] = useState("");
  const [below, setBelow] = useState("");
  const foldRef = useCallback(
    (scroller: HTMLDivElement | null) => watchFold(scroller, setBelow),
    [],
  );
  const [showHints, setShowHints] = useState(false);
  const query = text.trim().toLowerCase();
  const noun = props.listsPayers ? "accounts" : "profiles";
  const hintsLabel = props.listsPayers
    ? "Keyboard shortcuts"
    : "Profile keyboard shortcuts";
  const main: ProviderProfile[] = [];
  const groups: Record<ProfilePickerSection, ProviderProfile[]> = {
    "At limit": [],
    "Needs sign-in": [],
    Disabled: [],
  };
  for (const profile of props.profiles) {
    if (!matches(profile, query)) continue;
    if (
      props.selected !== null &&
      profileCommitId(profile) === profileCommitId(props.selected)
    ) {
      main.unshift(profile);
      continue;
    }
    const section = profilePickerSection(profile);
    if (section === null) main.push(profile);
    else groups[section].push(profile);
  }
  const visibleGroups = profilePickerSections.filter(
    (section) => groups[section].length > 0,
  );
  return (
    <div className="contents" onKeyDownCapture={returnToProfileSearch}>
      <div className="shrink-0 p-1">
        <InputGroup variant="search">
          <InputGroupInput
            ref={focusSearch}
            type="search"
            aria-label={`Search ${noun}`}
            placeholder={`Search ${noun}`}
            value={text}
            onKeyDown={searchKeyDown}
            onFocus={props.clearPreview}
            onChange={(event) => {
              props.clearPreview();
              setText(event.currentTarget.value);
            }}
          />
          <InputGroupAddon>
            <Search />
          </InputGroupAddon>
        </InputGroup>
      </div>
      <div
        ref={foldRef}
        className="relative min-h-0 overflow-x-hidden overflow-y-auto overscroll-contain"
        onScroll={(event) => setBelow(sectionsBelowFold(event.currentTarget))}
      >
        {main.map((profile) => props.renderRow(profile, showHints, false))}
        {main.length === 0 && visibleGroups.length === 0 ? (
          <div
            role="status"
            className="px-2 py-3 text-ui-sm text-muted-foreground"
          >
            No matching {noun}
          </div>
        ) : null}
        {visibleGroups.map((section) => (
          <div
            key={section}
            role="group"
            aria-label={section}
            data-profile-section={section}
          >
            {/* Named at the usage-bar end, where no profile name sits. */}
            <div
              aria-hidden="true"
              className="flex items-center gap-2 px-2 pt-2 pb-1"
            >
              <span className="h-px min-w-0 flex-1 bg-border" />
              <span className="shrink-0 text-overline font-medium tracking-wider text-muted-foreground uppercase">
                {section}
              </span>
            </div>
            {groups[section].map((profile) =>
              props.renderRow(profile, showHints, true),
            )}
          </div>
        ))}
      </div>
      <div
        className="mt-1 flex shrink-0 items-center gap-1 border-t pt-1"
        onFocus={props.clearPreview}
      >
        <div className="shrink-0">{props.addProfile}</div>
        <span
          aria-hidden="true"
          className="flex min-w-0 flex-1 items-center justify-end gap-1 px-1 text-ui-xs text-muted-foreground"
        >
          {below === "" ? null : (
            <>
              <ArrowDown className="size-3 shrink-0" />
              <span className="min-w-0 truncate">{below}</span>
            </>
          )}
        </span>
        {props.hasHints ? (
          <TooltipWrapper
            label={hintsLabel}
            side="top"
            sideOffset={undefined}
            align={undefined}
          >
            <DropdownMenuItem
              aria-label={hintsLabel}
              aria-expanded={showHints}
              onSelect={(event) => {
                event.preventDefault();
                setShowHints(!showHints);
              }}
            >
              <Keyboard className={cn(showHints && "text-primary")} />
            </DropdownMenuItem>
          </TooltipWrapper>
        ) : null}
        {props.listsPayers ? null : (
          <TooltipWrapper
            label="Manage profiles"
            side="top"
            sideOffset={undefined}
            align={undefined}
          >
            <DropdownMenuItem
              aria-label="Manage profiles"
              onSelect={props.onManageProfiles}
            >
              <Settings />
            </DropdownMenuItem>
          </TooltipWrapper>
        )}
      </div>
    </div>
  );
}

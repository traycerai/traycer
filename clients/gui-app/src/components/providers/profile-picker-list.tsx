import { ChevronRight, Keyboard, Search, Settings } from "lucide-react";
import { useState, type KeyboardEvent, type ReactNode } from "react";
import type { ProviderProfile } from "@traycer/protocol/host/provider-schemas";
import {
  profileCommitId,
  profileDisplayLabel,
  profileOtherNames,
  profileSignInReconnects,
  profileSignInWithheld,
} from "@/components/providers/provider-profile-model";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { isCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { cn } from "@/lib/utils";

const focusableItem = '[role="menuitem"]:not([data-disabled])';
const sections = ["At limit", "Needs sign-in", "Disabled"] as const;
type Section = (typeof sections)[number];

function sectionFor(profile: ProviderProfile): Section | null {
  if (!profile.enabled) return "Disabled";
  if (profileSignInWithheld(profile)) return null;
  if (profileSignInReconnects(profile)) return "Needs sign-in";
  // A cap on one model family leaves the account usable on other models.
  if (
    profile.rateLimitStatus === "hard_limit" &&
    (profile.rateLimitLimitedScopes === null ||
      profile.rateLimitLimitedScopes.some(
        (scope) => scope.severity === "hard_limit" && scope.family === null,
      ))
  ) {
    return "At limit";
  }
  return null;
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
  const [expanded, setExpanded] = useState<Section | null>(null);
  const [showHints, setShowHints] = useState(false);
  const query = text.trim().toLowerCase();
  const main: ProviderProfile[] = [];
  const groups: Record<Section, ProviderProfile[]> = {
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
    const section = sectionFor(profile);
    if (section === null) main.push(profile);
    else groups[section].push(profile);
  }
  const visibleGroups = sections.filter(
    (section) => groups[section].length > 0,
  );
  return (
    <div className="contents" onKeyDownCapture={returnToProfileSearch}>
      <div className="shrink-0 p-1">
        <InputGroup variant="search">
          <InputGroupInput
            ref={focusSearch}
            type="search"
            aria-label="Search profiles"
            placeholder="Search profiles"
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
      <div className="min-h-0 overflow-y-auto overscroll-contain">
        {main.map((profile) => props.renderRow(profile, showHints, false))}
        {main.length === 0 && visibleGroups.length === 0 ? (
          <div
            role="status"
            className="px-2 py-3 text-ui-sm text-muted-foreground"
          >
            No matching profiles
          </div>
        ) : null}
        {main.length > 0 && visibleGroups.length > 0 ? (
          <DropdownMenuSeparator />
        ) : null}
        {visibleGroups.map((section) => {
          const rows = groups[section];
          const visible = query !== "" || expanded === section;
          return (
            <div key={section}>
              {query !== "" ? (
                <div className="px-2 py-1 text-ui-xs text-muted-foreground">
                  {section}
                </div>
              ) : (
                <DropdownMenuItem
                  aria-expanded={visible}
                  onFocus={props.clearPreview}
                  onSelect={(event) => {
                    event.preventDefault();
                    props.clearPreview();
                    setExpanded(visible ? null : section);
                  }}
                >
                  <ChevronRight
                    className={cn("size-3.5", visible && "rotate-90")}
                  />
                  {section}
                  <span className="ml-auto text-ui-xs tabular-nums text-muted-foreground">
                    {rows.length}
                  </span>
                </DropdownMenuItem>
              )}
              {visible
                ? rows.map((profile) =>
                    props.renderRow(profile, showHints, true),
                  )
                : null}
            </div>
          );
        })}
      </div>
      <div
        className="mt-1 flex shrink-0 items-center gap-1 border-t pt-1"
        onFocus={props.clearPreview}
      >
        <div className="min-w-0 flex-1">{props.addProfile}</div>
        {props.hasHints ? (
          <TooltipWrapper
            label="Profile keyboard shortcuts"
            side="top"
            sideOffset={undefined}
            align={undefined}
          >
            <DropdownMenuItem
              aria-label="Profile keyboard shortcuts"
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
      </div>
    </div>
  );
}

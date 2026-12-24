import { HostPickerRefreshControl } from "@/components/settings/host-scope/host-refresh-buttons";
import { SandboxCapacityWait } from "@/components/hosts/sandbox-capacity-wait";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Badge } from "@/components/ui/badge";
import {
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import {
  HOST_FROZEN_WORD,
  HOST_KIND_WORDS,
} from "@traycer/protocol/host/host-status";
import { ChevronDown, Plus, Settings, type LucideIcon } from "lucide-react";
import type { HostChoice } from "./host-choice-model";
import { HostChoiceList } from "./host-choice-list";
import {
  hostSwitcherChoices,
  liveSwitcherHost,
  selectedDestinationId,
} from "./host-switcher-choices";
import { HostSwitcherNewSandbox } from "./host-switcher-new-sandbox";
import { ConnectComputerAction } from "@/components/host/connect-computer-action";
import { useOpenConnectComputer } from "@/hooks/host/use-open-connect-computer";
import {
  HOST_PICKER_ACTION_ICON,
  HOST_PICKER_ACTION_ROW,
  HOST_PICKER_STATUS_LINE,
} from "./host-picker-action-row";
import {
  PickerPopover,
  PickerPopoverContent,
  PickerPopoverTrigger,
} from "@/components/home/pickers/picker-popover";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { isTextTruncated } from "@/hooks/ui/use-is-text-truncated";
import { HostGlyph } from "@/components/settings/host-scope/host-glyph";
import {
  HostOptionRow,
  HostShortId,
} from "@/components/settings/host-scope/host-option-row";
import {
  AVAILABLE_HOST_ROW_SURFACE_STATE,
  hostOptionStatusWord,
  hostOptionUpdateBadge,
  sandboxWaitingForCapacity,
  type HostPickIntent,
} from "@/components/settings/host-scope/host-option-model";
import { HOST_SWITCHER_LIST_ATTRIBUTE } from "@/components/settings/host-scope/host-switcher-portal";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { useRefreshHostDirectoryOnOpen } from "@/hooks/host/use-refresh-host-directory-on-open";
import { useCoarsePointerOpenAutoFocus } from "@/hooks/ui/use-coarse-pointer-open-autofocus";
import { preserveWhenNestedOverlay } from "@/components/home/host-workspace-selector/preserve-when-nested-overlay";
import type { FleetUpdateView } from "@/lib/host/fleet-update/fleet-update-view";
import { cn } from "@/lib/utils";
import { CONFIGURATION_HOSTS_HIDDEN_LINE } from "@/components/settings/host-scope/configuration-hosts-hidden-copy";
import { wakeSandboxOnPick } from "@/lib/sandboxes/sandbox-wake";
import type { HostSwitcherNewRow } from "./host-switcher-new-rows";
import { MANAGE_SANDBOXES_IN_SETTINGS } from "@/lib/sandboxes/sandbox-strings";
import {
  captureAccountWriteLifetime,
  accountWriteLifetimeCurrent,
} from "@/lib/persist/preference-storage";
import {
  hostsNeedingFullName,
  shortMachineName,
} from "@/lib/host/short-machine-name";
import { buildShortHostIds } from "@/components/settings/environments/environments-page-model";

/**
 * The trigger's accessible name. A `view` surface keeps the wording it has had
 * since it was Settings' own control; a `bind` surface says what it is.
 */
function hostSwitcherLabel(
  intent: HostPickIntent,
  name: string | null,
  status: string | null,
): string {
  const subject = intent === "view" ? "Settings host" : "Host";
  return name === null
    ? `${subject}: none selected`
    : `${subject}: ${name}${status === null ? "" : `, ${status}`}`;
}

export type HostSwitcherActionKind = "add-host" | "manage-hosts";

/**
 * The picker's trailing action — a prop rather than a constant because only
 * Settings owns the add-host flow; every other surface points back to it.
 *
 * Settings owns ADD: the dialog, the known-hosts snapshot it takes and every
 * failure state it can land in all live there, and this footer is its only
 * opener. A surface that merely WATCHES a host (the header's usage popover) has
 * no business growing a second copy of that flow, so it ends the list by
 * pointing at Settings instead. The rows above are identical either way, which
 * is the point: one picker, one row vocabulary, two endings.
 */
export interface HostSwitcherAction {
  readonly kind: HostSwitcherActionKind;
  readonly onSelect: () => void;
}

interface HostSwitcherActionPresentation {
  readonly label: string;
  readonly icon: LucideIcon;
  readonly testId: string;
  /** The same action as the zero-host branch's button, which is not a row. */
  readonly emptyTestId: string;
}

/** Staging and transfer actions owned by the composer or new-terminal surface. */
export interface HostSwitcherComposerMode {
  readonly showConnectComputer: boolean;
  /** Already-permitted task hosts in task order. Null for a landing draft. */
  readonly inThisTask: readonly HostScopeOption[] | null;
  readonly refusalFor?: (host: HostScopeOption) => string | null;
  readonly isInTaskAtDispatch?: (host: HostScopeOption) => boolean;
  /** Supplementary host details such as shape, rate, payer and reachability. */
  readonly subLinesFor: (hostId: string) => readonly string[];
  /** The configuration for an agent sandbox, if known. */
  readonly tagFor: (hostId: string) => string | null;
  readonly newRows: readonly HostSwitcherNewRow[];
  /** The last New configuration, used until the person previews another. */
  readonly rememberedConfigurationKey: string | null;
  /** The New row that is staged, marked picked. */
  readonly stagedConfigurationKey: string | null;
  /** What the trigger reads instead of the host's name, while staged. */
  readonly stagedLabel: string | null;
  /** The staged create is running: the trigger carries a spinner. */
  readonly stagedBusy: boolean;
  /** The host named by an existing stage, even if its registration disappears. */
  readonly stagedHostId?: string | null;
  /** A chat transfers to the picked host without staging a draft. */
  readonly pickMode?: "stage" | "transfer";
  readonly stageWakeHint?: string | null;
  /** A refused pick keeps the menu open. True confirms an existing-host stage. */
  readonly onPickHost: (host: HostScopeOption) => boolean | void;
  /** `false` keeps the chooser open when the pick could not be staged. */
  readonly onPickNew: (configurationKey: string) => void | boolean;
  /** A New row's gear, or the staged chip's gear: the shape sheet. */
  readonly onOpenShape: (configurationKey: string) => void;
  readonly onManage: () => void;
}

/**
 * Where this picker sits, which decides how its list ATTACHES — the second
 * thing that cannot be one constant for both surfaces.
 *
 * - `rail`: a control among navigation (Settings' sidebar). The trigger is a
 *   filled, rounded row whose name stays one line; the full name is in a
 *   tooltip. The list floats below it at its own comfortable width, because
 *   the rail is far too narrow to read host names in.
 * - `field`: one control among other controls, inside a panel that is already
 *   open (the workspace and worktree pickers, where a search field sits right
 *   under it). A quiet fill is not enough there: everything around it is flat,
 *   so the row read as a heading with a stray chevron rather than something you
 *   could open. It borrows the search field's own border and fill, which is
 *   what makes the two read as siblings instead of as a label above a control.
 * - `inline`: a compact peer of other ghost controls below a composer. It
 *   shares their muted resting text and foreground-alpha hover, while its
 *   list still uses the same full host-row vocabulary as every other surface.
 * - `panel-header`: the picker IS the top strip of the card it heads (the
 *   header's usage popover). Here a floating list is actively wrong: a rounded
 *   panel inset inside a rounded panel puts two borders a few pixels apart on
 *   every edge, and the result reads as an unrelated menu that happened to land
 *   there rather than as this row's choices. So the trigger goes full-bleed and
 *   square, and the list drops flush from its bottom edge at exactly its width
 *   — one shared edge, one continuous surface.
 */
export type HostSwitcherSurface = "rail" | "panel-header" | "field" | "inline";

interface HostSwitcherSurfacePresentation {
  /**
   * On the rail: a filled row, not a bordered card. It has to read as a CONTROL
   * among navigation — the sections below it are transparent rows, so a quiet
   * fill separates "this thing opens" from "this thing navigates" without
   * adding a second vertical edge beside the rail's own border, which is what
   * made the earlier bordered version look like a panel wedged into the
   * sidebar. Muted, never accent: the accent is spoken for by the selected
   * section.
   *
   * As a panel header: no resting fill and no radius. The strip already has the
   * card's own edges around it and a divider under it, so a second rounded fill
   * inside them is the "panel wedged into a panel" problem again, one level in.
   * The hover fill still says it opens.
   */
  readonly trigger: string;
  /** Squares off the two corners that would cut back in under the strip. */
  readonly list: string;
  /**
   * Flush against the trigger's bottom edge as a panel header, so the list's
   * own top edge lands ON the strip's divider instead of drawing a second line
   * a few pixels under it. On the rail the usual float is right — there is no
   * card edge for it to double up against.
   */
  readonly sideOffsetPx: number;
}

const HOST_SWITCHER_SURFACES: Record<
  HostSwitcherSurface,
  HostSwitcherSurfacePresentation
> = {
  rail: {
    trigger: "rounded-md bg-foreground/5 hover:bg-foreground/7",
    list: "",
    sideOffsetPx: 4,
  },
  "panel-header": {
    trigger: "hover:bg-foreground/5",
    list: "rounded-t-none",
    sideOffsetPx: 0,
  },
  field: {
    // The search field's own tokens (`InputGroup`), one control above it.
    trigger:
      "rounded-lg border border-control-border bg-input/25 hover:bg-input/40 dark:hover:bg-input/40",
    list: "",
    sideOffsetPx: 4,
  },
  inline: {
    trigger:
      "h-auto w-fit max-w-full gap-1.5 rounded-lg px-1.5 py-1 text-muted-foreground hover:bg-foreground/5 hover:text-foreground",
    list: "",
    sideOffsetPx: 4,
  },
};

const HOST_SWITCHER_ACTIONS: Record<
  HostSwitcherActionKind,
  HostSwitcherActionPresentation
> = {
  "add-host": {
    label: "Add host…",
    icon: Plus,
    testId: "settings-host-switcher-add",
    emptyTestId: "settings-host-switcher-empty-add",
  },
  "manage-hosts": {
    label: "Manage hosts…",
    icon: Settings,
    testId: "settings-host-switcher-manage",
    emptyTestId: "settings-host-switcher-empty-manage",
  },
};

/**
 * THE host selector. Settings, monitoring surfaces, worktree pickers, and the
 * composer all mount this component. They may write different selections, but
 * host rows, states, keyboard behavior, and menu layout stay identical.
 *
 * It replaced four separate `Select`s (Providers' header, Worktrees' toolbar,
 * the snapshots row, the agent-instructions strip) that differed in width,
 * placement and scoping mechanism while doing one job — and, in an earlier
 * pass, a whole second "Hosts" page that duplicated every host verb.
 *
 * The caller's `intent` owns the consequence of choosing; it never changes the
 * picker anatomy or invents a second status vocabulary.
 */
interface HostSwitcherProps {
  readonly hosts: readonly HostScopeOption[];
  readonly selected: HostScopeOption | null;
  readonly onSelect: (hostId: string) => boolean | void;
  readonly recentIds?: readonly string[];
  /** Read the current option from the caller's scope before applying an explicit choice. */
  readonly readHostAtDispatch?: (hostId: string) => HostScopeOption | null;
  /** Record only a choice the staging or pin owner explicitly accepted. */
  readonly onAccepted?: (hostId: string) => void;
  /**
   * How this list ends — see `HostSwitcherAction`.
   *
   * `null` for a surface with nowhere to send host management - the onboarding
   * tour renders outside the app shell, so the Settings overlay it would open
   * has no surface to appear on, and a row that does nothing is worse than no
   * row. The empty-list branch then states the fact and offers no verb.
   */
  readonly action: HostSwitcherAction | null;
  /** Where this picker sits — see `HostSwitcherSurface`. */
  readonly surface: HostSwitcherSurface;
  /**
   * What choosing a host here DOES. `bind` surfaces (the composer, the worktree
   * pickers) and `pin` surfaces (the composer and scoped tools) require a host
   * this client can dial; `view` surfaces may point at one regardless. See
   * `HostPickIntent`.
   */
  readonly intent: HostPickIntent;
  readonly consequence: {
    readonly heading: string;
    readonly hint: string;
  } | null;
  /**
   * Per-host reasons THIS surface cannot use a host, keyed by `hostId` — the
   * fork dialog's "needs update" for a target that does not speak the fork RPC
   * at the required minor. `NO_HOST_OPTION_REFUSALS` for every surface that has
   * none, which is all of them but that one.
   */
  readonly refusalByHostId: ReadonlyMap<string, string>;
  /**
   * Every row but this one is inert with NO explanation on it — the calling
   * surface owns the sentence. `null` imposes nothing. See `HostSection`.
   */
  readonly inertExceptHostId: string | null;
  /**
   * The surface owns the selection right now — a submission is in flight, or it
   * is pinned to one host. The trigger goes inert rather than opening a list
   * whose every row would be refused.
   */
  readonly disabled: boolean;
  readonly isLoading: boolean;
  /** A host list request FAILED, so an empty `hosts` proves nothing. */
  readonly listsFailed: boolean;
  /**
   * The account has a registered host though `hosts` lists none: a picker
   * over one configuration's computers, none of which this app can show.
   */
  readonly accountHasHost: boolean;
  readonly onRetryLists: () => void;
  /**
   * Resolves each row's projected update state, or `null` for a picker that
   * does not show update badges.
   *
   * `null` for three of the four callers — the landing workspace selector, the
   * header rate-limit popover, the resource monitor — because the settled
   * product decision puts fleet update state in **Settings**, and `intent` is
   * not a proxy for that (those popovers are `view` surfaces too). Only
   * `SettingsSidebar` passes a resolver.
   *
   * Passing the RESOLVER rather than a flag is what keeps this honest: a
   * surface can only badge state it already has, so no picker can turn badges
   * on and reach for a per-row query to feed them — which is the "Settings
   * does not silently connect to other hosts to improve their badges" rule.
   */
  readonly updateViewForHost: ((hostId: string) => FleetUpdateView) | null;
  /**
   * The composer and new-terminal pickers' mode, or `null` for every other
   * list. See `HostSwitcherComposerMode`.
   */
  readonly composer: HostSwitcherComposerMode | null;
  /**
   * Resolves each row's environment label (Tracy Bots), or `null` for a
   * picker that does not say. Settings' host list is the one caller: the
   * environment is changed there, so it is read there. Same shape as
   * `updateViewForHost`, for the same reason - a resolver, never a flag.
   */
  readonly environmentLabelForHost: ((hostId: string) => string | null) | null;
}

export function HostSwitcher(props: HostSwitcherProps): ReactNode {
  const [open, setOpen] = useState(false);
  const { contentRef, onOpenAutoFocus: coarseOpenAutoFocus } =
    useCoarsePointerOpenAutoFocus();
  useRefreshHostDirectoryOnOpen(open);
  const { hosts, selected } = props;
  const surface = HOST_SWITCHER_SURFACES[props.surface];

  // The empty state keys on the LIST, not on the selection.
  //
  // Keying it on `selected === null` conflated two opposite situations: "you
  // own no hosts" and "the host you were viewing was deregistered". The second
  // one still has hosts, and this early return replaced the picker with a dead
  // div — removing the only way back to a working host, and taking Settings'
  // `Add host…` with it, since that footer is its sole opener. So the one moment
  // a person most needs the picker was the one moment it disappeared.
  if (
    hosts.length === 0 &&
    props.composer === null &&
    selected?.health.state !== "removed" &&
    selected?.sandbox?.state !== "destroyed"
  ) {
    return (
      <HostSwitcherEmptyList
        listsFailed={props.listsFailed}
        isLoading={props.isLoading}
        accountHasHost={props.accountHasHost}
        onRetryLists={props.onRetryLists}
        trailingAction={hostSwitcherTrailingAction(
          props.action,
          props.composer,
        )}
      />
    );
  }

  return (
    <span className="flex w-full min-w-0 items-center gap-1">
      {/* The gear keeps its size. The trigger yields width, so the row stays
          inside its container and a long staged label truncates. */}
      <span className="min-w-0 flex-1">
        <PickerPopover open={open} onOpenChange={setOpen}>
          <HostSwitcherTrigger
            intent={props.intent}
            hosts={props.hosts}
            selected={selected}
            disabled={props.disabled}
            surfaceKind={props.surface}
            surface={surface}
            composer={props.composer}
          />
          <PickerPopoverContent
            sheetTitle="Computer"
            align="start"
            sideOffset={surface.sideOffsetPx}
            // Never narrower than the row it drops out of. A list floating at its
            // own width under a wider trigger reads as an unrelated panel that
            // happened to land there — the connection between "this row" and "these
            // choices" is carried by the shared left edge AND the shared width. The
            // 25rem is a FLOOR for the narrow case (the rail, whose trigger is far
            // too narrow to read host names in), not a size: it is what the five
            // type filters need to share one line.
            className={cn(
              "w-[min(90vw,25rem)] min-w-[var(--radix-popover-trigger-width)] max-w-[var(--radix-popover-content-available-width)]",
              // The whole list needs more than a few rows of room: too little
              // under the trigger puts it above.
              "has-data-host-browse:min-h-[min(27rem,45dvh)]",
              surface.list,
            )}
            data-testid="settings-host-switcher-list"
            {...{ [HOST_SWITCHER_LIST_ATTRIBUTE]: "true" }}
            ref={contentRef}
            onOpenAutoFocus={(event) => {
              if (contentRef.current?.querySelector("input"))
                coarseOpenAutoFocus(event);
            }}
            onInteractOutside={(event) =>
              preserveWhenNestedOverlay(event, contentRef.current)
            }
            // The list is portalled, but React still bubbles its keys up the
            // tree it was mounted from: a composer above this picker would
            // take the search's keystrokes (an Enter that picks a row would
            // also send the draft).
            onKeyDown={(event) => event.stopPropagation()}
          >
            <HostSwitcherMenu {...props} onDismiss={() => setOpen(false)} />
            {/* The same "a FAILED list is not an empty account" rule, at its third
              consumer — the non-empty case. When one source list fails while the
              other still contributes rows, `hosts` is nonempty, so the empty
              branch above never runs and nothing said the picture was partial:
              the sidebar presented half an account as all of it. The rows stay
              usable; this footer says what is missing and offers the retry. */}
            {/* Rows can be listed while a list is still on its first read (a
              sandbox list withholds its rows until it answers): say more are
              coming, so the rows shown do not read as the whole account. */}
            {props.isLoading ? (
              <div
                className="flex items-center gap-2 border-t border-border/60 px-3 py-2"
                data-testid="settings-host-switcher-loading-more"
              >
                <AgentSpinningDots
                  className={undefined}
                  testId={undefined}
                  variant={undefined}
                  tone="muted"
                />
                <span className="text-ui-xs text-muted-foreground">
                  {hosts.length === 0
                    ? "Finding your hosts…"
                    : "Loading more hosts…"}
                </span>
              </div>
            ) : null}
            {props.listsFailed && !props.isLoading ? (
              <div
                className="flex items-center justify-between gap-2 border-t border-border/60 px-3 py-2"
                data-testid="settings-host-switcher-partial-failure"
              >
                <span className="text-ui-xs text-muted-foreground">
                  {hosts.length === 0
                    ? "Couldn't load your hosts"
                    : "Some hosts may be missing"}
                </span>
                <button
                  type="button"
                  onClick={props.onRetryLists}
                  className="shrink-0 rounded-md px-1 py-0.5 text-ui-xs text-primary transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  data-testid="settings-host-switcher-retry-lists"
                >
                  Try again
                </button>
              </div>
            ) : null}
          </PickerPopoverContent>
        </PickerPopover>
      </span>
      <HostSwitcherStagedGear
        composer={props.composer}
        disabled={props.disabled}
      />
    </span>
  );
}

/** The staged New row's gear beside the trigger: the shape sheet. */
function HostSwitcherStagedGear(props: {
  readonly composer: HostSwitcherComposerMode | null;
  readonly disabled: boolean;
}): ReactNode {
  const { composer } = props;
  if (composer === null || composer.stagedConfigurationKey === null) {
    return null;
  }
  const configurationKey = composer.stagedConfigurationKey;
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      className="shrink-0"
      aria-label="Change the staged sandbox's shape"
      data-testid="host-switcher-staged-gear"
      disabled={props.disabled || composer.stagedBusy}
      onClick={() => composer.onOpenShape(configurationKey)}
    >
      <Settings aria-hidden />
    </Button>
  );
}

/** The picker's place when it lists no host: why, and what to do. */
function HostSwitcherEmptyList(props: {
  readonly listsFailed: boolean;
  readonly isLoading: boolean;
  readonly accountHasHost: boolean;
  readonly onRetryLists: () => void;
  readonly trailingAction:
    | (HostSwitcherActionPresentation & { readonly onSelect: () => void })
    | null;
}): ReactNode {
  const { trailingAction } = props;
  // A FAILED list is not an empty account, here as much as in the gate — the
  // same rule, at its second consumer. This branch used to claim "No hosts
  // yet" and offer the trailing action over a union that was empty because a
  // request never came back: contradicting the panel beside it, and letting
  // Add record an empty known-hosts snapshot that a later successful retry
  // turned into "your existing host just connected". Retry is the honest
  // action; the rest returns the moment the claim can be made.
  if (props.listsFailed && !props.isLoading) {
    return (
      <div
        className="flex w-full flex-col gap-2 px-3 py-2"
        data-testid="settings-host-switcher-lists-failed"
      >
        <span className="text-ui-xs text-muted-foreground">
          Couldn&apos;t load your hosts
        </span>
        <button
          type="button"
          onClick={props.onRetryLists}
          className="inline-flex items-center gap-1.5 self-start rounded-md px-1 py-0.5 text-ui-xs text-primary transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          data-testid="settings-host-switcher-retry-lists"
        >
          Try again
        </button>
      </div>
    );
  }
  let emptyLine = "No hosts yet";
  if (props.isLoading) emptyLine = "Finding your hosts…";
  else if (props.accountHasHost) emptyLine = CONFIGURATION_HOSTS_HIDDEN_LINE;
  return (
    <div
      className="flex w-full flex-col gap-2 px-3 py-2"
      data-testid="settings-host-switcher-empty"
    >
      <span className="text-ui-xs text-muted-foreground">{emptyLine}</span>
      {/* Genuinely zero hosts is exactly when this action matters most, and
          it used to be unreachable here — the only opener lived in a popover
          this branch returned before rendering. */}
      {props.isLoading || trailingAction === null ? null : (
        <button
          type="button"
          onClick={trailingAction.onSelect}
          className="inline-flex items-center gap-1.5 self-start rounded-md px-1 py-0.5 text-ui-xs text-primary transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          data-testid={trailingAction.emptyTestId}
        >
          <trailingAction.icon className="size-3.5 shrink-0" />
          {trailingAction.label}
        </button>
      )}
    </div>
  );
}

/** The list's ending: the caller's action, or the composer's Manage row. */
function hostSwitcherTrailingAction(
  action: HostSwitcherAction | null,
  composer: HostSwitcherComposerMode | null,
): (HostSwitcherActionPresentation & { readonly onSelect: () => void }) | null {
  if (composer !== null) {
    return {
      label: MANAGE_SANDBOXES_IN_SETTINGS,
      icon: Settings,
      testId: "host-switcher-manage-sandboxes",
      emptyTestId: "host-switcher-empty-manage-sandboxes",
      onSelect: composer.onManage,
    };
  }
  if (action === null) return null;
  return { ...HOST_SWITCHER_ACTIONS[action.kind], onSelect: action.onSelect };
}

/** Keep the shared identity, status and payer once when adding the composer's own facts. */
function composerRowFacts(
  composer: HostSwitcherComposerMode | null,
  choice: HostChoice,
): string | null {
  if (composer === null) return null;
  const known = new Set(
    [choice.detail, choice.consequence].flatMap(
      (line) => line?.split(" · ") ?? [],
    ),
  );
  const tag = composer.tagFor(choice.hostId);
  const lines = [...composer.subLinesFor(choice.hostId)];
  if (tag !== null) lines.push(tag);
  const facts = lines
    .flatMap((line) => line.split(" · "))
    .filter((fact) => {
      if (known.has(fact)) return false;
      known.add(fact);
      return true;
    });
  return facts.length === 0 ? null : facts.join(" · ");
}

function unavailableSelection(
  props: HostSwitcherProps,
  selectedId: string | null,
  byId: ReadonlyMap<string, unknown>,
): string | null {
  const { composer } = props;
  if (composer !== null && composer.stagedLabel !== null) {
    const configuration = composer.stagedConfigurationKey;
    const present =
      configuration === null
        ? selectedId !== null && byId.has(selectedId)
        : composer.newRows.some(
            (row) => row.configurationKey === configuration,
          );
    return present ? null : "This sandbox isn't available. Pick another.";
  }
  return props.selected?.health.state === "removed" ||
    props.selected?.sandbox?.state === "destroyed"
    ? "This host isn't available. Pick another."
    : null;
}

function AddHostRow(props: { readonly onDismiss: () => void }): ReactNode {
  const openConnectComputer = useOpenConnectComputer();
  const { label, icon: Icon, testId } = HOST_SWITCHER_ACTIONS["add-host"];
  return (
    <button
      type="button"
      className={HOST_PICKER_ACTION_ROW}
      data-testid={testId}
      onClick={() => {
        props.onDismiss();
        openConnectComputer();
      }}
    >
      <Icon aria-hidden className={HOST_PICKER_ACTION_ICON} />
      {label}
    </button>
  );
}

function hostSwitcherMenuFooter(
  props: HostSwitcherProps & { readonly onDismiss: () => void },
  unavailable: string | null,
): ReactNode {
  const { composer, onDismiss } = props;
  const hideAddHost =
    props.action?.kind === "add-host" &&
    props.hosts.length === 0 &&
    (props.isLoading || props.listsFailed);
  const action = hostSwitcherTrailingAction(
    hideAddHost ? null : props.action,
    composer,
  );
  if (action === null && composer === null && unavailable === null) return null;
  return (
    <>
      {unavailable !== null ? (
        <p role="status" className={HOST_PICKER_STATUS_LINE}>
          {unavailable}
        </p>
      ) : null}
      {composer === null ? null : (
        <>
          <HostSwitcherNewSandbox
            composer={composer}
            disabled={props.disabled}
            onDismiss={onDismiss}
          />
          {composer.showConnectComputer ? (
            // Starts on the rows' icon column.
            <div className="px-2 py-1">
              <ConnectComputerAction
                beforeOpen={() => {
                  onDismiss();
                  return true;
                }}
                size="sm"
              />
            </div>
          ) : null}
          {composer.showConnectComputer ||
          composer.pickMode === "transfer" ? null : (
            <AddHostRow onDismiss={onDismiss} />
          )}
        </>
      )}
      {action === null ? null : (
        <button
          type="button"
          className={HOST_PICKER_ACTION_ROW}
          data-testid={action.testId}
          onClick={() => {
            onDismiss();
            action.onSelect();
          }}
        >
          <action.icon aria-hidden className={HOST_PICKER_ACTION_ICON} />
          {action.label}
        </button>
      )}
    </>
  );
}

function HostSwitcherMenu(
  props: HostSwitcherProps & { readonly onDismiss: () => void },
): ReactNode {
  const { composer, onDismiss } = props;
  const selectedId = selectedDestinationId(props.selected, composer);
  const { rows, byId } = hostSwitcherChoices(props, selectedId);
  const choices = rows.map((choice) => {
    const row = byId.get(choice.hostId);
    if (!row || row.surfaceState.kind === "inert") return choice;
    const view = props.updateViewForHost?.(choice.hostId);
    const update = view ? hostOptionUpdateBadge(view) : null;
    const environment = props.environmentLabelForHost?.(choice.hostId);
    const note = row.host.terminalRunNote;
    if (!update && !environment && !note) return choice;
    return {
      ...choice,
      compactLabel: choice.compactLabel ?? update,
      detail: [choice.detail, update, environment, note]
        .filter(Boolean)
        .join(" · "),
    };
  });
  const fullyNamed = hostsNeedingFullName(choices);
  const shortIds = buildShortHostIds(choices);
  const unavailable = unavailableSelection(props, selectedId, byId);
  const [lifetime] = useState(captureAccountWriteLifetime);
  const choose = (hostId: string): void => {
    const row = byId.get(hostId);
    if (!accountWriteLifetimeCurrent(lifetime)) return;
    const host = liveSwitcherHost(
      props,
      row,
      selectedId,
      props.readHostAtDispatch,
    );
    if (host === null) return;
    // A transfer to the chat's own host does nothing, including when it sleeps.
    if (composer?.pickMode === "transfer" && hostId === selectedId) {
      onDismiss();
      return;
    }
    const staged = composer?.onPickHost(host);
    if (staged === false) return;
    const accepted = props.onSelect(hostId);
    if (accepted === false) return;
    if (composer === null && props.intent !== "view")
      wakeSandboxOnPick(host, null);
    if (
      composer?.pickMode !== "transfer" &&
      [accepted, staged].includes(true)
    ) {
      props.onAccepted?.(hostId);
    }
    onDismiss();
  };
  return (
    <>
      {props.consequence?.hint ? (
        <p className="px-3 pt-2 text-ui-xs text-muted-foreground">
          {props.consequence.hint}
        </p>
      ) : null}
      <HostChoiceList
        key={composer === null ? props.intent : (composer.pickMode ?? "stage")}
        choices={choices}
        selectedId={selectedId}
        recentIds={props.recentIds ?? []}
        heading={props.consequence?.heading ?? "Choose a host"}
        alwaysShowSearch={composer !== null || props.intent !== "view"}
        onChoose={choose}
        refreshControl={<HostPickerRefreshControl />}
        onDismiss={onDismiss}
        getRowDetails={(choice) => composerRowFacts(composer, choice)}
        renderRow={(choice) => {
          const row = byId.get(choice.hostId);
          return row ? (
            <HostOptionRow
              host={row.host}
              choiceName={
                fullyNamed.has(choice.hostId)
                  ? choice.name
                  : shortMachineName(choice.name)
              }
              fullName={choice.name}
              wrapName={fullyNamed.has(choice.hostId)}
              shortId={
                choice.kind === "computer"
                  ? twinShortId(shortIds, choice.hostId)
                  : null
              }
            />
          ) : null;
        }}
        renderAction={(choice) => {
          const row = byId.get(choice.hostId);
          const sandbox = row?.host.sandbox;
          const summary =
            sandbox === undefined || sandbox === null
              ? null
              : sandboxWaitingForCapacity(sandbox);
          return row?.surfaceState.kind !== "inert" && summary !== null ? (
            <SandboxCapacityWait summary={summary} actionOnly />
          ) : null;
        }}
        footer={hostSwitcherMenuFooter(props, unavailable)}
      />
    </>
  );
}

/** A host's short id, where another host has its full name; else `null`. */
function twinShortId(
  shortIds: ReadonlyMap<
    string,
    { readonly shortId: string; readonly isDuplicateName: boolean }
  >,
  hostId: string,
): string | null {
  const id = shortIds.get(hostId);
  return id?.isDuplicateName === true ? id.shortId : null;
}

function triggerName(name: string | null, needsFullName: boolean): string {
  if (name === null) return "Select a host";
  return needsFullName ? name : shortMachineName(name);
}

/**
 * What the trigger reads. A staged pick names what the first action will
 * create or wake, in place of the host the composer resolves to until then.
 */
function hostSwitcherTriggerText(
  intent: HostPickIntent,
  selected: HostScopeOption | null,
  composer: HostSwitcherComposerMode | null,
  /** What tells the selected host from the others in the list. */
  identity: {
    readonly needsFullName: boolean;
    readonly shortId: string | null;
  },
): {
  readonly label: string;
  /** What the trigger draws of `label`: a computer's short name. */
  readonly shown: string;
  readonly ariaLabel: string;
  readonly status: string | null;
} {
  const stagedLabel = composer === null ? null : composer.stagedLabel;
  if (stagedLabel !== null) {
    return {
      label: stagedLabel,
      shown: stagedLabel,
      ariaLabel: `Host: ${stagedLabel}`,
      status: null,
    };
  }
  const status =
    selected === null
      ? null
      : hostOptionStatusWord(selected, AVAILABLE_HOST_ROW_SURFACE_STATE);
  const name = selected?.name ?? null;
  const spokenStatus =
    status !== null && selected?.sandbox?.frozen
      ? `${status} · ${HOST_FROZEN_WORD}`
      : status;
  return {
    label: name ?? "Select a host",
    shown: triggerName(name, identity.needsFullName),
    ariaLabel: hostSwitcherLabel(
      intent,
      name === null || identity.shortId === null
        ? name
        : `${name} ${identity.shortId}`,
      spokenStatus,
    ),
    status,
  };
}

/** The staged create is running: a spinner in the trigger. */
function HostSwitcherStagedBusy(props: {
  readonly composer: HostSwitcherComposerMode | null;
}): ReactNode {
  if (props.composer === null || !props.composer.stagedBusy) return null;
  return (
    <AgentSpinningDots
      className={undefined}
      testId="host-switcher-staged-busy"
      variant={undefined}
      tone="muted"
    />
  );
}

/**
 * The trigger's tooltip. An empty label renders a Slot instead of a Tooltip,
 * which remounts the trigger and drops keyboard focus, so the name is always
 * the label and the tooltip opens only while that name is cut off or drawn
 * short.
 */
function useHostSwitcherTriggerTooltip(
  label: string,
  drawnShort: boolean,
  nameRef: RefObject<HTMLSpanElement | null>,
) {
  const [open, setOpen] = useState(false);
  // A closed trigger needs no layout. While open, the name can start
  // fitting either because the label changed or the trigger grew.
  useLayoutEffect(() => {
    const name = nameRef.current;
    if (!open || drawnShort || name === null) return;
    const closeIfFits = (): void => {
      if (!isTextTruncated(name)) setOpen(false);
    };
    closeIfFits();
    const observer = new ResizeObserver(closeIfFits);
    observer.observe(name);
    return () => observer.disconnect();
  }, [drawnShort, label, nameRef, open]);
  return {
    open,
    onOpenChange: (next: boolean) => {
      const name = nameRef.current;
      setOpen(next && name !== null && (drawnShort || isTextTruncated(name)));
    },
  };
}

function HostSwitcherTrigger(props: {
  readonly intent: HostPickIntent;
  readonly hosts: HostSwitcherProps["hosts"];
  readonly selected: HostScopeOption | null;
  readonly disabled: boolean;
  readonly surfaceKind: HostSwitcherSurface;
  readonly surface: HostSwitcherSurfacePresentation;
  readonly composer: HostSwitcherComposerMode | null;
}): ReactNode {
  const { selected } = props;
  const selectedShortId =
    selected === null ||
    selected.sandbox !== null ||
    (props.composer !== null && props.composer.stagedLabel !== null)
      ? null
      : twinShortId(buildShortHostIds(props.hosts), selected.hostId);
  const text = hostSwitcherTriggerText(props.intent, selected, props.composer, {
    needsFullName:
      selected !== null &&
      hostsNeedingFullName(props.hosts).has(selected.hostId),
    shortId: selectedShortId,
  });
  const triggerStatus = text.status;
  const nameRef = useRef<HTMLSpanElement>(null);
  const tooltip = useHostSwitcherTriggerTooltip(
    text.label,
    text.shown !== text.label,
    nameRef,
  );

  return (
    <TooltipWrapper
      label={text.label}
      side="top"
      sideOffset={6}
      align={undefined}
      open={tooltip.open}
      onOpenChange={tooltip.onOpenChange}
    >
      <PickerPopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          // The DESTINATION belongs in the accessible name, not just the role.
          // A bare "Host" would tell a screen-reader user what the control is
          // for while withholding the one thing it displays.
          // Named for what choosing DOES here. "Settings host" is the viewing
          // scope; a `bind` surface is choosing the host the window runs on, and
          // a screen reader that hears "Settings host" in the composer is being
          // told about a different control than the one it is on.
          aria-label={text.ariaLabel}
          disabled={props.disabled}
          data-testid="settings-host-switcher"
          className={cn(
            "group/host-switcher h-auto w-full min-w-0 justify-start gap-3 px-3 py-2 text-start",
            props.surface.trigger,
          )}
        >
          <HostSwitcherStagedBusy composer={props.composer} />
          {props.surfaceKind !== "rail" || selected === null ? null : (
            <HostGlyph
              host={selected}
              className="size-4 shrink-0 text-muted-foreground"
            />
          )}
          <span className="flex min-w-0 flex-1 items-center gap-2">
            <span
              ref={nameRef}
              className={cn(
                "min-w-0 flex-1 truncate text-ui-sm font-medium",
                selected === null || props.surfaceKind === "inline"
                  ? "text-muted-foreground"
                  : "text-foreground",
                !props.disabled && "group-hover/host-switcher:text-foreground",
              )}
            >
              {text.shown}
            </span>
            <HostShortId shortId={selectedShortId} />
            {triggerStatus === null ? null : (
              <span className="flex shrink-0 items-center gap-2 text-ui-xs whitespace-nowrap text-muted-foreground">
                <span data-testid="settings-host-switcher-status">
                  {triggerStatus}
                </span>
                {selected?.sandbox?.frozen ? (
                  <Badge variant="warning">{HOST_FROZEN_WORD}</Badge>
                ) : null}
              </span>
            )}
          </span>
          <HostSwitcherTriggerKind
            surfaceKind={props.surfaceKind}
            selected={selected}
          />
          <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
        </Button>
      </PickerPopoverTrigger>
    </TooltipWrapper>
  );
}

/** A panel header's kind word. The rail shows the kind as its glyph instead. */
function HostSwitcherTriggerKind(props: {
  readonly surfaceKind: HostSwitcherSurface;
  readonly selected: HostScopeOption | null;
}): ReactNode {
  if (props.surfaceKind !== "panel-header") return null;
  if (props.selected === null || props.selected.kind === null) return null;
  return (
    <span className="shrink-0 text-ui-xs font-normal text-muted-foreground">
      {" "}
      {HOST_KIND_WORDS[props.selected.kind]}
    </span>
  );
}

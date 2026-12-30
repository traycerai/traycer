import { CopyTaskLinkMenuItem } from "@/components/epics/copy-task-link-menu-item";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { TabAppearanceMenu } from "./tab-appearance-menu";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  accountWideAnswerer,
  isTeamComputer,
  readProcessHostRpcTierPlan,
} from "@traycer-clients/shared/host-client/host-rpc-routing";
import {
  getEpicSessionHostId,
  useEpicSessionHostIdForEpic,
} from "@/lib/registries/epic-session-registry";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useOptionalHostClient } from "@/lib/host";
import { useIsAssistantTask } from "@/hooks/epic/use-is-assistant-task";
import { useServingPeerHostId } from "@/lib/host/serving-decision";
import {
  readServingTierHostId,
  useAppServingDecision,
} from "@/lib/host/app-serving-decision";
import { useCallback, useSyncExternalStore, type ReactNode } from "react";
import { useTabRecovery } from "@/lib/tab-recovery/use-tab-recovery";
import { formatChordForDisplay } from "@/lib/keybindings/chord";
import { useShownChord } from "@/stores/settings/keybinding-store";
import {
  ArrowLeftRight,
  CopyPlus,
  ExternalLink,
  Maximize2,
  PanelLeft,
  PanelLeftClose,
  PanelRightClose,
  Pencil,
  Pin,
  SplitSquareHorizontal,
  X,
} from "lucide-react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { ShortcutHint } from "@/components/ui/shortcut-hint";
import {
  useComputerTaskPinReading,
  usePoolTaskPinReading,
  type TaskPinnedState,
} from "@/hooks/epic/use-epic-task-pinned-states-query";
import { useStartPageSent } from "@/hooks/sandboxes/use-start-page-opening";
import { useEpicPinLocalHomeSupported } from "@/hooks/epic/use-epic-pin-local-home-support";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
} from "@/components/ui/context-menu";
import { CustomizeLayoutMenuItem } from "@/components/layout-editor/customize-layout-menu-item";
import { LayoutRegionContextMenuWithItems } from "@/components/layout-editor/region-quick-verbs";
import { writeArrangementField } from "@/lib/layout/arrangement-gestures";
import { TAB_STRIP_PLACEMENT_OPTIONS } from "@/components/layout-editor/regions/region-grammar";
import { useArrangementValue } from "@/lib/layout-overrides";
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import type { HeaderTab } from "@/stores/tabs/types";
import {
  useHasTabsAfter,
  useCloseTabsAfter,
} from "@/components/layout/dialogs/use-close-tab-flow";
import { useTabStripPlacement } from "./use-tab-strip-placement";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { isPreservedOrphanEpic } from "./preserved-orphan-epic";
import {
  TAB_SPLIT_COMMANDS,
  resolveTabSplitCommandAvailability,
  type TabSplitCommandAvailability,
  type TabSplitCommandId,
} from "@/stores/tabs/tab-split-commands";

export interface TaskListPinOverride {
  /** Whether the row is drawn in Pinned (read or saved copy, plus in-flight pins). */
  readonly pinned: boolean;
  /**
   * Present when the row is drawn in Pinned so the menu offers Unpin without
   * waiting for `taskPinnedState`, taking `home` from the Pinned row itself.
   */
  readonly pinnedRow: {
    readonly home: "cloud" | "local";
    readonly hostId: string | null;
  } | null;
}

interface TabContextMenuContentProps {
  readonly tab: HeaderTab;
  readonly canClose: boolean;
  readonly canCloseOtherTabs: boolean;
  readonly canOpenInNewWindow: boolean;
  readonly canEditTitle: boolean;
  readonly taskPinnedState: TaskPinnedState | null;
  /** Resolved pin state from the task list's Pinned block, when inside it. */
  readonly taskListPin?: TaskListPinOverride | null;
  readonly isTaskPinPending: boolean;
  /** The strip's close flow for this tab, the same one its hover × runs. */
  readonly onClose: (tab: HeaderTab) => void;
  readonly onCloseOtherTabs: (tab: HeaderTab) => void;
  readonly onDuplicateTab: (tab: HeaderTab) => void;
  readonly onOpenInNewWindow: (tab: HeaderTab) => void;
  readonly onSplitCommand: (id: TabSplitCommandId, tab: HeaderTab) => void;
  /** Switches the epic tab title into the inline editable input. */
  readonly onEditTitle: (() => void) | null;
  readonly onSetTaskPinned: (pinned: boolean) => void;
  readonly onSetAddressedTaskPinned?: AddressedTaskPin;
}

type AddressedTaskPin = (pinned: boolean, reading: TaskPinnedState) => void;

/**
 * Why the tab's History pin is unavailable, or `null` when it is not.
 *
 * The row reasons win over the session one: `local-home` / preserved-orphan are
 * facts about the epic, while a withdrawn cloud verdict is a condition the user
 * can recover from - and naming the recoverable one for a row that could never
 * be pinned would point them at the wrong problem. Same ordering, same
 * carve-out, and the same reasoning as `historyPinUnavailableReason`; the two
 * are the desktop-History and tab-strip halves of one rule and must not drift.
 */
function tabPinUnavailableReason(input: {
  readonly localOnly: boolean;
  readonly preservedOrphan: boolean;
  readonly cloudAuthorized: boolean;
  /** `epic.setPinned@1.1` negotiated - see `useEpicPinLocalHomeSupported`. */
  readonly localHomePinSupported: boolean;
  /**
   * A reading EXISTS but is not an answer (`pinnedKnown: false`): the batch
   * settled without resolving this epic. Distinct from no reading at all,
   * which is a question still in flight and keeps the spinner.
   */
  readonly pinReadingUnanswered: boolean;
}):
  | "local-home"
  | "pin-unknown"
  | "preserved-orphan"
  | "unverified-session"
  | null {
  // The two row reasons are SPLIT rather than one `"row"` verdict, and that is
  // no longer cosmetic. They were collapsed while both were permanent and both
  // wore the same label; `local-home` is now conditional on the host, so a
  // single verdict would have to pick one of two sentences for two states that
  // have stopped coinciding - and the surviving one, preserved-orphan, is the
  // one whose epic is NOT merely local ("its cloud copy was deleted").
  if (input.preservedOrphan) return "preserved-orphan";
  // A local-homed tab RETURNS from here either way and never reaches the
  // session check. The `@1.1` host serves this pin off its own disk - its
  // resolver admits on the local `epicHomeVerdict` and returns before any
  // cloud header is built - so no cloud capability is spent and a withdrawn
  // verdict is not a reason to refuse. `useEpicSetPinned` carries the same
  // exemption at dispatch.
  if (input.localOnly) {
    // Two different unavailabilities, and they used to share one verdict
    // because they shared one sentence ("stored on the connected device" was
    // true of both). Now that the `local-home` sentence names a remedy - a
    // newer host - a row whose pin reading simply never arrived must not wear
    // it: that host may already speak `@1.1`, and telling the person to update
    // it changes nothing. Checked first because it is the more specific fact.
    if (input.pinReadingUnanswered) return "pin-unknown";
    return input.localHomePinSupported ? null : "local-home";
  }
  if (!input.cloudAuthorized) return "unverified-session";
  // A cloud-homed row the host settled without resolving - a cloud leg past
  // its deadline, a 5xx, an errored chunk. Before this arm it had no entry at
  // all and spun forever, because "still loading" was the only state a
  // missing reading could render. Opening the menu re-asks
  // (`useRetryUnansweredTaskPinReading`), so the label resolves itself when
  // the host answers.
  if (input.pinReadingUnanswered) return "pin-unknown";
  return null;
}

/**
 * The pin item's label. States the CONDITION rather than predicting an event:
 * "available after cloud sync" promises a sync a free-tier account never gets,
 * and a stale `home: "local"` reading would keep promising it for an epic
 * already in the cloud.
 */
function pinActionLabel(
  unavailableReason:
    | "local-home"
    | "pin-unknown"
    | "preserved-orphan"
    | "unverified-session"
    | null,
  taskPinned: boolean | null,
): string {
  // Three different unavailabilities, and one label cannot honestly cover any
  // two of them: each names its own remedy (a host update, nothing, a
  // sign-in), and stating one for a row in another state sends the person to
  // fix the wrong thing. None of them says WHERE the task lives - see
  // `history-pin-availability.ts` for that rule.
  if (unavailableReason === "local-home") {
    return "Pin \u2014 needs a newer host";
  }
  // No remedy named on purpose: the reading may still arrive (a live session
  // that has not resolved it yet) or never (a host that does not own the
  // epic), and neither is something the person can act on from this menu.
  if (unavailableReason === "pin-unknown") {
    return "Pin \u2014 pin state unknown";
  }
  if (unavailableReason === "preserved-orphan") {
    return "Pin \u2014 task deleted";
  }
  if (unavailableReason === "unverified-session") {
    return "Pin \u2014 sign-in not confirmed";
  }
  return taskPinned === true ? "Unpin" : "Pin";
}

function resolveTaskListPinState(
  reading: TaskPinnedState | null,
  override: TaskListPinOverride | null | undefined,
  fallbackHostId: string | null,
): {
  readonly taskPinned: boolean | null;
  readonly effectiveReading: TaskPinnedState | null;
} {
  if (override === null || override === undefined) {
    return {
      taskPinned: reading === null ? null : reading.pinned,
      effectiveReading: reading,
    };
  }
  if (override.pinned && override.pinnedRow !== null) {
    const effectiveReading: TaskPinnedState =
      reading !== null && reading.pinnedKnown
        ? { ...reading, pinned: true }
        : {
            pinned: true,
            pinnedKnown: true,
            home: override.pinnedRow.home === "local" ? "local" : undefined,
            hostId:
              reading?.hostId ?? fallbackHostId ?? override.pinnedRow.hostId,
          };
    return { taskPinned: true, effectiveReading };
  }
  return {
    taskPinned: reading === null ? null : false,
    effectiveReading: reading === null ? null : { ...reading, pinned: false },
  };
}

interface EpicTabMenuItemsProps {
  readonly tab: Extract<HeaderTab, { kind: "epic" }>;
  readonly canEditTitle: boolean;
  readonly isTaskPinPending: boolean;
  readonly preservedOrphan: boolean;
  readonly taskListPin?: TaskListPinOverride | null;
  readonly onEditTitle: (() => void) | null;
}

function EpicTabMenuHeader(
  props: EpicTabMenuItemsProps & { readonly children?: ReactNode },
): ReactNode {
  if (!props.canEditTitle && props.children === undefined) return null;
  return (
    <>
      {props.canEditTitle ? (
        <ContextMenuItem
          disabled={props.onEditTitle === null}
          onSelect={props.onEditTitle ?? undefined}
          data-testid={`tab-edit-title-epic-${props.tab.id}`}
        >
          <Pencil />
          Edit Title
        </ContextMenuItem>
      ) : null}
      {props.children}
      <ContextMenuSeparator />
    </>
  );
}

function EpicTabMenuItems(
  props: EpicTabMenuItemsProps & {
    readonly taskPinnedState: TaskPinnedState | null;
    readonly fallbackHostId: string | null;
    readonly teamComputer: boolean;
    readonly onSetTaskPinned: (
      pinned: boolean,
      reading: TaskPinnedState | null,
    ) => void;
  },
): React.ReactNode {
  const { id: tabId } = props.tab;
  // An old phase has no task address until it is converted.
  const isConverting = useEpicCanvasStore(
    (state) => state.tabsById[tabId]?.surfaceMode?.kind === "phase-migration",
  );
  const { taskPinned, effectiveReading } = resolveTaskListPinState(
    props.taskPinnedState,
    props.taskListPin,
    props.fallbackHostId,
  );
  const localOnly = effectiveReading?.home === "local";
  const pinReadingUnanswered =
    effectiveReading !== null && !effectiveReading.pinnedKnown;
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  // The computer that owns this local task supplies its pin capability.
  const localHomePinSupported = useEpicPinLocalHomeSupported(
    effectiveReading?.hostId,
  );
  // A team computer accepts the caller's local pins only. Even a known
  // personal pin from the window or the Pinned list cannot be changed there.
  if (props.teamComputer && !localOnly) return <EpicTabMenuHeader {...props} />;
  const pinUnavailableReason = tabPinUnavailableReason({
    localOnly,
    preservedOrphan: props.preservedOrphan,
    cloudAuthorized,
    localHomePinSupported,
    // Passed as its own fact rather than folded into `localHomePinSupported`:
    // a negotiated `@1.1` only enables the control where there is a real pin
    // reading to toggle, but a missing reading is a different unavailability
    // from an old host and wears a different sentence.
    pinReadingUnanswered,
  });
  const pinUnavailable = pinUnavailableReason !== null;
  return (
    <EpicTabMenuHeader {...props}>
      <ContextMenuItem
        // Keep explanations keyboard-reachable. Radix skips disabled items
        // during navigation, so only pending reads and writes use disabled.
        disabled={taskPinned === null || props.isTaskPinPending}
        aria-disabled={pinUnavailable || undefined}
        // The REASON, not the raw row fact. `localOnly` no longer implies the
        // pin is unavailable - a `@1.1` host pins a local-homed epic - so an
        // attribute keyed on the row would keep marking an ENABLED item as
        // unavailable, which is both a lie to a reader and a test pinning the
        // wrong thing.
        data-local-home-pin-unavailable={
          pinUnavailableReason === "local-home" || undefined
        }
        data-preserved-orphan-pin-unavailable={
          pinUnavailableReason === "preserved-orphan" || undefined
        }
        onSelect={(event) => {
          if (pinUnavailable || taskPinned === null) {
            event.preventDefault();
            return;
          }
          props.onSetTaskPinned(!taskPinned, effectiveReading);
        }}
        data-testid={`tab-pin-history-${tabId}`}
      >
        <Pin className={taskPinned === true ? "fill-current" : undefined} />
        {pinActionLabel(pinUnavailableReason, taskPinned)}
        {!pinUnavailable && (taskPinned === null || props.isTaskPinPending) ? (
          <AgentSpinningDots
            className="ml-auto"
            testId={`tab-pin-history-spinner-${tabId}`}
            variant={undefined}
            tone="muted"
          />
        ) : null}
      </ContextMenuItem>
      {isConverting ? null : (
        <CopyTaskLinkMenuItem epicId={props.tab.epicId} menu="context" />
      )}
    </EpicTabMenuHeader>
  );
}

interface AddressedEpicTabMenuProps extends EpicTabMenuItemsProps {
  readonly existingReading: TaskPinnedState | null;
  readonly onSetAddressedTaskPinned: AddressedTaskPin | undefined;
}

function WindowEpicTabMenuItems(
  props: AddressedEpicTabMenuProps & {
    readonly onSetTaskPinned: (pinned: boolean) => void;
  },
): ReactNode {
  // Without a pool, cloud writes follow the window, even for a task opened elsewhere.
  const windowHostId = useServingPeerHostId();
  const windowHost = useHostDirectoryEntry(windowHostId);
  return (
    <EpicTabMenuItems
      {...props}
      taskPinnedState={props.existingReading}
      fallbackHostId={null}
      teamComputer={windowHost !== null && isTeamComputer(windowHost)}
      onSetTaskPinned={(pinned, reading) => {
        if (reading !== null && props.onSetAddressedTaskPinned !== undefined) {
          props.onSetAddressedTaskPinned(pinned, reading);
        } else {
          props.onSetTaskPinned(pinned);
        }
      }}
    />
  );
}

function AddressedEpicTabMenuItems(
  props: AddressedEpicTabMenuProps,
): ReactNode {
  const sessionHostId = useEpicSessionHostIdForEpic(props.tab.epicId);
  const windowHostId = useServingPeerHostId();
  const sessionHost = useHostDirectoryEntry(sessionHostId);
  const teamComputer = sessionHost !== null && isTeamComputer(sessionHost);
  const poolAnswersList =
    accountWideAnswerer(
      "epic.listTasks",
      null,
      useAppServingDecision("epic.listTasks"),
    ) === "pool";
  if (
    poolAnswersList &&
    sessionHostId === POOL_HOST_ID &&
    props.existingReading?.home !== "local"
  ) {
    return <PoolEpicTabMenuItems {...props} sessionHostId={sessionHostId} />;
  }
  if (
    sessionHostId !== null &&
    sessionHostId !== POOL_HOST_ID &&
    (poolAnswersList || teamComputer)
  ) {
    return (
      <ComputerEpicTabMenuItems
        key={sessionHostId}
        {...props}
        hostId={sessionHostId}
        teamComputer={teamComputer}
      />
    );
  }
  const reading = props.existingReading;
  return (
    <AddressedPinItems
      {...props}
      sessionHostId={sessionHostId}
      teamComputer={false}
      reading={
        sessionHostId !== null &&
        windowHostId !== null &&
        reading !== null &&
        (reading.home !== "local" || reading.hostId === sessionHostId)
          ? { ...reading, hostId: sessionHostId }
          : null
      }
    />
  );
}

function PoolEpicTabMenuItems(
  props: AddressedEpicTabMenuProps & {
    readonly sessionHostId: string | null;
  },
): ReactNode {
  const reading = usePoolTaskPinReading(props.tab.epicId);
  return (
    <AddressedPinItems {...props} teamComputer={false} reading={reading} />
  );
}

function ComputerEpicTabMenuItems(
  props: AddressedEpicTabMenuProps & {
    readonly hostId: string;
    readonly teamComputer: boolean;
  },
): ReactNode {
  const reading = useComputerTaskPinReading(
    props.tab.epicId,
    props.hostId,
    props.existingReading,
  );
  return (
    <AddressedPinItems
      {...props}
      sessionHostId={props.hostId}
      reading={reading}
    />
  );
}

function AddressedPinItems(
  props: AddressedEpicTabMenuProps & {
    readonly reading: TaskPinnedState | null;
    readonly teamComputer: boolean;
    readonly sessionHostId: string | null;
  },
): ReactNode {
  const { reading, sessionHostId, onSetAddressedTaskPinned, tab } = props;
  const hostClient = useOptionalHostClient();
  return (
    <EpicTabMenuItems
      {...props}
      taskPinnedState={onSetAddressedTaskPinned === undefined ? null : reading}
      taskListPin={
        onSetAddressedTaskPinned === undefined ? null : props.taskListPin
      }
      fallbackHostId={sessionHostId}
      onSetTaskPinned={(pinned, effectiveReading) => {
        if (
          effectiveReading !== null &&
          canDispatchAddressedPin({
            epicId: tab.epicId,
            effectiveReading,
            taskListPin: props.taskListPin ?? null,
            callerHostId: hostClient?.getActiveHostId() ?? null,
          })
        ) {
          onSetAddressedTaskPinned?.(pinned, effectiveReading);
        }
      }}
    />
  );
}

function canDispatchAddressedPin(input: {
  readonly epicId: string;
  readonly effectiveReading: TaskPinnedState;
  readonly taskListPin: TaskListPinOverride | null;
  readonly callerHostId: string | null;
}): boolean {
  const liveSessionHostId = getEpicSessionHostId(input.epicId);
  if (liveSessionHostId !== null) {
    return liveSessionHostId === input.effectiveReading.hostId;
  }
  const pinnedRowHostId =
    input.taskListPin?.pinned === true
      ? (input.taskListPin.pinnedRow?.hostId ?? null)
      : null;
  if (
    pinnedRowHostId === null ||
    input.effectiveReading.hostId !== pinnedRowHostId
  ) {
    return false;
  }
  return (
    pinnedRowHostId ===
    readServingTierHostId("epic.listPinned", input.callerHostId, null, null)
  );
}

export function TabContextMenuContent(
  props: TabContextMenuContentProps,
): React.ReactNode {
  const recovery = useTabRecovery();
  const reopenChord = useShownChord("tab.reopen");
  const duplicateChord = useShownChord("epic.duplicate-tab");
  // `epic.close` is the strip tab's chord. `tab.close` (⌘W) closes the active
  // tile INSIDE the task, so showing it here would promise the wrong close.
  const closeChord = useShownChord("epic.close");
  const {
    tab,
    canClose,
    canCloseOtherTabs,
    canOpenInNewWindow,
    canEditTitle,
    taskPinnedState: existingPinReading,
    taskListPin,
    isTaskPinPending,
    onClose,
    onCloseOtherTabs,
    onDuplicateTab,
    onOpenInNewWindow,
    onSplitCommand,
    onEditTitle,
    onSetTaskPinned,
    onSetAddressedTaskPinned,
  } = props;
  const preservedOrphan = usePreservedOrphanSession(tab);

  const isAssistantTask = useIsAssistantTask(
    tab.kind === "epic" ? tab.epicId : null,
  );
  const showDuplicate = tab.canDuplicate && !isAssistantTask;
  // Its task may exist by now, and only this window learns of it.
  const messageSent = useStartPageSent(tab.kind === "draft" ? tab.id : null);
  const showOpenInNewWindow = tab.canOpenInNewWindow && !messageSent;
  let epicMenu: ReactNode = null;
  if (tab.kind === "epic") {
    const pinProps = {
      tab,
      canEditTitle,
      isTaskPinPending,
      preservedOrphan,
      taskListPin,
      onEditTitle,
      existingReading: existingPinReading,
      onSetAddressedTaskPinned,
    };
    epicMenu =
      readProcessHostRpcTierPlan().pool === null ? (
        <WindowEpicTabMenuItems
          {...pinProps}
          onSetTaskPinned={onSetTaskPinned}
        />
      ) : (
        <AddressedEpicTabMenuItems {...pinProps} />
      );
  }

  return (
    <ContextMenuContent
      // Opened where the row was pressed, it opens toward the wider side and
      // keeps to the room there, which on a phone is less than its width.
      className="max-w-(--radix-popper-available-width)"
      onCloseAutoFocus={(event) => event.preventDefault()}
    >
      <TabAppearanceMenu tab={tab} />
      {epicMenu}
      {showDuplicate ? (
        <ContextMenuItem
          onSelect={() => onDuplicateTab(tab)}
          data-testid={`tab-duplicate-${tab.kind}-${tab.id}`}
        >
          <CopyPlus />
          Duplicate Tab
          {duplicateChord === null ? null : (
            <ShortcutHint>
              <span className="ml-auto text-ui-xs text-muted-foreground">
                {formatChordForDisplay(duplicateChord)}
              </span>
            </ShortcutHint>
          )}
        </ContextMenuItem>
      ) : null}
      {showDuplicate ? <ContextMenuSeparator /> : null}
      {showOpenInNewWindow ? (
        <ContextMenuItem
          disabled={!canOpenInNewWindow}
          onSelect={() => onOpenInNewWindow(tab)}
          data-testid={`tab-open-new-window-${tab.kind}-${tab.id}`}
        >
          <ExternalLink />
          Open in New Window
        </ContextMenuItem>
      ) : null}
      {showOpenInNewWindow ? <ContextMenuSeparator /> : null}
      <TabSplitMenuItems tab={tab} onSplitCommand={onSplitCommand} />
      <ContextMenuSeparator />
      <TabPlacementSubmenu />
      <CustomizeLayoutMenuItem target={null} />
      <ContextMenuSeparator />
      {/* The collapsed rail tile draws no hover ×, so for it this item is the
          only pointer close. Offered everywhere so the menu reads the same in
          every placement. */}
      <ContextMenuItem
        disabled={!canClose}
        onSelect={() => onClose(tab)}
        data-testid={`tab-close-${tab.kind}-${tab.id}-menu`}
      >
        <X />
        Close Tab
        {closeChord === null ? null : (
          <ShortcutHint>
            <span className="ml-auto text-ui-xs text-muted-foreground">
              {formatChordForDisplay(closeChord)}
            </span>
          </ShortcutHint>
        )}
      </ContextMenuItem>
      <ContextMenuItem
        disabled={!canCloseOtherTabs}
        onSelect={() => onCloseOtherTabs(tab)}
        data-testid={`tab-close-others-${tab.kind}-${tab.id}`}
      >
        <X />
        Close Other Tabs
      </ContextMenuItem>
      <CloseTabsAfterMenuItem tab={tab} />
      <ContextMenuSeparator />
      <ContextMenuItem
        disabled={!recovery.available}
        data-testid="tab-reopen-closed"
        onSelect={() => {
          void recovery.reopen();
        }}
      >
        Reopen Closed Tab
        {reopenChord === null ? null : (
          <ShortcutHint>
            <span className="ml-auto text-ui-xs text-muted-foreground">
              {formatChordForDisplay(reopenChord)}
            </span>
          </ShortcutHint>
        )}
      </ContextMenuItem>
    </ContextMenuContent>
  );
}

/**
 * Closes the tabs drawn after this one. Named for the way the strip runs on
 * screen, so it reads "Below" wherever the tabs are a vertical list. Its own
 * component so the strip is only read while the menu is open: the content is
 * not mounted otherwise.
 */
function CloseTabsAfterMenuItem(props: { readonly tab: HeaderTab }): ReactNode {
  const { tab } = props;
  const closeTabsAfter = useCloseTabsAfter();
  const placement = useTabStripPlacement();
  const hasTabsAfter = useHasTabsAfter(tab);
  return (
    <ContextMenuItem
      disabled={!hasTabsAfter}
      onSelect={() => closeTabsAfter(tab)}
      data-testid={`tab-close-after-${tab.kind}-${tab.id}`}
    >
      <X />
      {placement === "top" ? "Close Tabs to the Right" : "Close Tabs Below"}
    </ContextMenuItem>
  );
}

function TabPlacementSubmenu(): ReactNode {
  // The menu edits the saved layout even when the window overrides placement.
  const placement = useArrangementValue("tabStripPlacement");
  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger>
        <PanelLeft aria-hidden />
        Tabs Placement
      </ContextMenuSubTrigger>
      <ContextMenuSubContent>
        <ContextMenuRadioGroup value={placement} aria-label="Tabs Placement">
          {TAB_STRIP_PLACEMENT_OPTIONS.map((option) => (
            <ContextMenuRadioItem
              key={option.value}
              value={option.value}
              data-testid={`tab-strip-placement-${option.value}`}
              onSelect={() => {
                writeArrangementField("tabStripPlacement", option.value);
              }}
            >
              {option.label}
            </ContextMenuRadioItem>
          ))}
        </ContextMenuRadioGroup>
      </ContextMenuSubContent>
    </ContextMenuSub>
  );
}

/**
 * The right-click menu of Tracy: the row's own layout verbs, the
 * tabs' placement, then the way into the layout editor on that row - the
 * region menu every other piece of chrome has, with the placement group added.
 */
export function FixedTabContextMenu(props: {
  readonly regionId: "tracyTab";
  readonly children: ReactNode;
}): ReactNode {
  return (
    <LayoutRegionContextMenuWithItems
      regionId={props.regionId}
      extraItems={
        <>
          <TabPlacementSubmenu />
          <ContextMenuSeparator />
        </>
      }
    >
      {props.children}
    </LayoutRegionContextMenuWithItems>
  );
}

/**
 * `epic.getTaskContexts` cannot express a list row's preservation marker.
 * Its `staleTime: Infinity` cache can therefore still report the deleted
 * cloud task as pinnable. A live epic session has the host's durable pause
 * reason, which is the authoritative open-tab signal for this exception.
 */
function usePreservedOrphanSession(tab: HeaderTab): boolean {
  const epicId = tab.kind === "epic" ? tab.epicId : null;
  const registry = getOpenEpicRegistry();
  const subscribe = useCallback(
    (listener: () => void): (() => void) => {
      if (epicId === null) return () => {};
      let unsubscribeStore: (() => void) | null = null;
      const bindStore = (): void => {
        unsubscribeStore?.();
        const handle = registry.peek(epicId);
        unsubscribeStore =
          handle === null ? null : handle.store.subscribe(listener);
      };
      bindStore();
      const unsubscribeRegistry = registry.subscribe(() => {
        bindStore();
        listener();
      });
      return () => {
        unsubscribeRegistry();
        unsubscribeStore?.();
      };
    },
    [epicId, registry],
  );
  const getSnapshot = useCallback(
    (): boolean => epicId !== null && isPreservedOrphanEpic(epicId),
    [epicId],
  );
  return useSyncExternalStore(subscribe, getSnapshot, () => false);
}

/**
 * The split-command section. Availability is resolved here at render time so
 * the menu reflects the live layout. Group-scoped commands remain directly in
 * the main menu: in a split, the creation commands above them are disabled, so
 * a second arrangement submenu only adds an unnecessary navigation step.
 */
function TabSplitMenuItems(props: {
  readonly tab: HeaderTab;
  readonly onSplitCommand: (id: TabSplitCommandId, tab: HeaderTab) => void;
}): React.ReactNode {
  const { tab, onSplitCommand } = props;
  const splitAvailability = resolveTabSplitCommandAvailability({
    kind: tab.kind,
    id: tab.id,
  });
  const showsGroupCommands =
    splitAvailability.swap ||
    splitAvailability.separate ||
    splitAvailability.closeLeft !== null ||
    splitAvailability.closeRight !== null;

  return (
    <>
      <ContextMenuItem
        disabled={!splitAvailability.add}
        onSelect={() => onSplitCommand(TAB_SPLIT_COMMANDS.add.id, tab)}
        data-testid={`tab-add-split-${tab.kind}-${tab.id}`}
      >
        <SplitSquareHorizontal />
        {TAB_SPLIT_COMMANDS.add.label}
      </ContextMenuItem>
      <ContextMenuItem
        disabled={!splitAvailability.pair}
        onSelect={() => onSplitCommand(TAB_SPLIT_COMMANDS.pair.id, tab)}
        data-testid={`tab-pair-current-${tab.kind}-${tab.id}`}
      >
        {TAB_SPLIT_COMMANDS.pair.label}
      </ContextMenuItem>
      {showsGroupCommands ? (
        <>
          <ContextMenuSeparator />
          <TabSplitArrangeItems
            tab={tab}
            availability={splitAvailability}
            onSplitCommand={onSplitCommand}
          />
        </>
      ) : null}
    </>
  );
}

/**
 * The four group-scoped verbs, ordered to match the platform browser: separate,
 * then the per-side closes, then reverse. Shared verbatim by the arrange
 * submenu and by an empty half's own menu, so the two can never drift.
 */
function TabSplitArrangeItems(props: {
  readonly tab: HeaderTab;
  readonly availability: TabSplitCommandAvailability;
  readonly onSplitCommand: (id: TabSplitCommandId, tab: HeaderTab) => void;
}): React.ReactNode {
  const { tab, availability, onSplitCommand } = props;
  return (
    <>
      <ContextMenuItem
        disabled={!availability.separate}
        onSelect={() => onSplitCommand(TAB_SPLIT_COMMANDS.separate.id, tab)}
        data-testid={`tab-separate-split-${tab.kind}-${tab.id}`}
      >
        <Maximize2 />
        {TAB_SPLIT_COMMANDS.separate.label}
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem
        disabled={availability.closeLeft === null}
        onSelect={() => onSplitCommand(TAB_SPLIT_COMMANDS.closeLeft.id, tab)}
        data-testid={`tab-close-left-${tab.kind}-${tab.id}`}
      >
        <PanelLeftClose />
        {TAB_SPLIT_COMMANDS.closeLeft.label}
      </ContextMenuItem>
      <ContextMenuItem
        disabled={availability.closeRight === null}
        onSelect={() => onSplitCommand(TAB_SPLIT_COMMANDS.closeRight.id, tab)}
        data-testid={`tab-close-right-${tab.kind}-${tab.id}`}
      >
        <PanelRightClose />
        {TAB_SPLIT_COMMANDS.closeRight.label}
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem
        disabled={!availability.swap}
        onSelect={() => onSplitCommand(TAB_SPLIT_COMMANDS.swap.id, tab)}
        data-testid={`tab-swap-split-${tab.kind}-${tab.id}`}
      >
        <ArrowLeftRight />
        {TAB_SPLIT_COMMANDS.swap.label}
      </ContextMenuItem>
    </>
  );
}

/**
 * Menu for a split group's empty half. That half has no tab of its own, so the
 * commands resolve against the populated partner - which names the same group -
 * and are shown flat rather than nested, since the menu is already scoped to
 * this split. Without it, right-clicking a "Choose view" half did nothing.
 */
export function SplitSlotMenuContent(props: {
  readonly partner: HeaderTab;
  readonly onSplitCommand: (id: TabSplitCommandId, tab: HeaderTab) => void;
}): React.ReactNode {
  const availability = resolveTabSplitCommandAvailability({
    kind: props.partner.kind,
    id: props.partner.id,
  });
  return (
    <ContextMenuContent onCloseAutoFocus={(event) => event.preventDefault()}>
      <TabSplitArrangeItems
        tab={props.partner}
        availability={availability}
        onSplitCommand={props.onSplitCommand}
      />
    </ContextMenuContent>
  );
}

/** Click-menu counterpart to the flattened context-menu arrangement section. */
export function SplitQuickActionsMenuContent(props: {
  readonly tab: HeaderTab;
  readonly onSplitCommand: (id: TabSplitCommandId, tab: HeaderTab) => void;
}): React.ReactNode {
  const availability = resolveTabSplitCommandAvailability({
    kind: props.tab.kind,
    id: props.tab.id,
  });
  return (
    <DropdownMenuContent
      align="start"
      className="w-52"
      onCloseAutoFocus={(event) => event.preventDefault()}
    >
      <DropdownMenuItem
        disabled={!availability.separate}
        onSelect={() =>
          props.onSplitCommand(TAB_SPLIT_COMMANDS.separate.id, props.tab)
        }
        data-testid={`split-quick-separate-${props.tab.kind}-${props.tab.id}`}
      >
        <Maximize2 />
        {TAB_SPLIT_COMMANDS.separate.label}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem
        disabled={availability.closeLeft === null}
        onSelect={() =>
          props.onSplitCommand(TAB_SPLIT_COMMANDS.closeLeft.id, props.tab)
        }
        data-testid={`split-quick-close-left-${props.tab.kind}-${props.tab.id}`}
      >
        <PanelLeftClose />
        {TAB_SPLIT_COMMANDS.closeLeft.label}
      </DropdownMenuItem>
      <DropdownMenuItem
        disabled={availability.closeRight === null}
        onSelect={() =>
          props.onSplitCommand(TAB_SPLIT_COMMANDS.closeRight.id, props.tab)
        }
        data-testid={`split-quick-close-right-${props.tab.kind}-${props.tab.id}`}
      >
        <PanelRightClose />
        {TAB_SPLIT_COMMANDS.closeRight.label}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem
        disabled={!availability.swap}
        onSelect={() =>
          props.onSplitCommand(TAB_SPLIT_COMMANDS.swap.id, props.tab)
        }
        data-testid={`split-quick-swap-${props.tab.kind}-${props.tab.id}`}
      >
        <ArrowLeftRight />
        {TAB_SPLIT_COMMANDS.swap.label}
      </DropdownMenuItem>
    </DropdownMenuContent>
  );
}

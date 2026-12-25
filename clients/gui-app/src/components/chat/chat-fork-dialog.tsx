import { useQueryClient } from "@tanstack/react-query";
import { readNegotiatedMethodVersion } from "@/lib/host/read-negotiated-method-version";
import { captureAccountWriteLifetime } from "@/lib/persist/preference-storage";
import { useUltracodeCarrierSupported } from "@/components/home/data/model-ultracode";
import { useEnvironmentCloud } from "@/hooks/environment/use-environment-cloud";
import { signedInUserId } from "@/lib/sandboxes/sandbox-account-fence";
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { toast } from "sonner";
import { useStore } from "zustand";
import { useProfilePinRemoved } from "@/hooks/providers/use-profile-pin-removed";
import { v4 as uuidv4 } from "uuid";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ComposerStagedSurfaceKeyProvider } from "@/components/composer/composer-staged-sandbox-context";
import {
  HarnessModelPicker,
  type OpenForHarness,
} from "@/components/home/pickers/harness-model-picker";
import { chatMaxModeContextForToolbar } from "@/components/home/data/model-max-mode";
import { ActiveHostWorkspaceControls } from "@/components/home/host-workspace-selector/host-workspace-selector";
import type { HostWorkspaceControlsHostScope } from "@/components/home/host-workspace-selector/host-workspace-controls-scope";
import { isHostSwitcherListInteraction } from "@/components/settings/host-scope/host-switcher-portal";
import { SurfaceActivityProvider } from "@/components/home/composer/surface-activity-context";
import { useSurfaceActivity } from "@/components/home/composer/surface-activity-hooks";
import { useFocusedPaneModalOpen } from "@/components/epic-tabs/pane-visibility-context";
import { useComposerToolbarStore } from "@/components/home/hooks/use-composer-toolbar-store";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useStageFallbackHostLine } from "@/hooks/sandboxes/use-stage-fallback-host-line";
import { useHostDirectoryList } from "@/hooks/host/use-host-directory-list-query";
import { useEffectiveHostId } from "@/hooks/host/use-effective-host-id";
import {
  useNeedsUpdateToStartNotice,
  useOlderTraycerHostIds,
} from "@/lib/bots-in-tasks/older-computer";
import { hostNeedsUpdateToStart } from "@/lib/host/older-host";
import { useHostNegotiatedMethodVersions } from "@/hooks/host/use-host-negotiated-method-version";
import { useHostCapabilityProbe } from "@/hooks/host/use-host-capability-probe";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { useCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import { useEpicNestedFocusNavigation } from "@/hooks/epic/use-epic-nested-focus-navigation";
import { useIsAssistantTask } from "@/hooks/epic/use-is-assistant-task";
import { useEpicCreateChatForHostClient } from "@/hooks/epic/use-epic-chat-mutations";
import { chatHistoryUnavailableReportContext } from "@/components/courier/chat-history-fact";
import { ReportIssueAction } from "@/components/report-issue/report-issue-action";
import {
  pressedSignInCurrent,
  isAttachEnvironmentUnsupported,
  toastAttachEnvironmentNeedsOwnHost,
  useEpicAttachEnvironment,
} from "@/hooks/epic/use-epic-attach-environment-mutation";
import { useHostOwnerTeamId } from "@/hooks/sandboxes/use-on-team-sandbox";
import { useCloneSourceOwnerUserId } from "@/hooks/chats/use-clone-source-owner";
import {
  useChatPublicationState,
  readChatPublicationState,
} from "@/hooks/chats/use-chat-publication-state-query";
import { useTabHostClient } from "@/hooks/host/use-tab-host-client";
import { useHostClient } from "@/lib/host";
import { buildChatRunSettings } from "@/lib/composer/chat-run-settings";
import { fallbackSeedSource } from "@/lib/composer/composer-seed-source";
import { capturedTaskPin } from "@/lib/composer/new-bot-pick";
import { openCreatedChatWhenProjectedWithNavigation } from "@/lib/commands/actions/new-chat";
import {
  chatForkSource,
  forkModeTitlePrefix,
} from "@/lib/chats/chat-fork-source";
import {
  forkDestinationOf,
  openForkedThread,
} from "@/lib/bots-in-tasks/start-thread";
import {
  pendingForkChatStagingKey,
  applyWorktreeStagingWrite,
  type WorktreeStagingKey,
  useWorktreeIntentStagingStore,
  worktreeStagingKeyString,
} from "@/stores/worktree/worktree-intent-staging-store";
import { clearChatForkWorkspace } from "@/lib/worktree/chat-fork-workspace-staging";
import { useSeededWorkspaceSnapshotStore } from "@/stores/worktree/seeded-workspace-snapshot-store";
import { useWorktreeIntentMemoryStore } from "@/stores/worktree/worktree-intent-memory-store";
import {
  chipModelName,
  type ComposerToolbarStore,
} from "@/stores/composer/composer-toolbar-store";
import type { ChatForkMode } from "@/components/chat/chat-message";
import {
  CHAT_FORK_NEEDS_UPDATE_WORD,
  chatForkCrossHostExplanations,
  chatForkHostRefusals,
  chatForkInitialHostId,
  chatForkLatestDescription,
  chatForkTargetSupport,
  chatForkRemoteClassState,
  chatForkTargetVerdict,
  CHAT_FORK_SECOND_CHAT_NOTICE,
  remoteClassIsUnreachable,
  remoteClassNotice,
  verdictAllowsSubmit,
  type ChatForkTargetVerdict,
  type ChatForkTargetSupport,
} from "@/components/chat/chat-fork-target";
import type { ForkWorkspaceSeed } from "@/lib/worktree/fork-workspace-seed";
import type { SeedIntentOverride } from "@/lib/worktree/worktree-intent-seeding";
import { readSeededLaunchWorkspace } from "@/lib/worktree/seeded-launch-worktree-intent";
import {
  emptyLandingDraftWorkspaceSnapshot,
  type LandingDraftWorkspaceSnapshot,
} from "@/stores/home/landing-draft-store";
import { deriveWorkspaceMode } from "@/lib/worktree/workspace-mode";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { usePrimaryActionShortcut } from "@/hooks/use-primary-action-shortcut";
import {
  useInTaskSandboxStagingSurface,
  type SandboxStagingSurface,
} from "@/components/composer/use-sandbox-staging";
import {
  handPendingSandboxSend,
  pickedRunSettings,
} from "@/lib/sandboxes/pending-sandbox-send";
import {
  readStagedSandbox,
  useStagedSandbox,
  useStagedSandboxStore,
  type StagedSandboxTarget,
  type StagedSandbox,
} from "@/stores/composer/staged-sandbox-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  transitionPendingSend,
  UNKNOWN_PENDING_SEND_FACTS,
} from "@/lib/sandboxes/pending-sandbox-send-transition";
import { createEmptyNewConversationContent } from "@/stores/epics/new-conversation-modal-store";
import type { StageConfiguration } from "@/lib/sandboxes/sandbox-stage-model";
import { ComposerHostNotice } from "@/components/home/composer/composer-host-notice";
import { useStagedSendSignInCheck } from "@/hooks/sandboxes/use-staged-send-sign-in-check";
import { useProviderPackGateForClient } from "@/hooks/providers/use-provider-pack-gate";
import { carryComposerDraft } from "@/lib/drafts/carry-composer-draft";
import { PrimaryActionShortcutHint } from "@/components/ui/primary-action-shortcut-hint";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { useChatTitleKind } from "@/lib/bots-in-tasks/use-chat-title-kind";
import { chatNoun, displayTitle } from "@/lib/display-title";

const activeChatForkWorkspaceOwnerByKey = new Map<string, symbol>();

/**
 * The seed for a cross-host target this dialog has not retained a workspace for
 * yet. One shared instance on purpose: the picker keys its re-seed on identity,
 * and every host with nothing staged has the same nothing to show.
 */
const EMPTY_CROSS_HOST_WORKSPACE: LandingDraftWorkspaceSnapshot =
  emptyLandingDraftWorkspaceSnapshot();

/**
 * The scratch slots one open fork dialog owns.
 *
 * There is one per target host now (see `pendingForkChatStagingKey`), so a
 * dialog that retargets picks up slots as it goes and has to give all of them
 * back when it closes — not just the one it happens to be sitting on. The owner
 * symbol is what keeps a closing dialog from clearing a slot a second dialog
 * (another tile, another split pane) has since claimed.
 */
interface ForkWorkspaceStagingSession {
  readonly owner: symbol;
  readonly touched: Map<string, WorktreeStagingKey>;
}

export interface ChatForkDialogTarget {
  readonly sourceChatId: string;
  readonly sourceChatTitle: string;
  // null asks the destination to choose its latest available checkpoint on submit.
  readonly assistantMessageId: string | null;
  // Q&A forks identify the exact interview block within an assistant row;
  // ordinary message-level forks leave this null and retain the whole row.
  readonly interviewBlockId: string | null;
  readonly parentId: string | null;
  readonly settingsSeed: ChatRunSettings;
  // The full seed (intent + folder snapshot) projected from the source chat's
  // visible workspace. The dialog applies it through the shared seedIntent ->
  // seedEntryForFolder path.
  readonly workspaceSeed: ForkWorkspaceSeed;
  /**
   * Pre-selection applied on top of the seed's folders: `"worktree-carry"`
   * for an A/B fork (new worktrees off each folder's working tree, carrying
   * uncommitted + staged changes). `null` seeds the source binding verbatim —
   * a Cross Question fork uses this so the fork lands on the chat's own
   * working copy (local folders stay local, an existing worktree is adopted).
   */
  readonly seedIntentOverride: SeedIntentOverride | null;
  /**
   * What the fork does with questions still pending at the boundary:
   * `"settled"` (Cross Question) closes them as inline reference so the
   * fork's composer is immediately free; `"pending"` (A/B Fork) re-opens them
   * as an answerable card. Sent to the host in `forkSource`.
   */
  readonly carriedInterviews: "pending" | "settled";
  /**
   * The fork mode the user chose; drives presentation defaults (the "Cross
   * Question - …" / "A/B Fork - …" title prefix). The workspace and
   * carried-question behavior ride the dedicated fields above.
   */
  readonly forkMode: ChatForkMode;
  /**
   * The host the picker starts on when the dialog opens: the host the user
   * picked in the gesture that opened it (the composer's host switcher), or
   * `null` to start on the source chat's own (tab) host — every per-message
   * fork entry point. A preselection is a starting point only; the user can
   * still retarget inside the dialog, and every cross-host gate (build
   * version, publication) applies to it exactly as to a hand-picked host.
   */
  readonly initialHostId: string | null;
  /**
   * The only hosts the picker lists ("Continue on a <team> host"), or `null`
   * for every host.
   */
  readonly onlyHostIds: ReadonlySet<string> | null;
  /**
   * A New sandbox the chat host chip picked (the sandboxes redesign): the
   * dialog opens with it staged, its consequences under the host list, and
   * Fork creates it, waits for the agent there and forks onto it. `null`
   * stages nothing; `initialHostId` and `onlyHostIds` are `null` with it.
   */
  readonly stagedSandbox: Extract<StagedSandboxTarget, { kind: "new" }> | null;
  /**
   * "Choose another host" copies the unsent draft into the new composer
   * after the clone exists. A cancelled or failed fork copies nothing.
   * A New sandbox has no clone yet when the dialog closes.
   */
  readonly carriesComposerDraft: boolean;
}

interface ChatForkDialogProps {
  readonly open: boolean;
  readonly target: ChatForkDialogTarget | null;
  readonly epicId: string;
  readonly tabId: string;
  readonly onOpenChange: (open: boolean) => void;
}

/**
 * Create the dialog on its first open. Keep it mounted after that so its close
 * transition and any pending fork finish in the same instance.
 */
export const ChatForkDialog = memo(function ChatForkDialog(
  props: ChatForkDialogProps,
) {
  const presentedOpen = useFocusedPaneModalOpen(props.open);
  const [hasOpened, setHasOpened] = useState(props.open);
  if (!hasOpened && props.open) setHasOpened(true);
  if (!hasOpened && !props.open) return null;

  // Catalog subscriptions follow the dialog's presentation, including when
  // its split pane loses focus.
  return (
    <SurfaceActivityProvider active={presentedOpen}>
      <ChatForkDialogBody {...props} />
    </SurfaceActivityProvider>
  );
});

function ChatForkModelPicker(props: {
  readonly store: ComposerToolbarStore;
  readonly selectedHostId: string;
  readonly disabled: boolean;
  readonly openForHarnessRef: RefObject<OpenForHarness | null>;
}) {
  // Catalog updates replace toolbar state. Keep these subscriptions below the
  // dialog's useComposerToolbarStore hook so they cannot re-run its catalog
  // effect when a query returns a new but equivalent array.
  const reasoning = useStore(props.store, (state) => state.reasoning);
  const serviceTier = useStore(props.store, (state) => state.serviceTier);
  const maxModeContext = useMemo(
    () => chatMaxModeContextForToolbar(reasoning, serviceTier),
    [reasoning, serviceTier],
  );
  return (
    <HarnessModelPicker
      withUltracode
      openForHarnessRef={props.openForHarnessRef}
      labelDisplay="responsive"
      store={props.store}
      maxModeContext={maxModeContext}
      withServiceTier
      withReasoning
      disabled={props.disabled}
      registerActivation={false}
      createProfileHostId={props.selectedHostId}
      runTargetHostId={props.selectedHostId}
      // A dialog has no terminal surface to open a setup terminal into, and
      // its selected host may not be the tab's.
      terminalLoginSurface={null}
      profileAdmission={null}
      embedding={null}
    />
  );
}

// Coordinates dialog lifecycle, the dialog-local target host, toolbar state,
// staged worktree state, seeded-profile validation, and the fork mutation in
// one fixed hook order. Splitting this body risks hiding the cross-field submit
// invariants without reducing user-facing behavior.
// eslint-disable-next-line complexity
function ChatForkDialogBody(props: ChatForkDialogProps) {
  const { epicId, onOpenChange, open, tabId, target } = props;
  // The assistant task holds one bot, so a fork there is a thread of it, on
  // its computer and with no folder: the dialog offers neither choice.
  const assistantTask = useIsAssistantTask(epicId);
  const queryClient = useQueryClient();
  const sourceChatKind = useChatTitleKind(target?.sourceChatId ?? null);
  const activityEnabled = useSurfaceActivity();
  const titleInputId = useId();
  // The host the SOURCE chat lives on. It seeds the picker and is the one host
  // a fork can always be served by, since a same-host fork needs no cross-host
  // contract from the target at all.
  const tabHostId = useTabHostId();
  const directoryList = useHostDirectoryList();
  const directoryHostIds = useMemo(
    () => (directoryList.data ?? []).map((entry) => entry.hostId),
    [directoryList.data],
  );
  // A chat started on a computer that runs an older Traycer takes no message
  // from here, so a fork is never sent there.
  const olderHostIds = useOlderTraycerHostIds(directoryHostIds);
  const windowHostId = useEffectiveHostId();
  const [dialogState, setDialogState] = useState(() => ({
    // A lazily mounted dialog still takes the same opening transition.
    open: false,
    title: "",
    hostId: tabHostId,
  }));
  const navigateNestedFocus = useEpicNestedFocusNavigation();
  const openCancelsRef = useRef<Set<() => void> | null>(null);
  const stagingSessionRef = useRef<ForkWorkspaceStagingSession | null>(null);
  // The title field is the first tabbable descendant, so Radix's own
  // open-autofocus lands on it. On a touch pointer that is a request for a
  // software keyboard, over a form whose common path is "accept the seeded
  // title and press Fork". The pointer decides, not the viewport and not the
  // build: a narrow desktop window types with hardware, a tablet at desktop
  // width does not.
  const coarsePointer = useCoarsePointer();
  const contentRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const openCancels = new Set<() => void>();
    openCancelsRef.current = openCancels;
    return () => {
      for (const cancel of openCancels) cancel();
      openCancels.clear();
      openCancelsRef.current = null;
    };
  }, []);

  // The rare case where the source itself is still untitled: there is no name
  // to inherit, so the dialog defaults to EMPTY instead of baking the
  // "Untitled agent" render fallback into a permanent stored title. An empty
  // submit stores "" and the fork is AI-titled from its first message, same
  // as the automatic fork paths; the input's placeholder says what happens.
  const sourceUntitled =
    target !== null && target.sourceChatTitle.trim().length === 0;
  const defaultTitle =
    target === null || sourceUntitled
      ? ""
      : `${forkModeTitlePrefix(target.forkMode)} - ${displayChatTitle(target.sourceChatTitle)}`;

  // Opening resets BOTH the title and the target host: a dialog reopened on a
  // different message must not inherit the last fork's machine any more than it
  // inherits the last fork's name. A target carrying an `initialHostId` (the
  // host-switch gesture) starts on that host instead of the tab's, and a tab
  // on a computer that can't take the fork starts on this window's.
  if (open !== dialogState.open) {
    const openingHostId = assistantTask
      ? tabHostId
      : chatForkInitialHostId({
          initialHostId: target?.initialHostId ?? null,
          sourceHostId: tabHostId,
          windowHostId,
          listedHostIds: directoryHostIds,
          onlyHostIds: target?.onlyHostIds ?? null,
          olderHostIds,
        });
    setDialogState({
      open,
      title: open && target !== null ? defaultTitle : dialogState.title,
      hostId: open ? openingHostId : dialogState.hostId,
    });
  }
  const title = dialogState.title;
  const selectedHostId = dialogState.hostId;
  const setTitle = useCallback((nextTitle: string): void => {
    setDialogState((current) => ({ ...current, title: nextTitle }));
  }, []);
  const selectHostId = useCallback((nextHostId: string): void => {
    setDialogState((current) => ({ ...current, hostId: nextHostId }));
  }, []);
  // The dialog's own staging: the New sandbox the chip picked, or one picked
  // in the dialog's host list. Fork creates it and forks onto it; picking a
  // host drops it.
  const forkSurfaceKey = chatForkSurfaceKey(epicId, tabId);
  const forkStage = useStagedSandbox(forkSurfaceKey);
  // A cross-host fork is a different operation: it cannot carry the source
  // machine's working tree, its folder paths, or the provider's on-disk
  // session. Everything below that changes shape keys on this one fact. A
  // staged sandbox is another machine too.
  const isCrossHost = selectedHostId !== tabHostId || forkStage !== null;
  // The target only exists as far as this dialog is concerned while it is
  // OPEN. `target` outlives a close (the opener keeps the last one), so every
  // read that costs something - the owner resolution's cloud-chat list, the
  // staging-slot ownership below - hangs off this rather than off `target`,
  // which would leave a closed dialog holding a query per chat tile.
  const activeWorkspaceTarget = open ? target : null;

  // Stages the chip's New sandbox while the dialog is open; closing drops
  // whatever is staged. A Fork that took the stage has moved it already.
  useEffect(() => {
    if (activeWorkspaceTarget === null) return;
    if (activeWorkspaceTarget.stagedSandbox !== null) {
      useStagedSandboxStore
        .getState()
        .stage(forkSurfaceKey, activeWorkspaceTarget.stagedSandbox);
    }
    return () => {
      useStagedSandboxStore.getState().clear(forkSurfaceKey);
    };
  }, [activeWorkspaceTarget, forkSurfaceKey]);
  // A team-only list ("Continue on a <team> host") offers no New rows.
  const sandboxStagingSurface = useInTaskSandboxStagingSurface(
    epicId,
    forkSurfaceKey,
    null,
    null,
  );
  const teamOnly = target !== null && target.onlyHostIds !== null;
  const sandboxStaging = useMemo<SandboxStagingSurface | null>(
    () =>
      teamOnly || sandboxStagingSurface === null
        ? null
        : { ...sandboxStagingSurface, stageAction: "fork" },
    [teamOnly, sandboxStagingSurface],
  );
  // A staged fork refused at Fork, said in the dialog as the stage's check
  // reads now, so it follows the pick; any other host pick or stage, or the
  // dialog closing, retires it.
  const [forkRefused, setForkRefused] = useState(false);
  const [refusalFor, setRefusalFor] = useState(forkStage);
  const [refusalHostId, setRefusalHostId] = useState(selectedHostId);
  if (refusalFor !== forkStage || refusalHostId !== selectedHostId) {
    setRefusalFor(forkStage);
    setRefusalHostId(selectedHostId);
    if (forkRefused) setForkRefused(false);
  }

  // EVERY host-derived read in this dialog hangs off this one client - the
  // create call, the harness/model catalog, seeded-profile validation, folder
  // resolution and worktree metadata - so a fork can never be configured
  // against one machine and submitted to another. It is resolved from the
  // dialog's OWN selection and never from the app-wide active host: routing the
  // picker through `directory.selectById` is what made choosing a host here
  // silently rebind the whole window while the fork still went to the tab's
  // host.
  const selectedHostClient = useHostClientForHostId(selectedHostId);
  const createChat = useEpicCreateChatForHostClient(selectedHostClient);
  const stagingKey = useMemo(
    () => pendingForkChatStagingKey(selectedHostId, epicId),
    [epicId, selectedHostId],
  );

  // Host rows are gated on the target's negotiated `epic.createChat` minor: a
  // same-major downgrade Zod-strips the cross-host owner hint in silence, so a
  // build that predates it would take the fork and quietly lose the transcript.
  // The directory is the right list to ask about - a host with no directory
  // entry has no route this client can dial, and its row is already inert for
  // that reason rather than for its build.
  const createChatVersions = useHostNegotiatedMethodVersions(
    directoryHostIds,
    "epic.createChat",
  );
  const hostRefusals = useMemo(
    () =>
      chatForkHostRefusals({
        versionByHostId: createChatVersions,
        sourceHostId: tabHostId,
        olderHostIds,
      }),
    [createChatVersions, olderHostIds, tabHostId],
  );
  // A stage replaces the selected host as the destination. A new sandbox's
  // build is unknown until it has a host; the pending driver checks that host
  // before dispatch. The source's publication gate still applies now.
  let destinationHostId: string | null = selectedHostId;
  if (forkStage !== null) {
    destinationHostId =
      forkStage.target.kind === "existing"
        ? forkStage.target.hostId
        : forkStage.createdHostId;
  }
  const destinationVersion =
    destinationHostId === null
      ? null
      : (createChatVersions.get(destinationHostId) ?? null);
  // Ahead of every build and publication fact, a same-computer fork included:
  // nothing started there could be written to from here.
  const destinationOlderRefusal =
    useNeedsUpdateToStartNotice(destinationHostId);
  let selectedHostSupport: ChatForkTargetSupport = { kind: "supported" };
  if (destinationOlderRefusal !== null) {
    selectedHostSupport = {
      kind: "refused",
      word: CHAT_FORK_NEEDS_UPDATE_WORD,
      detail: destinationOlderRefusal,
    };
  } else if (isCrossHost) {
    selectedHostSupport = chatForkTargetSupport(destinationVersion);
  }

  // A staged sandbox is a remote target before it joins the directory. Its
  // source publication needs the same check as an existing remote host.
  const hasRemoteHostOption =
    !assistantTask &&
    (isCrossHost || directoryHostIds.some((hostId) => hostId !== tabHostId));
  // Layer 1: does the SOURCE chat's publication let ANY remote host serve this
  // fork? Read through the TAB client, which addresses the owning host by
  // construction - the dialog lives inside the source chat's tile - so this is
  // one fresh RPC on a connection already held, never a replicated value.
  //
  // It is deliberately NOT part of `hostRefusals`: publication is a fact about
  // the chat, identical for every remote row and unchanged by picking a
  // different machine. Routing it through the per-row refusal seam would stamp
  // one chat problem onto four hosts and invite a retry that cannot help.
  const tabHostClient = useTabHostClient();
  const publication = useChatPublicationState({
    client: tabHostClient,
    hostId: tabHostId,
    epicId,
    chatId: activeWorkspaceTarget?.sourceChatId ?? null,
    boundaryMessageId: activeWorkspaceTarget?.assistantMessageId ?? null,
    // Asked on OPEN, not on selection.
    //
    // Publication is a fact about the SOURCE CHAT, so gating the read on
    // whether a cross-host target is currently highlighted would key it to a
    // different subject entirely. The cost of that mismatch is user-visible and
    // worse than latency: the user picks host B and only THEN do the rows go
    // inert with a notice, which reads as "my click broke it". The answer is
    // knowable the moment the dialog opens and should be true on first paint,
    // so nobody reaches for a host that could never have worked.
    //
    // With no remote host or staged sandbox, nothing needs this check: a
    // source-only fork still asks for no publication read.
    enabled: activeWorkspaceTarget !== null && hasRemoteHostOption,
  });
  // ONE verdict from BOTH gates, so the nine (version x publication) cells and
  // their precedence live in one place instead of at each render site.
  const targetVerdict: ChatForkTargetVerdict =
    destinationOlderRefusal === null
      ? chatForkTargetVerdict({
          isCrossHost,
          version: destinationVersion,
          publication,
          chatKind: sourceChatKind,
        })
      : {
          kind: "hostRefused",
          word: CHAT_FORK_NEEDS_UPDATE_WORD,
          detail: destinationOlderRefusal,
        };
  // Read from the CLASS resolver, not from the selection verdict: publication
  // is a fact about the source chat, so it must be true on first paint rather
  // than waiting for the user to highlight a remote host. Deriving it from the
  // selected target is what made picking a host look like the thing that broke
  // the picker - the read was moved to dialog open, but the presentation was
  // still keyed to the selection.
  const remoteClass = chatForkRemoteClassState(publication, sourceChatKind);
  const publicationNotice = remoteClassNotice(remoteClass);
  // The remote CLASS goes unselectable on the DURABLE answers - a chat that has
  // never been published, and one the host has called definitively over - since
  // no remote host can serve either, while the rows themselves stay silent. A
  // boundary that is merely still syncing is not one of them: it blocks submit
  // but keeps the rows live, because the wait is seconds long and the rows are
  // where the fork is configured meanwhile.
  const remoteRowsUnselectable = remoteClassIsUnreachable(remoteClass);

  // A REFUSAL parks this dialog's host reads, which is the one consumer shape
  // the manifest registry cannot heal on its own.
  //
  // The registry is written only by a completed handshake and never cleared, so
  // a stale verdict normally dies on the surface's next RPC. Here there is no
  // next RPC: the refusal disables create, the cross-host workspace is empty so
  // folder resolution is disabled, and the toolbar's provider read and model
  // catalogs answer from cache. A host upgraded in place under the same id
  // would keep its "needs update" row for the whole session while the update it
  // is asking for has already happened. This is exactly the deadlock
  // `negotiated-manifest-registry.ts` documents, and the probe is the mechanism
  // it names: one bounded read of a released-floor method, re-issued when the
  // host's own incarnation changes, purely so the transport records a fresh
  // manifest as a side effect. The response is deliberately unused.
  // Every candidate whose verdict is not already `supported` — NOT just the
  // selected one.
  //
  // A refused row is `aria-disabled` (`isHostOptionSelectable` requires an
  // `available` surface state), so picking it is not a way it becomes
  // `selectedHostId` — the one way in is a host-switch preselection
  // (`initialHostId`), which this probe set covers just the same. A probe
  // gated on the selected host's refusal would still be wrong for the picked
  // case: it could only ever re-ask about the source host, while the target
  // wearing the "needs update" word is precisely the one it never touches.
  // Updating that host in place would leave its verdict stale indefinitely,
  // because the reads that would re-handshake are the ones its own refusal
  // turned off — the deadlock `use-host-capability-probe.ts` documents, arrived
  // at from the other side.
  //
  // `unknown` is included as well as `refused`, and that is what keeps a
  // cached-`supported` host honest too: a target rolled back or reinstalled at
  // an older build under the same `hostId` changes the version the directory
  // reports, which is part of each probe's incarnation, so the re-handshake
  // happens on the incarnation change rather than waiting for `epic.createChat`
  // itself to discover the downgrade.
  //
  // The source host is exempt for the same reason it is exempt from
  // `hostRefusals`: a same-host fork needs no V12 at all.
  const capabilityProbeEntries = useMemo(
    () =>
      (directoryList.data ?? []).filter(
        (entry) =>
          !assistantTask &&
          entry.hostId !== tabHostId &&
          chatForkTargetSupport(createChatVersions.get(entry.hostId) ?? null)
            .kind !== "supported",
      ),
    [assistantTask, createChatVersions, directoryList.data, tabHostId],
  );

  // A fork dialog has no send-time reauth gate of its own (unlike the main
  // composer), so a source chat's profileId that was tombstoned since the
  // chat last ran must be caught before it reaches `createChat` - and a
  // cross-host fork widens that from "tombstoned" to "never existed on this
  // machine". `useComposerToolbarStore` validates every seed it receives
  // against the SELECTED host's live `providers.list` and corrects a dead
  // profile to ambient, and reads the harness/model catalog through the same
  // client, so the fork offers the target host's harnesses and models.
  const ultracodeCarried = useUltracodeCarrierSupported(
    selectedHostId,
    "epic.createChat",
  );
  const toolbarStore = useComposerToolbarStore(
    null,
    fallbackSeedSource(target?.settingsSeed ?? null, selectedHostClient),
    null,
    // `hostId` is the same target host as `hostClient` - the SELECTED host,
    // not the tab's. The per-host last-used buckets it keys describe the
    // machine the fork will run on, so a cross-host fork must read and write
    // the target's bucket, never the source tab's.
    {
      hostClient: selectedHostClient,
      hostId: selectedHostId,
      // A fork CREATES a chat; nothing has negotiated a `chat.subscribe` line
      // for it yet, so the harness-catalog line decides `auto` alone.
      chatLineCarriesAutoMode: null,
      ultracodeCarried,
      stagedSurfaceKey: forkSurfaceKey,
      sendsToRestingSandbox: false,
    },
  );
  // An existing cross-host destination asks a DIFFERENT question from same-host.
  //
  // The toolbar store retains the previous host's slug across a retarget while
  // the new target's harness/model queries load, so a bare slug-length check
  // leaves Fork enabled long enough to submit a model the selected host may not
  // provide. What cross-host needs is "the catalog for this `catalog.hostId`
  // has answered", and the store says so through either of its loaded-catalog
  // verdicts: the catalog covers the slug (`selectionCatalogConfirmed`), or it
  // does not and the picker presents its first row in the slug's place
  // (`selectionHealedForDisplay`). The second is submittable on purpose. The
  // substitute is what the picker shows and what `submit` sends (it reads the
  // derived selection), so Fork goes by the row on screen rather than by a
  // model the target never listed - gating on the latter held Fork shut with
  // nothing on screen to say why. What still blocks: a catalog that has not
  // answered, and one that answered EMPTY - there is no first row to present,
  // the slug resolves to "" (which the store also reports as a substitution),
  // and `chatRunSettingsSchema` refuses an empty model. Hence the slug check
  // on both arms.
  //
  // Same-host keeps the length check the composer's own Send uses, because there the slug came from
  // THIS host's memory and the memory write gate is itself
  // `selectionCatalogConfirmed` - a persisted slug was catalog-confirmed when it
  // was recorded. Requiring a loaded catalog here too would buy nothing and
  // cost real availability: both flags go false on an UNLOAD (the models query
  // detaches, `modelsLoaded: false`), so a transient detach would disable a
  // same-host fork with nothing on screen to explain it and no action that
  // reopens it. Cross-host has a producer for that state - pick another host -
  // and a host whose catalog cannot be read is one this fork should not target.
  const catalogConfirmed = useStore(
    toolbarStore,
    (s) => s.selectionCatalogConfirmed,
  );
  const catalogSubstituted = useStore(
    toolbarStore,
    (s) => s.selectionHealedForDisplay,
  );
  const modelSlugPresent = useStore(
    toolbarStore,
    (s) => s.selection.modelSlug.length > 0,
  );
  const forkHarnessId = useStore(toolbarStore, (s) => s.selection.harnessId);
  const forkProfileId = useStore(toolbarStore, (s) => s.selection.profileId);
  const accountValidationHostId = useStore(
    toolbarStore,
    (s) => s.accountValidationHostId,
  );
  const accountValidationPending = useStore(
    toolbarStore,
    (s) => s.accountValidationPending,
  );
  const forkAccountUnresolved =
    forkProfileId !== null &&
    (accountValidationHostId !== selectedHostId || accountValidationPending);
  const forkProfileRemoved = useProfilePinRemoved(
    selectedHostClient,
    forkHarnessId,
    forkProfileId,
    open,
  );
  const pickedHarnessId = useStore(
    toolbarStore,
    (s) => s.values.selection.harnessId,
  );
  const forkModelPickerRef = useRef<OpenForHarness | null>(null);
  const pickedModelSlug = useStore(
    toolbarStore,
    (s) => s.values.selection.modelSlug,
  );
  const chipModel = useStore(toolbarStore, chipModelName);
  const chooseAnotherHostLabel = useStageFallbackHostLine(selectedHostId);
  const stagedSignInCheck = useStagedSendSignInCheck({
    harnessId: pickedHarnessId,
    modelSlug: pickedModelSlug,
    modelName: chipModel,
    active: activeWorkspaceTarget !== null && forkStage !== null,
    chooseAnotherHostLabel,
    onChooseModel: () => forkModelPickerRef.current?.("traycer"),
    onChooseAnotherHost: () =>
      useStagedSandboxStore.getState().clear(forkSurfaceKey),
  });
  const stagedCheck =
    forkStage === null ? null : stagedSignInCheck.check(forkStage);
  const stagedCatalogueNotice =
    stagedCheck?.pending === true ? stagedCheck : null;
  // An agent still being installed on the selected host cannot start the fork.
  // A stage is another destination, checked above.
  const packGate = useProviderPackGateForClient(
    selectedHostClient,
    forkStage === null ? forkHarnessId : null,
    activeWorkspaceTarget !== null && forkStage === null,
  );
  // A stage's destination does not exist yet. Its driver validates the picked
  // model there, or reads that sandbox's default when no slug was picked.
  const modelResolved =
    forkStage !== null
      ? stagedCatalogueNotice === null
      : modelSlugPresent &&
        (!isCrossHost || catalogConfirmed || catalogSubstituted);
  const modelPickerKey =
    target === null
      ? "fork-dialog-closed"
      : forkDialogModelPickerKey(target, selectedHostId);
  const trimmedTitle = title.trim();
  const stagedIntentForKey = useWorktreeIntentStagingStore(
    (state) => state.intentByKey[worktreeStagingKeyString(stagingKey)] ?? null,
  );
  // The owner this dialog is RENDERING for the source chat - the host's
  // anti-squatting expectation when it holds no registry facts of its own,
  // which is exactly the cross-host case. Read through the app-wide client so
  // it shares the cloud-chat list's query key with the sidebar and tab group;
  // `null` when this client genuinely does not know, never a guess, because the
  // host TRUSTS a value it is given.
  const appWideClient = useHostClient();
  // A fork onto a team's host first attaches the task to that team, so the
  // team's host may serve it: the person's own act, sent on the person's own
  // (app-wide) host with their bearer. Not when the source already runs on a
  // host of that team - the task is that team's to serve already.
  const selectedHostTeamId = useHostOwnerTeamId(selectedHostId);
  const tabHostTeamId = useHostOwnerTeamId(tabHostId);
  const attachTeamId =
    selectedHostTeamId !== null && selectedHostTeamId !== tabHostTeamId
      ? selectedHostTeamId
      : null;
  // The attachment is the person's act, so it travels on a host no team owns:
  // the source tab's, else the app-wide one. A team's host would send it with
  // a member's credential, which the cloud refuses. With neither, there is no
  // host to send it from.
  const appWideHostTeamId = useHostOwnerTeamId(appWideClient.getActiveHostId());
  const personalAppWideClient =
    appWideHostTeamId === null ? appWideClient : null;
  const attachClient =
    tabHostTeamId === null ? tabHostClient : personalAppWideClient;
  const attachEnvironment = useEpicAttachEnvironment(attachClient, "fork");
  const takeOperation = useEnvironmentCloud();
  const sourceOwnerUserId = useCloneSourceOwnerUserId({
    client: appWideClient,
    epicId,
    chatId: activeWorkspaceTarget?.sourceChatId ?? null,
    // No tie-breaker from here, deliberately. The resolver wants the chat's
    // OWNING host, and `tabHostId` is not reliably that: a `PublishedChatTile`
    // renders through the host SERVING the copy, which is generally the
    // viewer's own machine rather than the owner's (`published-chat-tile.tsx`
    // keeps the two apart for exactly this reason). Handing it over would let
    // a colliding `chatId` resolve to the viewer's own unrelated row - a wrong
    // owner is worse than none, because the host TRUSTS the expectation it is
    // given. Unambiguous lookups are unaffected; an ambiguous one degrades to
    // settings-only, which is what it did before any tie-breaker existed.
    sourceOwnerHostId: null,
  });
  // Cross-host, the workspace section resets to the target's own folder catalog
  // with NO seed: the source chat's paths name directories on another machine,
  // and submitting them would hand host B a tree it does not have.
  //
  // An EMPTY snapshot, not `null`: `null` drops the picker onto the app-wide
  // global folder store (`useHomeWorkspaceSource`'s `usingSeededWorkspace`
  // conjunct), which is the source machine's folder list AND shared app state
  // this dialog has no business editing.
  //
  // The seed is READ BACK from the host-scoped snapshot store first, for EVERY
  // target including the source host. That store already retains exactly this
  // per (epic, host) — it is what `useHomeWorkspaceSource` mirrors its live
  // folder state into, and what the staging session clears on close — so what a
  // return to a host restores is that host's actual FOLDERS, not merely a
  // stable identity.
  //
  // Retention has to be uniform, and the seeding rule below is only the
  // FALLBACK for a host nothing has been staged against yet. A `useMemo`
  // cannot do this job and a shared constant cannot either: the picker
  // re-seeds on the seed's IDENTITY, so a memo (single-slot, recomputed on
  // every dependency change) hands a host a *new* empty object each time the
  // user comes back to it — B -> C -> B would reset B's live workspace and
  // overwrite its snapshot with the empty one, silently deleting folders B
  // already had — while one shared constant fails the opposite way, letting
  // B's folders ride into C.
  //
  // Splitting the rule so only cross-host targets retained would have made
  // A -> B -> A discard edits the user made on A while B kept its own, and
  // would have left the session invariant below ("switching back returns to
  // the picks you made there") true of most hosts rather than all of them.
  // Re-deriving the source host's seed on every return buys nothing to pay for
  // that: the source chat's workspace does not meaningfully change during the
  // seconds this dialog is open, so it fetches nothing fresher and only
  // discards the user's input.
  //
  // `EMPTY_CROSS_HOST_WORKSPACE` is safe to share across hosts precisely
  // because it is only ever the seed for a host with nothing retained, and
  // "nothing" is the same value on every machine.
  const retainedWorkspace = useSeededWorkspaceSnapshotStore(
    (state) =>
      state.snapshotByKey[worktreeStagingKeyString(stagingKey)] ?? null,
  );
  const startsWithoutFolders = isCrossHost || assistantTask;
  const workspaceSeed: LandingDraftWorkspaceSnapshot | null =
    retainedWorkspace ??
    (startsWithoutFolders
      ? EMPTY_CROSS_HOST_WORKSPACE
      : (target?.workspaceSeed.workspace ?? null));
  const seedIntent = startsWithoutFolders
    ? null
    : (target?.workspaceSeed.intent ?? null);
  // "Carry changes" is withdrawn cross-host rather than reinterpreted: the
  // uncommitted work it forks off lives on the source machine's disk.
  const seedIntentOverride = startsWithoutFolders
    ? null
    : (target?.seedIntentOverride ?? null);
  const canSubmit = canSubmitFork({
    target,
    trimmedTitle,
    sourceUntitled,
    modelResolved,
    hasStagedPreselection: stagedIntentForKey !== null,
    createPending: createChat.isPending || attachEnvironment.isPending,
    // An unlisted computer still gets a client, but one that names no host, so
    // the press would send nothing. A staged sandbox is not listed yet.
    hostClientResolved:
      selectedHostClient !== null &&
      (forkStage !== null || directoryHostIds.includes(selectedHostId)),
    forkProfileRemoved,
    forkAccountUnresolved,
    agentBlocked: packGate.blocked,
    // Not a host-build fact any more, and the name says so. This one boolean
    // now carries the SOURCE CHAT's publication too - a frozen publication and
    // a boundary the published head does not cover both hold Fork shut, the
    // second of them transiently and with a poll lane behind it that reopens
    // the button on its own.
    verdictAllowsSubmit: verdictAllowsSubmit(targetVerdict),
    // The A/B pre-selection gate waits for a staging round-trip that only
    // happens when there IS a seed to override. Cross-host and in the
    // assistant task there is none, so keeping the gate would leave Fork
    // permanently disabled.
    requiresStagedPreselection: seedIntentOverride !== null,
  });

  // A new fork target is a new question, so it must not inherit the previous
  // one's answer. `reset` is constructor-bound on the mutation observer and the
  // observer is held in state, so this is a stable reference and the effect
  // runs on a genuine target change rather than on every render.
  const resetCreateChat = createChat.reset;
  useEffect(() => {
    resetCreateChat();
  }, [activeWorkspaceTarget, resetCreateChat]);

  // One session per open dialog: it owns every per-host scratch slot the dialog
  // stages into, and hands them all back together.
  useEffect(() => {
    if (activeWorkspaceTarget === null) return;
    const session: ForkWorkspaceStagingSession = {
      owner: Symbol(activeWorkspaceTarget.assistantMessageId ?? "latest"),
      touched: new Map(),
    };
    stagingSessionRef.current = session;
    return () => {
      stagingSessionRef.current = null;
      releaseForkWorkspaceSession(session);
    };
  }, [activeWorkspaceTarget]);

  // Claim the selected host's slot as the dialog moves onto it. Retargeting
  // does NOT clear the slot being left: each host keeps its own staged folders
  // for as long as this dialog is open, which — together with the uniform
  // snapshot read above, on which this claim depends — is what makes switching
  // back return to the picks you made there, on every host and not merely on
  // the ones this dialog reached second.
  useEffect(() => {
    const session = stagingSessionRef.current;
    if (session === null) return;
    const stagingKeyId = worktreeStagingKeyString(stagingKey);
    session.touched.set(stagingKeyId, stagingKey);
    activeChatForkWorkspaceOwnerByKey.set(stagingKeyId, session.owner);
  }, [activeWorkspaceTarget, stagingKey]);

  const clearForkWorkspaces = useCallback((): void => {
    const session = stagingSessionRef.current;
    if (session === null) return;
    releaseForkWorkspaceSession(session);
  }, []);

  const close = useCallback(() => {
    if (createChat.isPending || attachEnvironment.isPending) return;
    clearForkWorkspaces();
    onOpenChange(false);
  }, [
    attachEnvironment.isPending,
    clearForkWorkspaces,
    createChat.isPending,
    onOpenChange,
  ]);

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (!nextOpen && (createChat.isPending || attachEnvironment.isPending))
        return;
      if (!nextOpen) {
        clearForkWorkspaces();
      }
      onOpenChange(nextOpen);
    },
    [
      attachEnvironment.isPending,
      clearForkWorkspaces,
      createChat.isPending,
      onOpenChange,
    ],
  );

  const stagedSubmitAttempt = useRef<symbol | null>(null);
  useEffect(
    () => () => {
      stagedSubmitAttempt.current = null;
    },
    [],
  );

  const submitStagedFork = useCallback(
    (staged: StagedSandbox, target: ChatForkDialogTarget): Promise<void> => {
      if (stagedSubmitAttempt.current !== null) return Promise.resolve();
      const attempt = Symbol();
      const lifetime = captureAccountWriteLifetime();
      stagedSubmitAttempt.current = attempt;
      const account = signedInUserId();
      // The sign-in taken at the press.
      const operation = takeOperation === null ? null : takeOperation();
      const settings = pickedRunSettings(toolbarStore.getState());
      const settingsKey = JSON.stringify(settings);

      // Check the selected model and credits before creating or waking the sandbox.
      return stagedSignInCheck
        .beforeSend(staged)
        .then((signedOut) => {
          if (
            stagedSubmitAttempt.current !== attempt ||
            readStagedSandbox(forkSurfaceKey) !== staged ||
            signedInUserId() !== account ||
            JSON.stringify(pickedRunSettings(toolbarStore.getState())) !==
              settingsKey
          )
            return;
          if (signedOut !== null) {
            setForkRefused(true);
            return;
          }
          const ownerUserId = useAuthStore.getState().profile?.userId ?? null;
          const hand = (): void => {
            const decision = transitionPendingSend(
              { kind: "fork", phase: "staged", blocker: "none" },
              "handoff",
              {
                ...UNKNOWN_PENDING_SEND_FACTS,
                current: true,
                owns: true,
                epicConfirmed: true,
                accountActive: pressedSignInCurrent(operation, ownerUserId),
                stageCurrent: readStagedSandbox(forkSurfaceKey) === staged,
              },
            );
            if (!decision.effects.includes("handoff")) return;
            const handed = handPendingSandboxSend({
              fromSurfaceKey: forkSurfaceKey,
              epicId,
              request: {
                kind: "fork",
                parentId: target.parentId,
                title: trimmedTitle,
                forkSource: chatForkSource(target, sourceOwnerUserId),
                tabId,
              },
              content: createEmptyNewConversationContent(),
              text: trimmedTitle,
              settings,
              epicConfirmed: true,
              now: Date.now(),
            });
            if (handed === null) return;
            applyWorktreeStagingWrite(lifetime, () => clearForkWorkspaces());
            onOpenChange(false);
          };
          const stagedTeamId = stagedTeamToAttach(
            staged.target.configuration,
            tabHostTeamId,
          );
          if (stagedTeamId === null) {
            hand();
            return;
          }
          if (attachClient === null) {
            toastAttachEnvironmentNeedsOwnHost();
            return;
          }
          attachEnvironment.mutate(
            { epicId, teamId: stagedTeamId, operation },
            {
              onSuccess: hand,
              onError: (error) => {
                if (isAttachEnvironmentUnsupported(error)) hand();
              },
            },
          );
        })
        .finally(() => {
          stagedSubmitAttempt.current = null;
        });
    },
    [
      attachClient,
      attachEnvironment,
      clearForkWorkspaces,
      epicId,
      forkSurfaceKey,
      onOpenChange,
      sourceOwnerUserId,
      stagedSignInCheck,
      tabHostTeamId,
      tabId,
      takeOperation,
      toolbarStore,
      trimmedTitle,
    ],
  );

  const submit = useCallback(() => {
    const lifetime = captureAccountWriteLifetime();
    if (!canSubmit || target === null) return;
    // The sign-in taken at the press.
    const operation = takeOperation === null ? null : takeOperation();
    // A staged sandbox: the fork is handed to the task, which creates the
    // sandbox, waits for the agent there and forks onto it, through a reload.
    const staged = readStagedSandbox(forkSurfaceKey);
    if (staged !== null && staged.phase !== "handoff") {
      void submitStagedFork(staged, target);
      return;
    }
    // Read back from the CLIENT, not from the picker's state: the request's
    // `hostId` and the machine it travels to have to be the same fact, which is
    // the invariant `useEpicCreateChatForHostClient`'s preflight enforces.
    const hostId = selectedHostClient?.getActiveHostId() ?? null;
    if (hostId === null) return;
    const chatId = uuidv4();
    const launchWorkspace = readSeededLaunchWorkspace({
      stagingKey,
      seedIntent,
      // The same snapshot the picker was given, so a cross-host submit that
      // never touched the folder rows resolves to the empty workspace rather
      // than falling through to this machine's global folder list.
      fallbackWorkspace: workspaceSeed,
      // The launch host, so the global fallback below this one reads the
      // TARGET machine's folder bucket. Folder paths are host-local; the
      // source tab's bucket would seed paths that need not exist there.
      hostId,
    });
    const workspaceMode = deriveWorkspaceMode(
      launchWorkspace.folderCount,
      launchWorkspace.worktreeIntent,
    );
    const worktreeIntent = launchWorkspace.worktreeIntent;
    // Same-host only. The per-epic memory is keyed by workspace PATH and holds
    // no host of its own, so remembering a cross-host pick would offer another
    // machine's branch/worktree choice to any later surface on this one that
    // happens to have a folder at the same absolute path - two checkouts under
    // the same `/home/user/project` is not an exotic case. The memory is a
    // convenience; carrying one machine's answer onto another is not a trade
    // worth making for it.
    if (worktreeIntent !== null && !isCrossHost) {
      useWorktreeIntentMemoryStore
        .getState()
        .setEpicIntent(epicId, hostId, worktreeIntent, Date.now());
    }
    const toolbar = toolbarStore.getState();
    const settings = buildChatRunSettings({
      selection: toolbar.selection,
      permission: toolbar.permission,
      reasoning: toolbar.reasoning,
      serviceTier: toolbar.serviceTier,
      ultracode: toolbar.ultracode,
    });
    const submittedBy = useAuthStore.getState().profile?.userId ?? null;
    const releaseTaskPin = capturedTaskPin(epicId);
    const createForkChat = (): void => {
      // A fork of the viewer's bot, or of a thread of it, on the bot's own
      // host is a thread of that bot. Such a fork attaches no team: that host
      // is the source's.
      const side = forkDestinationOf(epicId, target.sourceChatId, hostId);
      if (side.kind === "refused") {
        toast.error(side.message);
        return;
      }
      const thread = side.kind === "thread" ? side.botChatId : null;
      const decision = transitionPendingSend(
        { kind: "fork", phase: "staged", blocker: "none" },
        "handoff",
        {
          ...UNKNOWN_PENDING_SEND_FACTS,
          current: true,
          owns: true,
          epicConfirmed: true,
          accountActive: pressedSignInCurrent(operation, submittedBy),
          stageCurrent: readStagedSandbox(forkSurfaceKey) === staged,
        },
      );
      if (!decision.effects.includes("handoff")) return;
      createChat.mutate(
        {
          epicId,
          // The host the user picked in THIS dialog, which is the machine the
          // fork is created on and the one the forked chat is bound to for life.
          hostId,
          parentId: thread ?? target.parentId,
          title: trimmedTitle,
          chatId,
          settings,
          workspaceMode,
          worktreeIntent,
          initialMessage: null,
          forkSource: chatForkSource(target, sourceOwnerUserId),
          inlineHistoryRefusal: true,
          ...(thread === null
            ? {}
            : {
                thread: {
                  botChatId: thread,
                  anchorMessageId: null,
                  anchorAt: null,
                },
              }),
        },
        {
          onSuccess: (result) => {
            if (!pressedSignInCurrent(operation, submittedBy)) return;
            Analytics.getInstance().track(AnalyticsEvent.ChatForked, {
              source: "direct_ui",
              include_history: true,
            });
            if (target.carriesComposerDraft)
              // The dialog belongs to the source chat's tile, so the fork is
              // made in the source chat's task.
              carryComposerDraft(
                { epicId, chatId: target.sourceChatId },
                { epicId, chatId: result.chatId },
              );
            applyWorktreeStagingWrite(lifetime, () => clearForkWorkspaces());
            // The task's next bot starts where this one went.
            if (thread === null && result.refusal === undefined)
              releaseTaskPin();
            if (thread !== null) {
              openForkedThread({
                taskId: epicId,
                chatId: result.chatId,
                hostId,
                ownerUserId: submittedBy,
                name: trimmedTitle,
              });
              onOpenChange(false);
              return;
            }
            const cancel = openCreatedChatWhenProjectedWithNavigation({
              intent: {
                epicId,
                tabId,
                chatId: result.chatId,
                // The host the fork was actually created on. Binding the new tab
                // to the ACTIVE host instead would leave it addressing a machine
                // that has never heard of this chat, and waiting out the whole
                // cross-host replication before anything appeared.
                hostId,
                placement: null,
                source: "direct_ui",
                provenance: "user",
              },
              navigateNestedFocus,
              mobileTarget: null,
            });
            const openCancels = openCancelsRef.current;
            if (openCancels === null) {
              cancel();
            } else {
              openCancels.add(cancel);
            }
            onOpenChange(false);
          },
        },
      );
    };
    if (attachTeamId === null) {
      createForkChat();
      return;
    }
    if (attachClient === null) {
      toastAttachEnvironmentNeedsOwnHost();
      return;
    }
    attachEnvironment.mutate(
      { epicId, teamId: attachTeamId, operation },
      {
        onSuccess: createForkChat,
        // A host that predates the attachment creates as it always has.
        onError: (error) => {
          if (isAttachEnvironmentUnsupported(error)) createForkChat();
        },
      },
    );
  }, [
    attachClient,
    attachEnvironment,
    attachTeamId,
    canSubmit,
    clearForkWorkspaces,
    createChat,
    epicId,
    forkSurfaceKey,
    navigateNestedFocus,
    submitStagedFork,
    takeOperation,
    onOpenChange,
    seedIntent,
    selectedHostClient,
    sourceOwnerUserId,
    stagingKey,
    tabId,
    target,
    toolbarStore,
    trimmedTitle,
    workspaceSeed,
    isCrossHost,
  ]);
  usePrimaryActionShortcut(activityEnabled, submit);

  const workspaceHostScope = useMemo<HostWorkspaceControlsHostScope>(
    () => ({
      kind: "selected",
      hostId: selectedHostId,
      hostClient: selectedHostClient,
      onSelect: selectHostId,
      refusalByHostId: hostRefusals,
      canPickAtDispatch: (hostId) => {
        if (hostNeedsUpdateToStart(hostId)) return false;
        if (hostId === tabHostId) return true;
        if (
          chatForkTargetSupport(
            readNegotiatedMethodVersion(hostId, "epic.createChat"),
          ).kind === "refused"
        )
          return false;
        if (
          activeWorkspaceTarget === null ||
          tabHostClient === null ||
          !hasRemoteHostOption
        )
          return true;
        const latest = readChatPublicationState(queryClient, tabHostId, {
          epicId,
          chatId: activeWorkspaceTarget.sourceChatId,
          boundaryMessageId: activeWorkspaceTarget.assistantMessageId,
        });
        return !remoteClassIsUnreachable(
          chatForkRemoteClassState(latest, sourceChatKind),
        );
      },
      // The remote CLASS, not a per-row word: an unpublished or definitively
      // unavailable source chat is one fact about the chat, so the rows stay
      // silent and the dialog says it once below. `sourceHostId` is what tells
      // the picker which row is exempt — a same-host fork needs no publication
      // at all.
      unselectableExceptHostId: remoteRowsUnselectable ? tabHostId : null,
      onlyHostIds: target?.onlyHostIds ?? null,
    }),
    [
      activeWorkspaceTarget,
      epicId,
      hasRemoteHostOption,
      hostRefusals,
      queryClient,
      sourceChatKind,
      tabHostClient,
      remoteRowsUnselectable,
      selectHostId,
      selectedHostClient,
      selectedHostId,
      tabHostId,
      target,
    ],
  );

  // The retry prompt belongs to the REQUEST that was refused, not to the dialog.
  //
  // After the first open, `ChatForkDialogBody` stays mounted until the tile
  // closes. The mutation key is constant, so `error` and `variables` outlive every
  // transition that is now variable: retargeting to another host, and
  // reopening the dialog on a different assistant message. Scoping by host
  // alone fixed the first and left the second — turn M1's refusal rendering as
  // "M2 is still syncing" before M2 had been attempted at all. So the notice
  // asks the whole question: does the retained failure describe a request for
  // exactly the (host, source chat, boundary) currently on screen?
  //
  // The mutation is also reset when the dialog moves to a new target below, so
  // a fresh session never opens holding a previous one's evidence.
  const failedForkSource = createChat.variables?.forkSource ?? null;
  const matchesCurrentForkAttempt =
    createChat.variables?.hostId === selectedHostId &&
    failedForkSource?.sourceChatId === target?.sourceChatId &&
    (failedForkSource?.boundary === "latest"
      ? target?.assistantMessageId === null
      : failedForkSource?.assistantMessageId === target?.assistantMessageId);
  const boundaryNotPublished =
    createChat.error?.code === "E_FORK_BOUNDARY_NOT_PUBLISHED" &&
    createChat.variables?.hostId === selectedHostId &&
    failedForkSource?.boundary === "assistantMessage" &&
    failedForkSource.sourceChatId === target?.sourceChatId &&
    failedForkSource.assistantMessageId === target.assistantMessageId;
  const historyRefusal = forkHistoryRefusal(
    matchesCurrentForkAttempt,
    createChat.error?.code,
  );

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        layout="banded"
        // Capped and split into header / scroller / footer, the shape every
        // dialog with a form taller than a phone uses. The cap is what keeps
        // Fork reachable once a soft keyboard is up: both mobile shells shrink
        // the layout viewport for the keyboard (the app resizes the web view
        // natively, Android Chrome honours `interactive-widget=resizes-content`),
        // so `dvh` already resolves against what is left uncovered.
        className="grid max-h-[min(86dvh,calc(100dvh-2rem))] w-[min(94vw,32rem)] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden sm:max-w-[min(94vw,34rem)]"
        ref={contentRef}
        onOpenAutoFocus={(event) => {
          // Focus moves to the dialog itself rather than being merely
          // declined: Radix leaves focus wherever it was when this is
          // prevented, which is the trigger - outside the focus scope, and
          // often already unmounting with the menu it lived in. The content
          // element carries `tabIndex={-1}` for exactly this, and taking it
          // announces the dialog to a screen reader without asking for a
          // keyboard. Fails safe: with no element to move to, Radix's own
          // default runs instead of being cancelled with nowhere to go.
          if (!coarsePointer) return;
          if (contentRef.current === null) return;
          event.preventDefault();
          contentRef.current.focus();
        }}
        // Same portal rule as the worktree pickers: the host switcher's list
        // mounts outside this dialog, so a click in it reads as an interaction
        // from outside. Dismissing on that would throw away the form someone is
        // in the middle of filling, for the crime of choosing a host in it.
        onInteractOutside={(event) => {
          if (isHostSwitcherListInteraction(event.target)) {
            event.preventDefault();
          }
        }}
      >
        {/*
          Mounted INSIDE `DialogContent` so the probes live exactly as long as
          the dialog is on screen. `selectedHostId` and this body both survive a
          close, so hanging the reads off either would leave one mounted per chat
          tile for a dialog nobody is looking at.
        */}
        {capabilityProbeEntries.map((entry) => (
          <ChatForkHostCapabilityProbe key={entry.hostId} entry={entry} />
        ))}
        <DialogHeader>
          <DialogTitle>Fork {chatNoun(sourceChatKind)}</DialogTitle>
          <ChatForkOpenDescription
            latest={target !== null && target.assistantMessageId === null}
            crossHost={isCrossHost}
            choosesPlace={!assistantTask}
            chatKind={sourceChatKind}
          />
        </DialogHeader>
        <div
          className="flex min-h-0 min-w-0 flex-col gap-2 overflow-y-auto px-4 pb-2"
          data-testid="chat-fork-dialog-scroller"
        >
          <label htmlFor={titleInputId} className="flex min-w-0 flex-col gap-2">
            <span className="px-0 py-0 font-sans text-overline font-medium uppercase text-muted-foreground/70">
              Title
            </span>
            <Input
              id={titleInputId}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") submit();
              }}
              disabled={createChat.isPending || attachEnvironment.isPending}
              aria-label={`Fork ${chatNoun(sourceChatKind)} title`}
              placeholder={sourceUntitled ? displayTitle("", "bot") : ""}
            />
          </label>
          <section className="flex min-w-0 flex-col gap-2">
            <div className="px-0 py-0 font-sans text-overline font-medium uppercase text-muted-foreground/70">
              Harness
            </div>
            <div className="flex min-w-0 items-center gap-2">
              <ComposerStagedSurfaceKeyProvider surfaceKey={forkSurfaceKey}>
                <ChatForkModelPicker
                  openForHarnessRef={forkModelPickerRef}
                  key={modelPickerKey}
                  store={toolbarStore}
                  disabled={createChat.isPending || attachEnvironment.isPending}
                  selectedHostId={selectedHostId}
                />
              </ComposerStagedSurfaceKeyProvider>
            </div>
          </section>
          {assistantTask ? null : (
            <>
              <p className="min-w-0 break-words text-ui-xs text-muted-foreground">
                {CHAT_FORK_SECOND_CHAT_NOTICE}
              </p>
              <ActiveHostWorkspaceControls
                sandboxStaging={sandboxStaging}
                folderless={false}
                // Locked while the create is in flight, like every other control
                // in this dialog. The host picker is LIVE here
                // (`kind: "selected"`), so an unlocked retarget would move
                // `selectedHostId` out from under a request already dispatched
                // to the previous client - and the refusal notice below, which
                // asks whether the retained failure describes the target
                // currently on screen, would then answer "no" and render nothing
                // at all. The user would see the fork fail silently.
                disabled={createChat.isPending || attachEnvironment.isPending}
                stagingKey={stagingKey}
                layout="stacked"
                workspaceSeed={workspaceSeed}
                seedIntent={seedIntent}
                seedIntentOverride={seedIntentOverride}
                hostScope={workspaceHostScope}
              />
            </>
          )}
          <ComposerHostNotice
            notice={stagedCatalogueNotice ?? (forkRefused ? stagedCheck : null)}
            onDismiss={() => setForkRefused(false)}
          />
          <ChatForkTargetNotices
            isCrossHost={isCrossHost}
            emptySandbox={forkStage !== null && forkStage.target.kind === "new"}
            carriesChanges={
              target !== null && target.seedIntentOverride !== null
            }
            support={selectedHostSupport}
            agentHint={packGate.hint}
            boundaryNotPublished={boundaryNotPublished}
            historyRefusal={historyRefusal}
            chatKind={sourceChatKind}
            publicationNotice={publicationNotice}
          />
        </div>
        {/* `mx-0 mb-0`: the footer's own negative margins bleed it into a
            `p-4` content, and this one is `p-0`. */}
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={createChat.isPending || attachEnvironment.isPending}
            onClick={close}
          >
            Cancel
          </Button>
          <Button
            type="button"
            aria-label="Fork"
            aria-keyshortcuts="Meta+Enter Control+Enter"
            disabled={!canSubmit}
            onClick={submit}
          >
            {createChat.isPending ? (
              <AgentSpinningDots
                className={undefined}
                testId={undefined}
                variant={undefined}
              />
            ) : null}
            Fork
            <PrimaryActionShortcutHint />
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The latest-point sentence is the dialog description when it applies. A fork
 * from one turn has no snapshot sentence, and keeps the accessible description
 * that names the form.
 */
function ChatForkOpenDescription(props: {
  readonly latest: boolean;
  readonly crossHost: boolean;
  /** Whether the dialog offers the host and the folder. */
  readonly choosesPlace: boolean;
  readonly chatKind: ChatTitleKind;
}) {
  if (!props.latest) {
    return (
      <DialogDescription className="sr-only">
        {props.choosesPlace
          ? "Choose the title, harness, host and folder for the fork."
          : "Choose the title and harness for the fork."}
      </DialogDescription>
    );
  }
  return (
    <DialogDescription className="min-w-0 break-words">
      {chatForkLatestDescription({
        crossHost: props.crossHost,
        chatKind: props.chatKind,
      })}
    </DialogDescription>
  );
}

function forkHistoryRefusal(
  matchesCurrentAttempt: boolean,
  code: string | undefined,
): "pending" | "unavailable" | null {
  if (!matchesCurrentAttempt) return null;
  if (code === "E_CHAT_HISTORY_PENDING") return "pending";
  if (code === "E_CHAT_HISTORY_UNAVAILABLE") return "unavailable";
  return null;
}

/**
 * Publication, target refusals, an agent not ready on the target, and the
 * cross-host explanations live below the chooser. They are visible at rest. A
 * cross-host fork can show several at once, and each fact is stated once.
 */
function ChatForkTargetNotices(props: {
  readonly isCrossHost: boolean;
  readonly emptySandbox: boolean;
  readonly carriesChanges: boolean;
  /**
   * The Layer-1 sentence about the SOURCE CHAT, rendered once for the whole
   * dialog rather than per host row — see `chatForkTargetVerdict`.
   */
  readonly publicationNotice: string | null;
  readonly support: ChatForkTargetSupport;
  /** Why the picked agent cannot run on the selected host yet. */
  readonly agentHint: string | null;
  readonly boundaryNotPublished: boolean;
  readonly historyRefusal: "pending" | "unavailable" | null;
  readonly chatKind: ChatTitleKind;
}) {
  const { support } = props;
  const explanations = chatForkCrossHostExplanations({
    isCrossHost: props.isCrossHost,
    emptySandbox: props.emptySandbox,
    carriesChanges: props.carriesChanges,
  });
  if (
    !props.isCrossHost &&
    !props.boundaryNotPublished &&
    props.historyRefusal === null &&
    props.publicationNotice === null &&
    props.agentHint === null &&
    support.kind !== "refused"
  ) {
    return null;
  }
  return (
    <div
      className="flex min-w-0 flex-col gap-1"
      data-testid="chat-fork-target-notices"
    >
      {props.publicationNotice === null ? null : (
        <p
          className="min-w-0 break-words text-ui-xs text-foreground/80"
          data-testid="chat-fork-publication-notice"
        >
          {props.publicationNotice}
        </p>
      )}
      {props.boundaryNotPublished ? (
        <p
          className="min-w-0 break-words text-ui-xs text-foreground/80"
          data-testid="chat-fork-boundary-not-published"
        >
          Still syncing this turn to the cloud — retry shortly.
        </p>
      ) : null}
      {props.historyRefusal === "pending" ? (
        <p
          className="min-w-0 break-words text-ui-xs text-foreground/80"
          data-testid="chat-fork-history-pending"
        >
          {
            "This conversation's earlier history is still loading — try again in a moment."
          }
        </p>
      ) : null}
      {props.historyRefusal === "unavailable" ? (
        <p
          className="min-w-0 break-words text-ui-xs text-foreground/80"
          data-testid="chat-fork-history-unavailable"
        >
          {
            "This conversation's earlier history couldn't be verified, so it can't be forked or cloned. "
          }
          <ReportIssueAction
            context={chatHistoryUnavailableReportContext(props.chatKind)}
            presentation="link"
            className={undefined}
          />
        </p>
      ) : null}
      {support.kind === "refused" ? (
        <p
          className="min-w-0 break-words text-ui-xs text-foreground/80"
          data-testid="chat-fork-target-refused"
        >
          {support.detail}
        </p>
      ) : null}
      {props.agentHint === null ? null : (
        <p
          className="min-w-0 break-words text-ui-xs text-foreground/80"
          data-testid="chat-fork-agent-not-ready"
        >
          {props.agentHint}
        </p>
      )}
      {explanations.map((line) => (
        <p
          key={line.id}
          className="min-w-0 break-words text-ui-xs text-muted-foreground"
          data-testid={line.id}
        >
          {line.text}
        </p>
      ))}
    </div>
  );
}

function releaseForkWorkspaceSession(
  session: ForkWorkspaceStagingSession,
): void {
  for (const [stagingKeyId, stagingKey] of session.touched) {
    // A slot a LATER dialog has claimed is that dialog's to clear. Without this
    // check a background tile closing its fork dialog would wipe the folders
    // someone is choosing in the foreground one.
    if (activeChatForkWorkspaceOwnerByKey.get(stagingKeyId) !== session.owner) {
      continue;
    }
    activeChatForkWorkspaceOwnerByKey.delete(stagingKeyId);
    clearChatForkWorkspace(stagingKey);
  }
  session.touched.clear();
}

function displayChatTitle(title: string): string {
  const trimmed = title.trim();
  return trimmed.length === 0 ? "Untitled agent" : trimmed;
}

// Whether the Fork dialog can submit. Extracted from the component to keep its
// cyclomatic complexity down. An A/B fork's workspace pre-selection is staged
// asynchronously by the picker (it needs the folder summaries round-trip);
// submitting before it lands would fall back to the source binding verbatim —
// silently adopting the origin worktree instead of creating a new one (wrong
// working copy, no setup script). So an override fork waits for the staged
// pre-selection; verbatim (plain / cross-question) forks need no gate, and
// neither does a cross-host fork, which has no seed to override in the first
// place (see `requiresStagedPreselection`).
/**
 * One mounted capability probe for one host the dialog cannot select.
 *
 * A component rather than a loop because `useHostClientForHostId` and
 * `useHostCapabilityProbe` are hooks: mounting one of these per candidate is the
 * only way to hold N clients at once, and it makes the candidate set itself the
 * gate — a host that becomes `supported` stops being rendered, which unmounts
 * its read. `useHostQueries` is not an alternative here; it batches N requests
 * to ONE client, and this needs one request to each of N clients.
 *
 * Renders nothing. The handshake the read provokes is the entire point, exactly
 * as `use-host-capability-probe.ts` describes — the response is unused.
 */
function ChatForkHostCapabilityProbe(props: {
  readonly entry: HostDirectoryEntry;
}): null {
  const client = useHostClientForHostId(props.entry.hostId);
  useHostCapabilityProbe({
    client,
    // Unconditional: this component is only rendered for a host whose verdict is
    // not `supported`, so being mounted IS the staleness condition.
    stale: true,
    incarnation: [
      props.entry.hostId,
      props.entry.version,
      props.entry.transportDialability,
    ],
  });
  return null;
}

function canSubmitFork(input: {
  readonly target: ChatForkDialogTarget | null;
  readonly trimmedTitle: string;
  /** The source chat's stored title is empty - the one case an empty title
   *  field may submit: it stores "" and the fork is AI-titled on its first
   *  send, instead of freezing the "Untitled agent" render fallback. */
  readonly sourceUntitled: boolean;
  readonly modelResolved: boolean;
  readonly hasStagedPreselection: boolean;
  readonly createPending: boolean;
  /** The selected host resolved to a client this app can actually dial. */
  readonly hostClientResolved: boolean;
  readonly forkProfileRemoved: boolean;
  readonly forkAccountUnresolved: boolean;
  /** The picked agent is not installed on the selected host yet. */
  readonly agentBlocked: boolean;
  /**
   * The combined Layer-1 verdict allows a submit - see `chat-fork-target`. It
   * spans BOTH subjects the dialog gates on: the selected host's build, and the
   * source chat's publication (never backed up, frozen, or not yet covering the
   * chosen boundary).
   */
  readonly verdictAllowsSubmit: boolean;
  readonly requiresStagedPreselection: boolean;
}): boolean {
  if (input.target === null) return false;
  if (input.trimmedTitle.length === 0 && !input.sourceUntitled) return false;
  if (!input.modelResolved) return false;
  if (input.createPending) return false;
  if (!input.hostClientResolved) return false;
  if (input.forkProfileRemoved || input.forkAccountUnresolved) return false;
  if (input.agentBlocked) return false;
  if (!input.verdictAllowsSubmit) return false;
  if (input.requiresStagedPreselection && !input.hasStagedPreselection) {
    return false;
  }
  return true;
}

/** The fork dialog's staging surface: one per tab, as the dialog is. */
function chatForkSurfaceKey(epicId: string, tabId: string): string {
  return `chat-fork:${epicId}:${tabId}`;
}

// Includes the selected host: the picker's harness/model choices are resolved
// against THAT host's catalog, so retargeting has to remount it rather than
// leave the previous machine's selection standing in a picker that can no
// longer justify it.
function forkDialogModelPickerKey(
  target: ChatForkDialogTarget,
  selectedHostId: string,
): string {
  const seed = target.settingsSeed;
  // JSON, not a joined string: every part here is free-form (host ids, model
  // slugs, profile ids), so any single-character separator is one some value
  // could contain — and two different seeds collapsing onto one key would
  // leave the picker mounted on a selection it can no longer justify.
  return JSON.stringify([
    target.sourceChatId,
    target.assistantMessageId,
    selectedHostId,
    seed.harnessId,
    seed.model,
    seed.permissionMode,
    seed.reasoningEffort ?? "",
    seed.serviceTier ?? "",
    seed.agentMode,
    seed.profileId ?? "",
  ]);
}

/**
 * The team a staged sandbox's task is attached to before the fork is handed
 * over: a team's sandbox serves the task once it is attached to the team, as
 * a fork onto any of that team's hosts does. `null` when the configuration
 * is personal, or the team is the tab host's own.
 */
function stagedTeamToAttach(
  configuration: StageConfiguration,
  tabHostTeamId: string | null,
): string | null {
  return configuration.kind === "team" && configuration.teamId !== tabHostTeamId
    ? configuration.teamId
    : null;
}

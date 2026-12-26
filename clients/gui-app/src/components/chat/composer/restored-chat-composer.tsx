import { ComposerCompositionContext } from "./composer-composition";
import {
  use,
  useLayoutEffect,
  useMemo,
  useState,
  type ContextType,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { shallow } from "zustand/shallow";
import { useStore } from "zustand";
import type { ChatReadOnlyReason } from "@/components/epic-canvas/renderers/chat-read-only-reason-context";
import type { ChatAccessVerdict } from "@traycer/protocol/host/agent/gui/chat-subscribe-access-publication";
import {
  effectiveChatAccessVerdict,
  type ChatSessionState,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import {
  ChatAttachmentScopeContext,
  type ChatAttachmentScopeValue,
} from "@/components/chat/chat-attachment-scope-context";
import { NO_PROVIDER_FALLBACK } from "@/components/chat/fallback/fallback-state";
import { QueuedMessageStagesContext } from "@/components/chat/queued-message-stages";
import {
  ChatOpencodeLineContext,
  ChatOpencodeLineHeldContext,
} from "@/hooks/harnesses/chat-opencode-line-context";
import {
  TombstonedProfileContext,
  type TombstonedProfileResolver,
} from "@/components/chat/use-tombstoned-profile-label";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { RecordRestsContext } from "@/components/epic-canvas/surface-host/record-rests-context";
import {
  TabHostContext,
  useTabHostId,
} from "@/components/epic-canvas/hooks/use-tab-host-id";
import {
  PaneActivationFocusIntentContext,
  type PaneActivationFocusIntent,
} from "@/components/epic-canvas/pane-activation";
import {
  HeldPaneFocusContext,
  PaneFocusProbeContext,
  PanePortalContainerContext,
  PaneSurfaceActivityContext,
  usePaneVisible,
  useProvidedHeldPaneFocus,
  type PaneSurfaceActivity,
} from "@/components/epic-tabs/pane-visibility-context";
import {
  SurfacePresenceContext,
  useProvidedSurfacePresence,
} from "@/components/epic-tabs/surface-presence";
import { ComposerFocusLayoutContext } from "@/components/home/composer/composer-focus-layout-context";
import {
  ComposerTopJoinContext,
  type ComposerTopJoin,
} from "@/components/home/composer/composer-top-join-context";
import { ComposerFocusSurfaceContext } from "@/components/home/composer/composer-focus-surface-context";
import { SurfaceActivityContext } from "@/components/home/composer/surface-activity-context-internal";
import { preferFirstRestoredDraftInput } from "@/hooks/drafts/cloud-draft-head-reads";
import { ChatTitleKindContext } from "@/lib/bots-in-tasks/chat-title-kind-context";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import type {
  BoundRestoredChatDraft,
  RestoredChatDraft,
} from "@/lib/composer/restored-chat-draft";
import type { StartupChatTile } from "@/lib/composer/startup-keys";
import { WORKSPACE_COMPOSER_READY } from "@/lib/composer/workspace-composer-availability";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { cn } from "@/lib/utils";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { ChatComposer, type ChatComposerProps } from "./chat-composer";
import { ChatComposerBannerPortalContext } from "./chat-composer-banner-portal-context";
import {
  ComposerDropScopeContext,
  type ComposerDropScopeBinding,
} from "./composer-drop-scope";
import { TextOnlyBoxGate } from "./text-only-box";
import { ComposerStartupTileContext } from "./composer-startup-text-context";
import {
  RestoredComposerContext,
  type RestoredComposerOwner,
} from "./restored-chat-composer-context";

interface ComposerSlotContexts {
  readonly attachments: ChatAttachmentScopeValue | null;
  readonly composition: ContextType<typeof ComposerCompositionContext>;
  readonly bannerHost: HTMLDivElement | null;
  readonly drop: ComposerDropScopeBinding | null;
  readonly epicSession: OpenEpicStoreHandle | null;
  readonly focusLayout: boolean;
  readonly topJoin: ComposerTopJoin;
  readonly focusSurface: string | null;
  readonly focusIntent: PaneActivationFocusIntent;
  readonly focusProbe: () => boolean;
  readonly queuedMessageStages: ContextType<typeof QueuedMessageStagesContext>;
  readonly opencodeLine: ContextType<typeof ChatOpencodeLineContext>;
  readonly opencodeLineHeld: ContextType<typeof ChatOpencodeLineHeldContext>;
  readonly paneActivity: PaneSurfaceActivity;
  readonly panePortal: HTMLElement | null;
  readonly tabSelected: boolean;
  readonly surfaceActive: boolean;
  readonly titleKind: ChatTitleKind;
  readonly tombstonedProfile: TombstonedProfileResolver;
}

function useComposerSlotContexts(): ComposerSlotContexts {
  return {
    attachments: use(ChatAttachmentScopeContext),
    composition: use(ComposerCompositionContext),
    bannerHost: use(ChatComposerBannerPortalContext),
    drop: use(ComposerDropScopeContext),
    epicSession: use(EpicSessionContext),
    focusLayout: use(ComposerFocusLayoutContext),
    topJoin: use(ComposerTopJoinContext),
    focusSurface: use(ComposerFocusSurfaceContext),
    focusIntent: use(PaneActivationFocusIntentContext),
    focusProbe: use(PaneFocusProbeContext),
    queuedMessageStages: use(QueuedMessageStagesContext),
    opencodeLine: use(ChatOpencodeLineContext),
    opencodeLineHeld: use(ChatOpencodeLineHeldContext),
    paneActivity: use(PaneSurfaceActivityContext),
    panePortal: use(PanePortalContainerContext),
    tabSelected: use(TabBodySelectedContext),
    surfaceActive: use(SurfaceActivityContext),
    titleKind: use(ChatTitleKindContext),
    tombstonedProfile: use(TombstonedProfileContext),
  };
}

export interface LiveRestoredComposerSlot {
  readonly id: symbol;
  readonly input: ChatComposerProps;
  readonly contexts: ComposerSlotContexts;
}

const noActiveTurn = () => null;
const draftBlobNotConfirmed = () => false;
const supplyNoFiles = () => null;
const noLowerRowsAnswer = () => undefined;

function pendingComposerInput(
  binding: BoundRestoredChatDraft,
): ChatComposerProps {
  return {
    taskId: binding.tile.chatId,
    currentEpicId: binding.tile.epicId,
    viewTabId: binding.tile.viewTabId,
    isActive: true,
    sendDisabled: true,
    sendDisabledHint: null,
    sendDisabledNotice: "toast",
    restoredDraft: binding,
    mentionRoots: null,
    runWorkingDirectory: null,
    fallbackToGlobalMentionRoots: true,
    settingsSeed: null,
    fallbackSettingsSeed: null,
    providerFallback: NO_PROVIDER_FALLBACK,
    onSubmitMessage: null,
    onSideChat: null,
    onSettingsChange: null,
    activeTurnStatus: null,
    steerCapable: false,
    steerProtocolSupported: false,
    autoPermissionModeProtocolSupported: null,
    ultracodeProtocolSupported: false,
    getDraftBlobBridgeSupported: draftBlobNotConfirmed,
    supplyFiles: supplyNoFiles,
    getActiveTurnForSteer: noActiveTurn,
    editingQueueItemId: null,
    onCancelQueueEdit: null,
    hasPendingApprovals: false,
    stopDisabled: true,
    onStopTurn: null,
    workspaceControls: null,
    workspaceAvailability: WORKSPACE_COMPOSER_READY,
    topSpacing: "normal",
    topSlot: null,
    restingSandbox: null,
  };
}

interface RestoredComposerPlacement {
  readonly binding: BoundRestoredChatDraft;
  readonly pendingDraft: RestoredChatDraft;
  confirmDraft(): void;
  trySettle(): boolean;
}

function createComposerPlacement(
  binding: BoundRestoredChatDraft,
): RestoredComposerPlacement {
  let settled = false;
  let confirm: (() => void) | null = null;
  return {
    binding,
    pendingDraft: {
      mayEdit: binding.mayEdit,
      mayKeep: binding.mayKeep,
      awaitsChat: () => !settled && binding.mayEdit(),
      onConfirmation(callback) {
        confirm = callback;
        return () => {
          if (confirm === callback) confirm = null;
        };
      },
    } satisfies RestoredChatDraft,
    confirmDraft(): void {
      confirm?.();
    },
    trySettle(): boolean {
      if (settled) return false;
      settled = true;
      return true;
    },
  };
}

/**
 * The retained tile record owns the dock. The live chat supplies its lower
 * rows and composer inputs without changing the editor's DOM parent.
 */
interface RestoredChatComposerOwnerProps {
  readonly binding: BoundRestoredChatDraft | null;
  readonly showPending: boolean;
  readonly liveRouteMatches: boolean;
  readonly livePresented: boolean;
  readonly maySettle: boolean;
  readonly liveReadOnly: boolean;
  readonly composing: boolean;
  readonly onSettled?: (instanceId: string) => void;
  readonly children: ReactNode;
}

export function RestoredChatComposerOwner(
  props: RestoredChatComposerOwnerProps,
): ReactNode {
  const { binding, onSettled } = props;
  const [placement, setPlacement] = useState(() =>
    binding === null ? null : createComposerPlacement(binding),
  );
  const [registeredLive, setLive] = useState<LiveRestoredComposerSlot | null>(
    null,
  );
  const [dock, setDock] = useState<HTMLDivElement | null>(null);
  const [dockRows, setDockRows] = useState<HTMLDivElement | null>(null);
  const [verdict, setVerdict] = useState<"pending" | "confirmed" | "refused">(
    "pending",
  );
  const pending = verdict === "pending";
  const maySettle = props.livePresented && props.maySettle;
  const acceptsLiveSlot = props.liveRouteMatches && (!pending || maySettle);
  const live = acceptsLiveSlot ? registeredLive : null;
  if ((placement?.binding ?? null) !== binding) {
    setPlacement(binding === null ? null : createComposerPlacement(binding));
    setLive(null);
    setVerdict("pending");
  }
  useLayoutEffect(() => {
    if (verdict === "pending") return preferFirstRestoredDraftInput();
  }, [verdict]);
  const inherited = useComposerSlotContexts();
  const refused = verdict === "refused";
  const owner = useMemo<RestoredComposerOwner | null>(() => {
    if (binding === null || placement === null) return null;
    return {
      binding,
      acceptsLiveSlot,
      pending,
      dock,
      dockRows,
      clear: (id) =>
        setLive((current) => (current?.id === id ? null : current)),
      update: (next) => setLive((previous) => sameLiveSlot(previous, next)),
      refused,
      settle: (writable) => {
        if (!acceptsLiveSlot || !maySettle || !binding.mayConfirm()) return;
        if (!placement.trySettle()) return;
        if (writable) {
          placement.confirmDraft();
          setVerdict("confirmed");
        } else {
          setVerdict("refused");
        }
        onSettled?.(binding.tile.tileInstanceId);
      },
      lowerRowsDrawn: noLowerRowsAnswer,
    };
  }, [
    binding,
    acceptsLiveSlot,
    dock,
    dockRows,
    maySettle,
    onSettled,
    pending,
    placement,
    refused,
  ]);
  const { input, hideDock, rowsInert, dockInert } = restoredDockPresentation(
    props,
    placement,
    live,
    { verdict, resting: use(RecordRestsContext) },
  );
  return (
    <RestoredComposerContext value={owner}>
      {props.children}
      {binding === null ? null : (
        <ComposerDockPane
          binding={binding}
          hidden={hideDock}
          dockInert={dockInert}
          rowsInert={rowsInert}
          onDock={setDock}
          onDockRows={setDockRows}
          contexts={live?.contexts ?? inherited}
          input={input}
        />
      )}
    </RestoredComposerContext>
  );
}

const mayAlways = () => true;

/** What a new task's box shows before its chat draws its own. */
export type OpeningComposerPreLive = Pick<
  ChatComposerProps,
  | "isActive"
  | "settingsSeed"
  | "workspaceControls"
  | "onSubmitMessage"
  | "topSpacing"
  | "restoredDraft"
  | "sendDisabled"
  | "sendDisabledHint"
  | "sendDisabledNotice"
  | "activeTurnStatus"
  | "stopDisabled"
>;

/**
 * The dock a new task's chat record owns from before its task opens: the
 * message box drawn from the first message's settings, which the live chat
 * takes over without changing the editor's DOM node, as a restored draft's.
 * The chat's own composer replaces `input` once it registers, for good: a
 * live chat that later draws no composer leaves none.
 */
export function OpeningChatComposerOwner(props: {
  readonly tile: StartupChatTile;
  readonly hostId: string;
  /** The box before the live chat draws its own; `null` draws none. */
  readonly preLive: OpeningComposerPreLive | null;
  /** What the record's dock stands on that box's top edge. */
  readonly topJoin: ComposerTopJoin;
  /** The record still names the tile the dock was made for. */
  readonly routeMatches: boolean;
  readonly presented: boolean;
  readonly liveReadOnly: boolean;
  readonly composing: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const { tile, hostId } = props;
  const [live, setLive] = useState<LiveRestoredComposerSlot | null>(null);
  // The early box ends for good once the live chat's box takes its place, or
  // the live chat rules out a person's message: a terminal refusal, or lower
  // rows drawn with no message box among them (an agent's chat).
  const [earlyEnded, setEarlyEnded] = useState(false);
  if (live !== null && !earlyEnded) setEarlyEnded(true);
  const [dock, setDock] = useState<HTMLDivElement | null>(null);
  const [dockRows, setDockRows] = useState<HTMLDivElement | null>(null);
  const binding = useMemo<BoundRestoredChatDraft>(
    () => ({
      tile,
      hostId,
      mayEdit: mayAlways,
      mayConfirm: mayAlways,
      canRetain: mayAlways,
    }),
    [hostId, tile],
  );
  const owner = useMemo<RestoredComposerOwner>(
    () => ({
      binding,
      acceptsLiveSlot: props.routeMatches,
      pending: false,
      dock,
      dockRows,
      clear: (id) =>
        setLive((current) => (current?.id === id ? null : current)),
      update: (next) => setLive((previous) => sameLiveSlot(previous, next)),
      refused: false,
      settle: (writable) => {
        if (!writable) setEarlyEnded(true);
      },
      lowerRowsDrawn: () => setEarlyEnded(true),
    }),
    [binding, dock, dockRows, props.routeMatches],
  );
  const inherited = useComposerSlotContexts();
  const liveInert = live !== null && props.liveReadOnly && !props.composing;
  const { preLive } = props;
  const openingInput = useMemo<ChatComposerProps | null>(
    () =>
      preLive === null
        ? null
        : {
            ...pendingComposerInput(binding),
            ...preLive,
            restoredDraft: preLive.restoredDraft,
          },
    [binding, preLive],
  );
  const preLiveInput = earlyEnded ? null : openingInput;
  return (
    <RestoredComposerContext value={owner}>
      {props.children}
      <ComposerDockPane
        binding={binding}
        hidden={!props.presented}
        dockInert={liveInert}
        rowsInert={liveInert}
        onDock={setDock}
        onDockRows={setDockRows}
        contexts={live?.contexts ?? { ...inherited, topJoin: props.topJoin }}
        input={props.routeMatches ? (live?.input ?? preLiveInput) : null}
      />
    </RestoredComposerContext>
  );
}

function sameLiveSlot(
  previous: LiveRestoredComposerSlot | null,
  next: LiveRestoredComposerSlot,
): LiveRestoredComposerSlot {
  return previous?.id === next.id &&
    shallow(previous.input, next.input) &&
    shallow(previous.contexts, next.contexts)
    ? previous
    : next;
}

/**
 * The record's dock: the lower rows the live chat portals in, and the one
 * message box, carried across the live chat's arrival in the same element.
 */
function ComposerDockPane(props: {
  readonly binding: BoundRestoredChatDraft;
  readonly hidden: boolean;
  readonly dockInert: boolean;
  readonly rowsInert: boolean;
  readonly onDock: (element: HTMLDivElement | null) => void;
  readonly onDockRows: (element: HTMLDivElement | null) => void;
  readonly contexts: ComposerSlotContexts;
  readonly input: ChatComposerProps | null;
}): ReactNode {
  const {
    binding,
    contexts,
    input,
    hidden,
    dockInert,
    rowsInert,
    onDock,
    onDockRows,
  } = props;
  // A record that rests is `aria-hidden` for its dock too. The dock's own would
  // restyle much of the record with each switch: some rules look for an
  // `aria-hidden` with `:has()`, as a button group's do.
  const hiddenByItself = hidden && !use(RecordRestsContext);
  // The dock's own, for the whole life of its box: the live chat's would
  // start the box's effects anew when it arrives.
  const visible = usePaneVisible();
  const heldPaneFocus = useProvidedHeldPaneFocus(
    visible,
    use(PaneSurfaceActivityContext).focused,
  );
  const presence = useProvidedSurfacePresence(visible);
  const dropClaim = contexts.drop?.claim;
  const drop = useMemo<ComposerDropScopeBinding | null>(() => {
    if (dropClaim === undefined) return null;
    // A portal's events follow the composer owner. Keep both its frame
    // handling and the pane's claim.
    return { claim: dropClaim, eventsReachPane: false };
  }, [dropClaim]);
  return (
    <div
      data-chat-pane=""
      data-restored-chat-dock-pane=""
      aria-hidden={hiddenByItself || undefined}
      className={cn(
        "pointer-events-none absolute inset-x-0 bottom-0 z-10 h-full [container-type:size]",
        hiddenByItself && "invisible",
      )}
      style={{ height: "anchor-size(--restored-chat-pane height, 100%)" }}
    >
      <div
        ref={onDock}
        data-restored-chat-composer={binding.tile.chatId}
        className="group/lower-surfaces pointer-events-none absolute inset-x-0 bottom-0 overflow-hidden [scrollbar-gutter:stable]"
        data-chat-lower-surfaces-overlay=""
        inert={dockInert}
      >
        <div ref={onDockRows} className="contents" inert={rowsInert} />
        {input === null ? null : (
          <TabHostContext value={binding.hostId}>
            <ComposerStartupTileContext value={binding.tile}>
              <ChatAttachmentScopeContext value={contexts.attachments}>
                <ComposerCompositionContext value={contexts.composition}>
                  <ComposerDropScopeContext value={drop}>
                    <ChatComposerBannerPortalContext
                      value={contexts.bannerHost}
                    >
                      <ComposerFocusLayoutContext value={contexts.focusLayout}>
                        <ComposerFocusSurfaceContext
                          value={contexts.focusSurface}
                        >
                          <PaneActivationFocusIntentContext
                            value={contexts.focusIntent}
                          >
                            <PaneFocusProbeContext value={contexts.focusProbe}>
                              <PaneSurfaceActivityContext
                                value={contexts.paneActivity}
                              >
                                <HeldPaneFocusContext value={heldPaneFocus}>
                                  <SurfacePresenceContext value={presence}>
                                    <TabBodySelectedContext
                                      value={contexts.tabSelected}
                                    >
                                      <SurfaceActivityContext
                                        value={contexts.surfaceActive}
                                      >
                                        <ChatTitleKindContext
                                          value={contexts.titleKind}
                                        >
                                          <TombstonedProfileContext
                                            value={contexts.tombstonedProfile}
                                          >
                                            <EpicSessionContext
                                              value={contexts.epicSession}
                                            >
                                              <PanePortalContainerContext
                                                value={contexts.panePortal}
                                              >
                                                <QueuedMessageStagesContext
                                                  value={
                                                    contexts.queuedMessageStages
                                                  }
                                                >
                                                  <ChatOpencodeLineContext
                                                    value={
                                                      contexts.opencodeLine
                                                    }
                                                  >
                                                    <ChatOpencodeLineHeldContext
                                                      value={
                                                        contexts.opencodeLineHeld
                                                      }
                                                    >
                                                      <ComposerTopJoinContext
                                                        value={contexts.topJoin}
                                                      >
                                                        <TextOnlyBoxGate
                                                          textOnly={
                                                            input.restoredDraft
                                                              ?.unsent !==
                                                            undefined
                                                          }
                                                        >
                                                          <ChatComposer
                                                            {...input}
                                                          />
                                                        </TextOnlyBoxGate>
                                                      </ComposerTopJoinContext>
                                                    </ChatOpencodeLineHeldContext>
                                                  </ChatOpencodeLineContext>
                                                </QueuedMessageStagesContext>
                                              </PanePortalContainerContext>
                                            </EpicSessionContext>
                                          </TombstonedProfileContext>
                                        </ChatTitleKindContext>
                                      </SurfaceActivityContext>
                                    </TabBodySelectedContext>
                                  </SurfacePresenceContext>
                                </HeldPaneFocusContext>
                              </PaneSurfaceActivityContext>
                            </PaneFocusProbeContext>
                          </PaneActivationFocusIntentContext>
                        </ComposerFocusSurfaceContext>
                      </ComposerFocusLayoutContext>
                    </ChatComposerBannerPortalContext>
                  </ComposerDropScopeContext>
                </ComposerCompositionContext>
              </ChatAttachmentScopeContext>
            </ComposerStartupTileContext>
          </TabHostContext>
        )}
      </div>
    </div>
  );
}

function restoredDockPresentation(
  props: RestoredChatComposerOwnerProps,
  placement: RestoredComposerPlacement | null,
  live: LiveRestoredComposerSlot | null,
  state: {
    readonly verdict: "pending" | "confirmed" | "refused";
    readonly resting: boolean;
  },
) {
  const { binding, livePresented, liveReadOnly, showPending } = props;
  const { verdict, resting } = state;
  const pending = verdict === "pending";
  // Let a composed word finish while the live write controls are held.
  const rowsInert =
    (liveReadOnly ||
      (!livePresented && !resting) ||
      (pending && !props.maySettle)) &&
    !props.composing;
  return {
    hideDock: !pending && !livePresented,
    rowsInert,
    dockInert: rowsInert && !pending,
    input:
      binding === null || placement === null
        ? null
        : restoredComposerInput({
            binding,
            live,
            verdict,
            pendingDraft: placement.pendingDraft,
            showPending,
            liveReadOnly: liveReadOnly || !livePresented,
            inertForHostChange: livePresented && rowsInert,
          }),
  };
}

function restoredComposerInput(options: {
  readonly binding: BoundRestoredChatDraft;
  readonly live: LiveRestoredComposerSlot | null;
  readonly verdict: "pending" | "confirmed" | "refused";
  readonly pendingDraft: RestoredChatDraft;
  readonly showPending: boolean;
  readonly liveReadOnly: boolean;
  readonly inertForHostChange: boolean;
}): ChatComposerProps | null {
  const {
    binding,
    live,
    verdict,
    pendingDraft,
    showPending,
    liveReadOnly,
    inertForHostChange,
  } = options;
  if (verdict === "refused") return null;
  if (verdict === "confirmed") {
    if (live === null) return null;
    const input = { ...live.input, restoredDraft: undefined };
    return liveReadOnly
      ? {
          ...input,
          isActive: false,
          // An ordinary hosted composer keeps its live button state under
          // inert while the host changes. Its actions stay blocked.
          sendDisabled: inertForHostChange ? input.sendDisabled : true,
          inertForHostChange,
          onSubmitMessage: null,
          onSideChat: null,
          onSettingsChange: null,
        }
      : input;
  }
  return {
    ...(live?.input ?? {
      ...pendingComposerInput(binding),
      isActive: showPending,
    }),
    restoredDraft: pendingDraft,
    sendDisabled: true,
    onSubmitMessage: null,
    onSideChat: null,
    onSettingsChange: null,
  };
}

function matchesRestoredTile(
  owner: RestoredComposerOwner | null,
  tile: StartupChatTile | null,
): owner is RestoredComposerOwner {
  return (
    owner !== null &&
    tile !== null &&
    owner.binding.tile.epicId === tile.epicId &&
    owner.binding.tile.chatId === tile.chatId &&
    owner.binding.tile.viewTabId === tile.viewTabId &&
    owner.binding.tile.tileInstanceId === tile.tileInstanceId
  );
}

export function ChatLowerDock(props: {
  readonly tile: StartupChatTile;
  readonly onElement: (element: HTMLDivElement | null) => void;
  readonly useRestoredDock?: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const owner = use(RestoredComposerContext);
  const { tile, onElement, children } = props;
  if (
    matchesRestoredTile(owner, tile) &&
    owner.pending &&
    !owner.acceptsLiveSlot
  )
    return null;
  if (
    matchesRestoredTile(owner, tile) &&
    owner.acceptsLiveSlot &&
    props.useRestoredDock !== false
  ) {
    return (
      <RestoredLowerRows owner={owner} onElement={onElement}>
        {children}
      </RestoredLowerRows>
    );
  }
  return (
    <div
      ref={onElement}
      // Reserve the transcript's scrollbar gutter in both dock layouts so
      // the message box shares its column. Overflow enables the gutter. The
      // group is where the dock's pill reads the box's focus from: the one
      // element holding both, live or restored.
      className="group/lower-surfaces pointer-events-none absolute inset-x-0 bottom-0 z-10 overflow-hidden [scrollbar-gutter:stable]"
      data-chat-lower-surfaces-overlay=""
    >
      <RestoredComposerContext value={null}>{children}</RestoredComposerContext>
    </div>
  );
}

function RestoredLowerRows(props: {
  readonly owner: RestoredComposerOwner;
  readonly onElement: (element: HTMLDivElement | null) => void;
  readonly children: ReactNode;
}): ReactNode {
  const { owner, onElement, children } = props;
  const { dock, dockRows } = owner;
  useLayoutEffect(() => {
    onElement(dock);
    return () => onElement(null);
  }, [dock, onElement]);
  useLayoutEffect(() => {
    if (dockRows !== null) owner.lowerRowsDrawn();
  }, [owner, dockRows]);
  return dockRows === null ? null : createPortal(children, dockRows);
}

export type RestoredChatVerdict = "pending" | "writable" | "refused";

export function RestoredChatComposerSnapshot(props: {
  readonly tile: StartupChatTile;
  readonly verdict: RestoredChatVerdict;
}): null {
  const owner = use(RestoredComposerContext);
  const { verdict, tile } = props;
  useLayoutEffect(() => {
    if (verdict !== "pending" && matchesRestoredTile(owner, tile))
      owner.settle(verdict === "writable");
  }, [owner, tile, verdict]);
  return null;
}

export function RestoredChatLiveVerdict(props: {
  readonly tile: StartupChatTile;
  readonly hostId: string;
  /** The host whose chat takes the draft now. */
  readonly draftHostId: string | undefined;
  readonly handle: ChatSessionStoreHandle;
  /** What the box over a dropped chat's copy makes of the draft, else `null`. */
  readonly droppedChatBox: RestoredChatVerdict | null;
  readonly isCopy: boolean;
  readonly readOnlyReason: ChatReadOnlyReason | null;
  readonly messageInput: boolean;
}): ReactNode {
  const { handle, droppedChatBox, isCopy, readOnlyReason, messageInput, tile } =
    props;
  // Another host can show the chat without answering for this local draft.
  const local = props.draftHostId === props.hostId;
  const verdict = useStore(handle.store, (state) =>
    resolveRestoredChatLiveVerdict(state, {
      local,
      droppedChatBox,
      isCopy,
      readOnlyReason,
      messageInput,
    }),
  );
  return <RestoredChatComposerSnapshot tile={tile} verdict={verdict} />;
}

function resolveRestoredChatLiveVerdict(
  state: ChatSessionState,
  options: {
    readonly local: boolean;
    readonly droppedChatBox: RestoredChatVerdict | null;
    readonly isCopy: boolean;
    readonly readOnlyReason: ChatReadOnlyReason | null;
    readonly messageInput: boolean;
  },
): RestoredChatVerdict {
  const accessVerdict = effectiveChatAccessVerdict(state);
  if (accessVerdict.kind === "inapplicable") return "refused";
  if (!options.local) return "pending";
  if (state.fatalClose !== null) {
    return state.fatalClose.retryable === true ||
      state.fatalClose.restartIntent !== undefined
      ? "pending"
      : "refused";
  }
  if (options.droppedChatBox !== null) {
    if (!hasCurrentSnapshot(state)) return "pending";
    return options.messageInput
      ? options.droppedChatBox
      : restoredVerdictForSnapshotAccess(accessVerdict, false);
  }
  if (isTerminalAccessRefusal(accessVerdict)) return "refused";
  if (!hasCurrentSnapshot(state)) return "pending";
  if (options.isCopy) return "refused";
  return restoredVerdictForSnapshotAccess(
    accessVerdict,
    options.readOnlyReason === null && options.messageInput,
  );
}

function isTerminalAccessRefusal(accessVerdict: ChatAccessVerdict): boolean {
  return (
    accessVerdict.kind === "refused" &&
    accessVerdict.code !== "read-only-pool" &&
    accessVerdict.code !== "updating" &&
    accessVerdict.code !== "unchecked-unreachable"
  );
}

function restoredVerdictForSnapshotAccess(
  accessVerdict: ChatAccessVerdict,
  composerOpen: boolean,
): RestoredChatVerdict {
  switch (accessVerdict.kind) {
    case "pending":
    case "unavailable":
      return "pending";
    case "allowed":
      return composerOpen ? "writable" : "refused";
    case "inapplicable":
      return "refused";
    case "refused":
      return isTerminalAccessRefusal(accessVerdict) ? "refused" : "pending";
  }
}

function hasCurrentSnapshot(state: ChatSessionState): boolean {
  return (
    state.connectionStatus === "open" &&
    state.snapshotLoaded &&
    state.transcriptBaselineEpoch === state.connectionEpoch
  );
}

export function ChatComposerInSlot(props: ChatComposerProps): ReactNode {
  const owner = use(RestoredComposerContext);
  const tile = use(ComposerStartupTileContext);
  const hostId = useTabHostId();
  if (
    matchesRestoredTile(owner, tile) &&
    owner.pending &&
    !owner.acceptsLiveSlot
  )
    return null;
  if (
    !matchesRestoredTile(owner, tile) ||
    !owner.acceptsLiveSlot ||
    owner.refused ||
    owner.binding.hostId !== hostId ||
    props.editingQueueItemId !== null
  )
    return <ChatComposer {...props} />;
  return <RestoredComposerSlot owner={owner} input={props} />;
}

function RestoredComposerSlot(props: {
  readonly owner: RestoredComposerOwner;
  readonly input: ChatComposerProps;
}): ReactNode {
  const [id] = useState(() => Symbol());
  const contexts = useComposerSlotContexts();
  const { owner, input } = props;
  useLayoutEffect(() => () => owner.clear(id), [owner, id]);
  useLayoutEffect(() => {
    owner.update({ id, input, contexts });
  }, [owner, id, input, contexts]);
  return null;
}

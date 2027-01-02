import { OpeningStopPressContext } from "../opening-stop-context";
import { useStopOnlyDock } from "./text-only-allow-list";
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
import {
  ChatAttachmentScopeContext,
  type ChatAttachmentScopeValue,
} from "@/components/chat/chat-attachment-scope-context";
import { NO_PROVIDER_FALLBACK } from "@/components/chat/fallback/fallback-state";
import {
  QueuedMessageStagesContext,
  ReconnectNotice,
} from "@/components/chat/queued-message-stages";
import {
  ChatOpencodeLineContext,
  ChatOpencodeLineHeldContext,
} from "@/hooks/harnesses/chat-opencode-line-context";
import {
  TombstonedProfileContext,
  type TombstonedProfileResolver,
} from "@/components/chat/use-tombstoned-profile-label";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { CHAT_LOAD_DEADLINE_MS } from "@/components/epic-canvas/renderers/chat-pre-content";
import { RecordRestsContext } from "@/components/epic-canvas/surface-host/record-rests-context";
import {
  TabHostContext,
  useTabHostId,
} from "@/components/epic-canvas/hooks/use-tab-host-id";
import { useLoadDeadline } from "@/hooks/host/use-load-deadline";
import { useMobileQuestionEditingForTile } from "@/hooks/ui/use-mobile-question-editing";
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
import { ChatTitleKindContext } from "@/lib/bots-in-tasks/chat-title-kind-context";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { useChatPeer } from "@/lib/chats/chat-peer-state";
import type { OpeningBinding } from "./opening-chat-composer-context";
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
  OpeningComposerContext,
  type OpeningComposerOwner,
} from "./opening-chat-composer-context";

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
  readonly reconnectNotice: string | null;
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
    reconnectNotice: use(ReconnectNotice),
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

export interface LiveOpeningComposerSlot {
  readonly id: symbol;
  readonly input: ChatComposerProps;
  readonly contexts: ComposerSlotContexts;
}

const noActiveTurn = () => null;
const draftBlobNotConfirmed = () => false;
const supplyNoFiles = () => null;

function openingComposerInput(binding: OpeningBinding): ChatComposerProps {
  return {
    taskId: binding.tile.chatId,
    currentEpicId: binding.tile.epicId,
    viewTabId: binding.tile.viewTabId,
    isActive: true,
    sendDisabled: true,
    sendDisabledHint: null,
    sendDisabledNotice: "toast",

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

/** What a new task's box shows before its chat draws its own. */
export type OpeningComposerPreLive = Pick<
  ChatComposerProps,
  | "isActive"
  | "settingsSeed"
  | "workspaceControls"
  | "onSubmitMessage"
  | "topSpacing"
  | "openingDraft"
  | "sendDisabled"
  | "sendDisabledHint"
  | "sendDisabledNotice"
  | "activeTurnStatus"
  | "stopDisabled"
> &
  Partial<
    Pick<
      ChatComposerProps,
      "awaitsAccess" | "onStopTurn" | "queueWhileStopping"
    >
  >;

/**
 * The dock a new task's chat record owns from before its task opens: the
 * message box drawn from the first message's settings, which the live chat
 * takes over without changing the editor's DOM node, as the chat opens.
 * The chat's own composer replaces `input` once it registers, for good: a
 * live chat that later draws no composer leaves none.
 */
export function OpeningChatComposerOwner(props: {
  readonly tile: StartupChatTile;
  readonly hostId: string;
  readonly returning: boolean;
  /** The box before the live chat draws its own; `null` draws none. */
  readonly preLive: OpeningComposerPreLive | null;
  /** What the record's dock stands on that box's top edge. */
  readonly topJoin: ComposerTopJoin;
  /** The record still names the tile the dock was made for. */
  readonly routeMatches: boolean;
  readonly presented: boolean;
  readonly liveReadOnly: boolean;
  readonly openingStop?: (() => void) | null;
  readonly establishing?: boolean;
  readonly stopping?: boolean;
  readonly composing: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const { tile, hostId, returning } = props;
  const [live, setLive] = useState<LiveOpeningComposerSlot | null>(null);
  // The early box ends for good once the live chat's box takes its place, or
  // the live chat rules out a person's message: a terminal refusal, or lower
  // rows drawn with no message box among them (an agent's chat).
  const [earlyEnded, setEarlyEnded] = useState(false);
  if (live !== null && !earlyEnded) setEarlyEnded(true);
  const earlyBox = props.preLive !== null && !earlyEnded;
  const [dock, setDock] = useState<HTMLDivElement | null>(null);
  const [dockRows, setDockRows] = useState<HTMLDivElement | null>(null);
  const binding = useMemo<OpeningBinding>(
    () => ({
      tile,
      hostId,
      returning,
    }),
    [hostId, returning, tile],
  );
  const owner = useMemo<OpeningComposerOwner>(
    () => ({
      binding,
      acceptsLiveSlot: props.routeMatches,
      earlyBox,
      dock,
      dockRows,
      clear: (id) =>
        setLive((current) => (current?.id === id ? null : current)),
      update: (next) => setLive((previous) => sameLiveSlot(previous, next)),
      lowerRowsDrawn: () => setEarlyEnded(true),
    }),
    [binding, dock, dockRows, earlyBox, props.routeMatches],
  );
  const inherited = useComposerSlotContexts();
  const liveInert = live !== null && props.liveReadOnly && !props.composing;
  const { preLive } = props;
  const openingInput = useMemo<ChatComposerProps | null>(
    () =>
      preLive === null
        ? null
        : {
            ...openingComposerInput(binding),
            ...preLive,
          },
    [binding, preLive],
  );
  const preLiveInput = earlyEnded ? null : openingInput;
  const { openingStop, stopping } = props;
  const establishingStop = props.establishing ? openingStop : null;
  const stopOnly = liveInert && !!establishingStop;
  const dockInert = liveInert && !stopOnly;
  const input = useMemo<ChatComposerProps | null>(() => {
    if (!live) return preLiveInput;
    if (!stopOnly) return live.input;
    return {
      ...live.input,
      activeTurnStatus: stopping ? "stopping" : "running",
      stopDisabled: !!stopping,
      onStopTurn: establishingStop,
      stopsOpening: true,
    };
  }, [live, preLiveInput, stopOnly, establishingStop, stopping]);
  useStopOnlyDock(dock, stopOnly);
  return (
    <OpeningComposerContext value={owner}>
      {props.children}
      <OpeningStopPressContext
        value={pressTarget(preLiveInput, input, openingStop)}
      >
        <ComposerDockPane
          binding={binding}
          hidden={!props.presented}
          dockInert={dockInert}
          rowsInert={liveInert}
          onDock={setDock}
          onDockRows={setDockRows}
          contexts={live?.contexts ?? { ...inherited, topJoin: props.topJoin }}
          input={props.routeMatches ? input : null}
        />
      </OpeningStopPressContext>
    </OpeningComposerContext>
  );
}

function pressTarget(
  preview: ChatComposerProps | null,
  input: ChatComposerProps | null,
  opening: (() => void) | null | undefined,
): (() => void) | null {
  if (preview) return preview.onStopTurn;
  return input?.stopsOpening ? (opening ?? null) : null;
}

function sameLiveSlot(
  previous: LiveOpeningComposerSlot | null,
  next: LiveOpeningComposerSlot,
): LiveOpeningComposerSlot {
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
  readonly binding: OpeningBinding;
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
  const questionEditing = useMobileQuestionEditingForTile(
    binding.tile.tileInstanceId,
    binding.tile.chatId,
    null,
  );
  const hiddenForTranscriptQuestion = questionEditing?.kind === "transcript";
  return (
    <div
      data-chat-pane=""
      data-opening-chat-dock-pane=""
      hidden={hiddenForTranscriptQuestion || undefined}
      aria-hidden={hiddenByItself || hiddenForTranscriptQuestion || undefined}
      className={cn(
        "pointer-events-none absolute inset-x-0 bottom-0 z-10 h-full [container-type:size]",
        hiddenByItself && "invisible",
      )}
      style={{ height: "anchor-size(--opening-chat-pane height, 100%)" }}
    >
      <div
        ref={onDock}
        data-opening-chat-composer={binding.tile.chatId}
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
                                                <ReconnectNotice
                                                  value={
                                                    contexts.reconnectNotice
                                                  }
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
                                                          value={
                                                            contexts.topJoin
                                                          }
                                                        >
                                                          <TextOnlyBoxGate
                                                            textOnly={
                                                              input.openingDraft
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
                                                </ReconnectNotice>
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

function matchesOpeningTile(
  owner: OpeningComposerOwner | null,
  tile: StartupChatTile | null,
): owner is OpeningComposerOwner {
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
  readonly useOpeningDock?: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const owner = use(OpeningComposerContext);
  const { tile, onElement, children } = props;
  if (
    matchesOpeningTile(owner, tile) &&
    owner.acceptsLiveSlot &&
    props.useOpeningDock !== false
  ) {
    return (
      <OpeningLowerRows owner={owner} onElement={onElement}>
        {children}
      </OpeningLowerRows>
    );
  }
  const dock = (
    <div
      ref={onElement}
      // Reserve the transcript's scrollbar gutter in both dock layouts so
      // the message box shares its column. Overflow enables the gutter. The
      // group is where the dock's pill reads the box's focus from: the one
      // element holding both, live or restored.
      className="group/lower-surfaces pointer-events-none absolute inset-x-0 bottom-0 z-10 overflow-hidden [scrollbar-gutter:stable]"
      data-chat-lower-surfaces-overlay=""
    >
      <OpeningComposerContext value={null}>{children}</OpeningComposerContext>
    </div>
  );
  return matchesOpeningTile(owner, tile) ? (
    <LowerRowsUnderBox owner={owner}>{dock}</LowerRowsUnderBox>
  ) : (
    dock
  );
}

/**
 * Lower rows the chat draws in a dock of its own, where the early box stands:
 * a copy from the cloud does. While the chat's computer can still come, the box
 * is kept for it with what is typed there, and covers the copy's rows.
 */
function LowerRowsUnderBox(props: {
  readonly owner: OpeningComposerOwner;
  readonly children: ReactNode;
}): ReactNode {
  const { owner, children } = props;
  const { hostId, tile } = owner.binding;
  const { epicId, chatId } = tile;
  const { state } = useChatPeer({ hostId, epicId, chatId });
  const comes =
    owner.earlyBox &&
    state !== "offline" &&
    state !== "dropped" &&
    state !== "legacy";
  const late = useLoadDeadline(
    comes ? JSON.stringify([hostId, tile]) : null,
    CHAT_LOAD_DEADLINE_MS,
  );
  const waits = comes && !late;
  useLayoutEffect(() => {
    if (!waits) owner.lowerRowsDrawn();
  }, [owner, waits]);
  return (
    <div className={cn("contents", waits && "invisible")} inert={waits}>
      {children}
    </div>
  );
}

function OpeningLowerRows(props: {
  readonly owner: OpeningComposerOwner;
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

export function OpeningChatTerminal(props: {
  readonly tile: StartupChatTile;
}): null {
  const owner = use(OpeningComposerContext);
  const { tile } = props;
  useLayoutEffect(() => {
    if (matchesOpeningTile(owner, tile)) owner.lowerRowsDrawn();
  }, [owner, tile]);
  return null;
}

export function ChatComposerInSlot(props: ChatComposerProps): ReactNode {
  const owner = use(OpeningComposerContext);
  const tile = use(ComposerStartupTileContext);
  const hostId = useTabHostId();
  if (
    !matchesOpeningTile(owner, tile) ||
    !owner.acceptsLiveSlot ||
    owner.binding.hostId !== hostId ||
    props.editingQueueItemId !== null
  )
    return <ChatComposer {...props} />;
  return <OpeningComposerSlot owner={owner} input={props} />;
}

function OpeningComposerSlot(props: {
  readonly owner: OpeningComposerOwner;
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

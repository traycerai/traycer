import {
  use,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ContextType,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { shallow } from "zustand/shallow";
import { useStore } from "zustand";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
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
import {
  TabHostContext,
  useTabHostId,
} from "@/components/epic-canvas/hooks/use-tab-host-id";
import {
  PaneActivationFocusIntentContext,
  type PaneActivationFocusIntent,
} from "@/components/epic-canvas/pane-activation";
import {
  PaneFocusProbeContext,
  PanePortalContainerContext,
  PaneSurfaceActivityContext,
  type PaneSurfaceActivity,
} from "@/components/epic-tabs/pane-visibility-context";
import { ComposerFocusLayoutContext } from "@/components/home/composer/composer-focus-layout-context";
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
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { ChatComposer, type ChatComposerProps } from "./chat-composer";
import { ChatComposerBannerPortalContext } from "./chat-composer-banner-portal-context";
import {
  ComposerDropScopeContext,
  type ComposerDropScopeBinding,
} from "./composer-drop-scope";
import { ComposerStartupTileContext } from "./composer-startup-text-context";
import {
  RestoredComposerContext,
  type RestoredComposerOwner,
} from "./restored-chat-composer-context";

interface ComposerSlotContexts {
  readonly attachments: ChatAttachmentScopeValue | null;
  readonly bannerHost: HTMLDivElement | null;
  readonly drop: ComposerDropScopeBinding | null;
  readonly epicSession: OpenEpicStoreHandle | null;
  readonly focusLayout: boolean;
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
    bannerHost: use(ChatComposerBannerPortalContext),
    drop: use(ComposerDropScopeContext),
    epicSession: use(EpicSessionContext),
    focusLayout: use(ComposerFocusLayoutContext),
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
  readonly input: ChatComposerProps;
  readonly contexts: ComposerSlotContexts;
}

const noActiveTurn = () => null;
const draftBlobNotConfirmed = () => false;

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

function selectionEndpointStillValid(
  element: Element,
  node: Node,
  offset: number,
  text: string | null,
): boolean {
  return (
    element.contains(node) &&
    node.nodeValue === text &&
    offset <= (text?.length ?? node.childNodes.length)
  );
}

interface ComposerSelection {
  readonly active: Element;
  readonly anchor: Node;
  readonly focus: Node;
  readonly anchorOffset: number;
  readonly focusOffset: number;
  readonly anchorText: string | null;
  readonly focusText: string | null;
}

function captureComposerSelection(
  active: Element,
  selection: Selection,
): ComposerSelection | null {
  const {
    anchorNode: anchor,
    focusNode: focus,
    anchorOffset,
    focusOffset,
  } = selection;
  if (
    anchor === null ||
    focus === null ||
    !active.contains(anchor) ||
    !active.contains(focus)
  )
    return null;
  return {
    active,
    anchor,
    focus,
    anchorOffset,
    focusOffset,
    anchorText: anchor.nodeValue,
    focusText: focus.nodeValue,
  };
}

function selectionLooksDropped(editor: Element, selection: Selection): boolean {
  if (
    !editor.contains(selection.anchorNode) ||
    !editor.contains(selection.focusNode)
  )
    return true;
  if (!selection.isCollapsed || selection.anchorOffset !== 0) return false;
  // Chromium may collapse the range into the first text node of the editor.
  for (
    let node = selection.anchorNode;
    node !== null && node !== editor;
    node = node.parentNode
  ) {
    if (node.previousSibling !== null) return false;
  }
  return true;
}

function createComposerMover(container: HTMLElement) {
  const document = container.ownerDocument;
  let move: { readonly caret: ComposerSelection } | null = null;
  return (slot: HTMLElement): void => {
    if (container.parentElement === slot) return;
    const previous = move;
    move = null;
    if (
      !container.isConnected ||
      !slot.isConnected ||
      typeof slot.moveBefore !== "function"
    ) {
      slot.append(container);
      return;
    }

    const active = document.activeElement;
    const selection = container.contains(active)
      ? document.getSelection()
      : null;
    let caret: ComposerSelection | null = null;
    if (active !== null && selection !== null) {
      caret =
        previous?.caret.active === active &&
        selectionLooksDropped(active, selection)
          ? previous.caret
          : captureComposerSelection(active, selection);
    }
    slot.moveBefore(container, null);
    if (caret === null) return;

    // A slot remount can move through the fallback and into a new slot in one
    // commit. Only the final move repairs the range, using the last good capture.
    const placed = { caret };
    move = placed;
    queueMicrotask(() => {
      if (move !== placed) return;
      move = null;
      const { caret } = placed;
      const current = document.getSelection();
      if (
        current === null ||
        document.activeElement !== caret.active ||
        container.parentElement !== slot ||
        !selectionLooksDropped(caret.active, current) ||
        !selectionEndpointStillValid(
          caret.active,
          caret.anchor,
          caret.anchorOffset,
          caret.anchorText,
        ) ||
        !selectionEndpointStillValid(
          caret.active,
          caret.focus,
          caret.focusOffset,
          caret.focusText,
        )
      )
        return;
      if (
        current.anchorNode === caret.anchor &&
        current.anchorOffset === caret.anchorOffset &&
        current.focusNode === caret.focus &&
        current.focusOffset === caret.focusOffset
      )
        return;
      current.setBaseAndExtent(
        caret.anchor,
        caret.anchorOffset,
        caret.focus,
        caret.focusOffset,
      );
    });
  };
}

function createComposerPlacement(
  binding: BoundRestoredChatDraft,
  pending: boolean,
) {
  const container = document.createElement("div");
  container.className = "contents";
  const place = createComposerMover(container);
  let fallback: HTMLDivElement | null = null;
  let settled = !pending;
  let confirm: (() => void) | null = null;
  return {
    binding,
    container,
    place,
    pendingDraft: {
      mayEdit: binding.mayEdit,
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
    setFallback: (slot: HTMLDivElement | null): void => {
      fallback = slot;
      if (slot !== null && container.parentElement === null) place(slot);
    },
    release(slot: HTMLElement): boolean {
      if (container.parentElement !== slot) return false;
      if (fallback !== null) place(fallback);
      return true;
    },
  };
}

/**
 * Keep the real composer and its editor mounted while the restored tile
 * supplies the live slot. Both placements use the same DOM container.
 */
export function RestoredChatComposerOwner(props: {
  readonly binding: BoundRestoredChatDraft | null;
  readonly showPending: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const { binding, showPending } = props;
  const [placement, setPlacement] = useState(() =>
    binding === null ? null : createComposerPlacement(binding, showPending),
  );
  const [live, setLive] = useState<LiveRestoredComposerSlot | null>(null);
  const [verdict, setVerdict] = useState<"pending" | "confirmed" | "refused">(
    showPending ? "pending" : "confirmed",
  );
  if ((placement?.binding ?? null) !== binding) {
    setPlacement(
      binding === null ? null : createComposerPlacement(binding, showPending),
    );
    setLive(null);
    setVerdict(showPending ? "pending" : "confirmed");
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
      setFallback: placement.setFallback,
      place: (slot) => {
        placement.place(slot);
        return () => {
          if (placement.release(slot)) setLive(null);
        };
      },
      update: (next) => {
        setLive((previous) => {
          if (
            previous !== null &&
            shallow(previous.input, next.input) &&
            shallow(previous.contexts, next.contexts)
          )
            return previous;
          return next;
        });
      },
      refused,
      settle: (writable) => {
        if (!placement.trySettle()) return;
        if (writable && binding.mayConfirm()) {
          placement.confirmDraft();
          setVerdict("confirmed");
        } else {
          setVerdict("refused");
        }
      },
    };
  }, [binding, placement, refused]);
  const input =
    binding === null || placement === null
      ? null
      : restoredComposerInput({
          binding,
          live,
          verdict,
          pendingDraft: placement.pendingDraft,
          showPending,
        });
  const contexts = live?.contexts ?? inherited;
  const dropClaim = contexts.drop?.claim;
  const drop = useMemo<ComposerDropScopeBinding | null>(() => {
    if (dropClaim === undefined) return null;
    // A portal's events follow the composer owner. Keep both its frame
    // handling and the pane's claim.
    return { claim: dropClaim, eventsReachPane: false };
  }, [dropClaim]);
  return (
    <RestoredComposerContext value={owner}>
      {props.children}
      {input === null || binding === null || placement === null
        ? null
        : createPortal(
            <TabHostContext value={binding.hostId}>
              <ComposerStartupTileContext value={binding.tile}>
                <ChatAttachmentScopeContext value={contexts.attachments}>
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
                                                value={contexts.opencodeLine}
                                              >
                                                <ChatOpencodeLineHeldContext
                                                  value={
                                                    contexts.opencodeLineHeld
                                                  }
                                                >
                                                  <ChatComposer {...input} />
                                                </ChatOpencodeLineHeldContext>
                                              </ChatOpencodeLineContext>
                                            </QueuedMessageStagesContext>
                                          </PanePortalContainerContext>
                                        </EpicSessionContext>
                                      </TombstonedProfileContext>
                                    </ChatTitleKindContext>
                                  </SurfaceActivityContext>
                                </TabBodySelectedContext>
                              </PaneSurfaceActivityContext>
                            </PaneFocusProbeContext>
                          </PaneActivationFocusIntentContext>
                        </ComposerFocusSurfaceContext>
                      </ComposerFocusLayoutContext>
                    </ChatComposerBannerPortalContext>
                  </ComposerDropScopeContext>
                </ChatAttachmentScopeContext>
              </ComposerStartupTileContext>
            </TabHostContext>,
            placement.container,
          )}
    </RestoredComposerContext>
  );
}

function restoredComposerInput(options: {
  readonly binding: BoundRestoredChatDraft;
  readonly live: LiveRestoredComposerSlot | null;
  readonly verdict: "pending" | "confirmed" | "refused";
  readonly pendingDraft: RestoredChatDraft;
  readonly showPending: boolean;
}): ChatComposerProps | null {
  const { binding, live, verdict, pendingDraft, showPending } = options;
  if (verdict === "refused") return null;
  if (verdict === "confirmed")
    return live === null ? null : { ...live.input, restoredDraft: undefined };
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

export function RestoredChatComposerFallbackSlot(props: {
  readonly visible: boolean;
}): ReactNode {
  const owner = use(RestoredComposerContext);
  const slot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const current = slot.current;
    if (owner === null || current === null) return;
    current.dataset.restoredChatComposer = owner.binding.tile.chatId;
    owner.setFallback(current);
    return () => owner.setFallback(null);
  }, [owner]);
  if (owner === null) return null;
  return (
    <div
      ref={slot}
      hidden={!props.visible}
      className="pointer-events-none absolute inset-x-0 bottom-0 z-10"
    />
  );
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

export function RestoredChatComposerSnapshot(props: {
  readonly tile: StartupChatTile;
  readonly verdict: "pending" | "writable" | "refused";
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
  readonly handle: ChatSessionStoreHandle;
  readonly isReadOnly: boolean;
}): ReactNode {
  const { handle, hostId, isReadOnly, tile } = props;
  const verdict = useStore(handle.store, (state) => {
    if (state.fatalClose !== null) return "refused";
    if (
      state.connectionStatus !== "open" ||
      !state.snapshotLoaded ||
      state.transcriptBaselineEpoch !== state.connectionEpoch
    )
      return "pending";
    return !isReadOnly &&
      handle.servingHostId === hostId &&
      handle.readOnlyPool !== true &&
      state.access?.role === "owner" &&
      state.access.ownerUserId === handle.userId
      ? "writable"
      : "refused";
  });
  return <RestoredChatComposerSnapshot tile={tile} verdict={verdict} />;
}

export function ChatComposerInSlot(props: ChatComposerProps): ReactNode {
  const owner = use(RestoredComposerContext);
  const tile = use(ComposerStartupTileContext);
  const hostId = useTabHostId();
  if (
    !matchesRestoredTile(owner, tile) ||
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
  const slot = useRef<HTMLDivElement>(null);
  const contexts = useComposerSlotContexts();
  const { owner, input } = props;
  useLayoutEffect(() => {
    if (slot.current !== null) return owner.place(slot.current);
  }, [owner]);
  useLayoutEffect(() => {
    owner.update({ input, contexts });
  }, [owner, input, contexts]);
  return <div ref={slot} className="contents" />;
}

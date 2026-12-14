import {
  CourierViewEyeScopeContext,
  useCourierViewEyeScope,
  type ViewEyeScope,
} from "@/components/courier/courier-view-eye-scope";
import { ComposerCompositionContext } from "./composer-composition";
import {
  use,
  useSyncExternalStore,
  useLayoutEffect,
  useRef,
  useMemo,
  useState,
  type ContextType,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { shallow } from "zustand/shallow";
import { useStore } from "zustand";
import {
  answersAsAgent,
  type ChatReadOnlyReason,
} from "@/components/epic-canvas/renderers/chat-read-only-reason-context";
import type {
  ChatSessionState,
  ChatSessionStoreHandle,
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
  OpeningDraftEditor,
  BoundRestoredChatDraft,
  RestoredChatDraft,
} from "@/lib/composer/restored-chat-draft";
import type { StartupChatTile } from "@/lib/composer/startup-keys";
import { WORKSPACE_COMPOSER_READY } from "@/lib/composer/workspace-composer-availability";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { cn } from "@/lib/utils";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { Button } from "@/components/ui/button";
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
  /** The chat's view eye scope, so the footer row's eye is the tile's. */
  readonly viewEye: ViewEyeScope | null;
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
    viewEye: useCourierViewEyeScope(),
  };
}

export interface LiveRestoredComposerSlot {
  readonly id: symbol;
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
      opening: binding.opening,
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
  const [approved, setApproved] = useState(false);
  const draftAddress = useComposerDraftStore((state) => {
    const opening = binding?.opening;
    return verdict === "confirmed"
      ? opening?.addressFor(state.drafts)
      : opening?.isolated;
  });
  const pending = verdict === "pending";
  const maySettle = props.livePresented && props.maySettle;
  const acceptsLiveSlot = props.liveRouteMatches && (!pending || maySettle);
  const live = acceptsLiveSlot ? registeredLive : null;
  if ((placement?.binding ?? null) !== binding) {
    setPlacement(binding === null ? null : createComposerPlacement(binding));
    setLive(null);
    setApproved(false);
    setVerdict("pending");
  }
  useLayoutEffect(() => {
    if (
      verdict === "pending" &&
      binding !== null &&
      binding.opening === undefined
    )
      return preferFirstRestoredDraftInput();
  }, [verdict, binding]);
  const inherited = useComposerSlotContexts();
  const refused = verdict === "refused";
  const hasLiveSlot = registeredLive !== null;
  const allowed = useRef(false);
  useLayoutEffect(() => {
    allowed.current =
      maySettle && approved && live !== null && !props.composing;
    return () => {
      allowed.current = false;
    };
  }, [approved, maySettle, live, props.composing]);
  const owner = useMemo<RestoredComposerOwner | null>(() => {
    if (binding === null || placement === null) return null;
    return {
      binding,
      draftAddress,
      acceptsLiveSlot,
      pending,
      dock,
      dockRows,
      clear: (id) =>
        setLive((current) => (current?.id === id ? null : current)),
      update: (next) => {
        setLive((previous) => {
          if (
            previous?.id === next.id &&
            shallow(previous.input, next.input) &&
            shallow(previous.contexts, next.contexts)
          )
            return previous;
          return next;
        });
      },
      refused,
      settle: (writable) => {
        if (binding.opening !== undefined) setApproved(writable === true);
        if (writable === null) return;
        if (!acceptsLiveSlot || !maySettle || !binding.mayConfirm()) return;
        if (writable && binding.opening !== undefined) {
          if (!pending || !approved || !hasLiveSlot || props.composing) return;
          const current = () => binding.mayConfirm() && allowed.current;
          void binding.opening.finish(current, binding.tile).then((ready) => {
            if (ready && current() && placement.trySettle())
              setVerdict("confirmed");
          });
          return;
        }
        if (!placement.trySettle()) return;
        if (writable) {
          placement.confirmDraft();
          setVerdict("confirmed");
        } else {
          setVerdict("refused");
        }
        onSettled?.(binding.tile.tileInstanceId);
      },
    };
  }, [
    binding,
    approved,
    draftAddress,
    acceptsLiveSlot,
    dock,
    dockRows,
    maySettle,
    onSettled,
    pending,
    placement,
    props.composing,
    hasLiveSlot,
    refused,
  ]);
  const contexts = live?.contexts ?? inherited;
  const dropClaim = contexts.drop?.claim;
  const drop = useMemo<ComposerDropScopeBinding | null>(() => {
    if (dropClaim === undefined) return null;
    // A portal's events follow the composer owner. Keep both its frame
    // handling and the pane's claim.
    return { claim: dropClaim, eventsReachPane: false };
  }, [dropClaim]);
  const { input, hideDock, liveInert, dockInert } = restoredDockPresentation(
    props,
    placement,
    live,
    verdict,
  );
  return (
    <RestoredComposerContext value={owner}>
      {props.children}
      {binding === null ? null : (
        <div
          data-chat-pane=""
          data-restored-chat-dock-pane=""
          aria-hidden={hideDock || undefined}
          className={cn(
            "pointer-events-none absolute inset-x-0 bottom-0 z-10 h-full [container-type:size]",
            hideDock && "invisible",
          )}
          style={{ height: "anchor-size(--restored-chat-pane height, 100%)" }}
        >
          <div
            ref={setDock}
            data-restored-chat-composer={binding.tile.chatId}
            className="group/lower-surfaces pointer-events-none absolute inset-x-0 bottom-0 overflow-hidden [scrollbar-gutter:stable]"
            data-chat-lower-surfaces-overlay=""
            inert={dockInert}
          >
            <div ref={setDockRows} className="contents" inert={liveInert} />
            <PendingDraftNotice
              binding={binding}
              placement={placement}
              pending={pending}
              live={live}
              maySettle={approved}
              allowedRef={allowed}
              composing={props.composing}
              confirm={setVerdict}
            />
            {input === null ? null : (
              <TabHostContext value={binding.hostId}>
                <ComposerStartupTileContext value={binding.tile}>
                  <ChatAttachmentScopeContext value={contexts.attachments}>
                    <ComposerCompositionContext value={contexts.composition}>
                      <ComposerDropScopeContext value={drop}>
                        <ChatComposerBannerPortalContext
                          value={contexts.bannerHost}
                        >
                          <ComposerFocusLayoutContext
                            value={contexts.focusLayout}
                          >
                            <ComposerFocusSurfaceContext
                              value={contexts.focusSurface}
                            >
                              <PaneActivationFocusIntentContext
                                value={contexts.focusIntent}
                              >
                                <PaneFocusProbeContext
                                  value={contexts.focusProbe}
                                >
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
                                                    value={
                                                      contexts.opencodeLine
                                                    }
                                                  >
                                                    <ChatOpencodeLineHeldContext
                                                      value={
                                                        contexts.opencodeLineHeld
                                                      }
                                                    >
                                                      <CourierViewEyeScopeContext
                                                        value={contexts.viewEye}
                                                      >
                                                        <ComposerTopJoinContext
                                                          value={
                                                            contexts.topJoin
                                                          }
                                                        >
                                                          <ChatComposer
                                                            {...input}
                                                            draftAddress={
                                                              draftAddress
                                                            }
                                                          />
                                                        </ComposerTopJoinContext>
                                                      </CourierViewEyeScopeContext>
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
                    </ComposerCompositionContext>
                  </ChatAttachmentScopeContext>
                </ComposerStartupTileContext>
              </TabHostContext>
            )}
          </div>
        </div>
      )}
    </RestoredComposerContext>
  );
}

function PendingDraftNotice(props: {
  readonly allowedRef: { readonly current: boolean };
  readonly binding: BoundRestoredChatDraft;
  readonly pending: boolean;
  readonly placement: RestoredComposerPlacement | null;
  readonly live: LiveRestoredComposerSlot | null;
  readonly maySettle: boolean;
  readonly composing: boolean;
  readonly confirm: (state: "confirmed") => void;
}) {
  const { binding, placement, pending, live, maySettle, composing, confirm } =
    props;
  if (!pending || !binding.opening) return null;
  const editor = binding.opening;
  const canChoose = maySettle && live !== null && !composing;
  const eligible = () => props.allowedRef.current && binding.mayConfirm();
  return (
    <OpeningDraftNotice
      editor={editor}
      canChoose={canChoose}
      onKeepBoth={() =>
        void editor.keepBoth(eligible).then((saved) => {
          if (saved && eligible() && placement?.trySettle())
            confirm("confirmed");
        })
      }
    />
  );
}

function RecoverOpeningNotes({
  editor,
}: {
  readonly editor: OpeningDraftEditor;
}) {
  const [notes, setNotes] = useState<readonly string[] | null>(null);
  const recover = editor.recover;
  if (!recover) return null;
  if (notes === null)
    return (
      <Button
        size="sm"
        variant="outline"
        onClick={() =>
          void recover()
            .then(setNotes)
            .catch(() => setNotes([]))
        }
      >
        View saved notes
      </Button>
    );
  if (notes.length === 0)
    return <span role="status">No other notes available.</span>;
  return (
    <div className="max-h-36 w-full overflow-auto">
      {Array.from(new Set(notes)).map((text) => (
        <p
          key={text}
          className="select-text whitespace-pre-wrap break-words py-1"
        >
          {text}
        </p>
      ))}
    </div>
  );
}

function OpeningDraftNotice(props: {
  readonly editor: OpeningDraftEditor;
  readonly canChoose: boolean;
  readonly onKeepBoth: () => void;
}): ReactNode {
  const { editor, onKeepBoth, canChoose } = props;
  const state = useSyncExternalStore(editor.subscribe, editor.snapshot);
  const [copyFailed, setCopyFailed] = useState(false);
  const copy = async () => {
    const note = editor.current;
    try {
      await navigator.clipboard.writeText(note.text);
    } catch {
      setCopyFailed(true);
    }
  };
  let message = editor.current.separate
    ? "Separate note on this device"
    : "Draft on this device";
  if (state.conflict)
    message = "Your note and the existing draft are separate.";
  if (editor.current.unverified && state.conflict)
    message =
      "The existing draft’s owner could not be verified. Your note is separate.";
  if (state.unsaved)
    message =
      "Draft not saved on this device. Copy your note before you reload or close the app.";
  return (
    <div
      className="pointer-events-auto flex flex-wrap items-center gap-2 bg-canvas px-4 py-2 text-ui-xs"
      data-pane-draft=""
    >
      <span role="status">{message}</span>
      {state.conflict && canChoose ? (
        <>
          <RecoverOpeningNotes editor={editor} />
          {state.edited ? (
            <Button size="sm" variant="outline" onClick={() => void copy()}>
              Copy note
            </Button>
          ) : null}
          {editor.canKeepBoth ? (
            <Button size="sm" variant="ghost" onClick={onKeepBoth}>
              Keep both
            </Button>
          ) : null}
          {copyFailed ? (
            <span role="alert">
              Couldn’t copy. Select the note and copy it manually.
            </span>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

function restoredDockPresentation(
  props: RestoredChatComposerOwnerProps,
  placement: RestoredComposerPlacement | null,
  live: LiveRestoredComposerSlot | null,
  verdict: "pending" | "confirmed" | "refused",
) {
  const { binding, livePresented, showPending } = props;
  const pending = verdict === "pending";
  const liveReadOnly = props.liveReadOnly || !livePresented;
  // Let a composed word finish while the live write controls are held.
  const liveInert =
    (liveReadOnly || (pending && !props.maySettle)) && !props.composing;
  return {
    hideDock: !pending && !livePresented,
    liveInert: liveInert || (pending && binding?.opening !== undefined),
    dockInert: liveInert && !pending,
    input:
      binding === null || placement === null
        ? null
        : restoredComposerInput({
            binding,
            live,
            verdict,
            pendingDraft: placement.pendingDraft,
            showPending,
            liveReadOnly,
            inertForHostChange: livePresented && liveInert,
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
    ...((binding.opening === undefined ? live?.input : null) ?? {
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
  if (matchesRestoredTile(owner, tile)) {
    const waiting = owner.pending && !owner.acceptsLiveSlot;
    // The pending editor already covers the transcript. Measure that same
    // dock now, but mount the live controls only once the owner accepts them.
    if (waiting || (owner.acceptsLiveSlot && props.useRestoredDock !== false)) {
      return (
        <RestoredLowerRows owner={owner} onElement={onElement}>
          {waiting ? null : children}
        </RestoredLowerRows>
      );
    }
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
  const { dock, dockRows } = props.owner;
  const { onElement, children } = props;
  useLayoutEffect(() => {
    onElement(dock);
    return () => onElement(null);
  }, [dock, onElement]);
  return dockRows === null || children === null
    ? null
    : createPortal(children, dockRows);
}

export function RestoredChatComposerSnapshot(props: {
  readonly tile: StartupChatTile;
  readonly verdict: "pending" | "writable" | "refused";
}): null {
  const owner = use(RestoredComposerContext);
  const { verdict, tile } = props;
  useLayoutEffect(() => {
    if (matchesRestoredTile(owner, tile))
      owner.settle(verdict === "pending" ? null : verdict === "writable");
  }, [owner, tile, verdict]);
  return null;
}

export function RestoredChatLiveVerdict(props: {
  readonly tile: StartupChatTile;
  readonly hostId: string;
  readonly handle: ChatSessionStoreHandle;
  readonly isCopy: boolean;
  readonly readOnlyReason: ChatReadOnlyReason | null;
  readonly messageInput: boolean;
}): ReactNode {
  const { handle, hostId, isCopy, readOnlyReason, messageInput, tile } = props;
  // Another host can show the chat without answering for this local draft.
  const local = handle.servingHostId === hostId && handle.readOnlyPool !== true;
  const verdict = useStore(handle.store, (state) => {
    if (!local) return "pending";
    if (state.fatalClose !== null) {
      return state.fatalClose.retryable === true ||
        state.fatalClose.restartIntent !== undefined
        ? "pending"
        : "refused";
    }
    if (!hasCurrentSnapshot(state)) return "pending";
    if (state.access === null) return "pending";
    if (
      isCopy ||
      state.access.role !== "owner" ||
      state.access.ownerUserId !== handle.userId ||
      !state.access.canAct ||
      answersAsAgent(state.personWrite)
    )
      return "refused";
    // The task's migration check can finish after the transcript snapshot.
    // A temporary lock must not consume the draft's single verdict.
    if (awaitsWriteAnswer(readOnlyReason, state.personWrite === null))
      return "pending";
    return readOnlyReason === null && messageInput ? "writable" : "refused";
  });
  return <RestoredChatComposerSnapshot tile={tile} verdict={verdict} />;
}

function hasCurrentSnapshot(state: ChatSessionState): boolean {
  return (
    state.connectionStatus === "open" &&
    state.snapshotLoaded &&
    state.transcriptBaselineEpoch === state.connectionEpoch
  );
}

function awaitsWriteAnswer(
  reason: ChatReadOnlyReason | null,
  missingAnswer: boolean,
): boolean {
  if (typeof reason !== "string") return false;
  return reason === "unknown" || reason === "unknown-elsewhere"
    ? missingAnswer
    : true;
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
    owner.binding.hostId !== hostId
  )
    return <ChatComposer {...props} />;
  if (props.editingQueueItemId !== null)
    return <ChatComposer {...props} draftAddress={owner.draftAddress} />;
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

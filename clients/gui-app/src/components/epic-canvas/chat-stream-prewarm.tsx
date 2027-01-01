import { useEffect, useMemo, useState } from "react";
import { useSetAsideChat } from "@/lib/bots-in-tasks/use-set-aside-chat";
import { sessionKeyOf } from "@traycer-clients/shared/replica-runtime";
import { usePaneVisible } from "@/components/epic-tabs/pane-visibility-context";
import { selectChatPrewarmRefs } from "@/components/epic-canvas/chat-prewarm-selection";
import { subscribeChatTileSessionAcquired } from "@/components/epic-canvas/chat-prewarm-handoff";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import {
  isOwnerlessReferenceTile,
  useAdmittedChatOpenMember,
} from "@/lib/chats/chat-open-expectations";
import { likelyLandingChat } from "@/components/epic-canvas/hooks/use-epic-route-synchronization";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { getEpicSessionHandleHostId } from "@/lib/registries/epic-session-registry";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useShallow } from "zustand/react/shallow";
import { useEpicParked } from "@/lib/epics/epic-parking";
import { useChatOwnerPoolState } from "@/lib/chats/chat-owner-pool-state";
import { useChatPrewarmSessionHandle } from "@/lib/registries/chat-session-registry";
import { useEpicCanvas, useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { seededOpenerPaneId } from "@/stores/epics/canvas/tile-tree";
import type { TileLayoutNode } from "@/stores/epics/canvas/types";

/**
 * The persisted canvas already identifies the selected chat before the task
 * state frame arrives. Acquire its stream while that frame is in flight; the
 * tile still waits for task authority before painting and uses the same chat
 * registry entry when it mounts. A newly created chat has a pending-create
 * marker, and an initial-chat handoff uses the live canvas path instead.
 */
export function ChatStreamPrewarm(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly snapshotLoaded: boolean;
  readonly openingHostId?: string | null;
}) {
  const parked = useEpicParked(props.epicId);
  return parked ? null : <ChatStreamPrewarmAtOpen {...props} />;
}

function ChatStreamPrewarmAtOpen(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly snapshotLoaded: boolean;
  readonly openingHostId?: string | null;
}) {
  // A task already hydrated before this shell mounted has no relay wait to
  // overlap. Keep this decision for the mount so a real prewarm survives the
  // later false→true snapshot transition and can hand its lease to the tile.
  const [openedBeforeSnapshot] = useState(() => !props.snapshotLoaded);
  return (
    <>
      {openedBeforeSnapshot ? <ActiveChatStreamPrewarm {...props} /> : null}
      <LandingChatPrewarm
        epicId={props.epicId}
        tabId={props.tabId}
        snapshotLoaded={props.snapshotLoaded}
      />
    </>
  );
}

// A tile takes its own lease as it mounts, in the commit that places it or soon
// after. Until then the early one must stay, or the chat is read twice.
const LANDING_LEASE_AFTER_PLACEMENT_MS = 5_000;
/** A stale or missing tile must not keep a speculative chat leased forever. */
const LEASE_AFTER_SNAPSHOT_MS = 30_000;

/** No layout yet, or only the empty pane that stands in for one. */
function awaitsLanding(root: TileLayoutNode | null): boolean {
  return root === null || seededOpenerPaneId(root) !== null;
}

/**
 * A task this device has never shown has no canvas to read the chat from. Its
 * list of chats says where it will land before the landing itself can: that
 * also waits for the task's state and its artifacts. The state may have answered
 * before this mounts.
 */
function LandingChatPrewarm(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly snapshotLoaded: boolean;
}) {
  const visible = usePaneVisible();
  const handle = useMaybeOpenEpicHandle();
  const laneHostId =
    handle === null ? null : getEpicSessionHandleHostId(handle);
  // A canvas that had a tile and is empty now was emptied by the person.
  const filled = !awaitsLanding(useEpicCanvas(props.tabId).root);
  const [neverFilled, setNeverFilled] = useState(!filled);
  if (neverFilled && filled) setNeverFilled(false);
  const likely = useMaybeEpicStore(
    useShallow((state) =>
      neverFilled && laneHostId !== null
        ? likelyLandingChat(state, laneHostId)
        : null,
    ),
    null,
  );
  const [chat, setChat] = useState<typeof likely>(null);
  if (chat === null && likely !== null && visible) setChat(likely);
  return chat === null ? null : (
    <LandingChatLease
      epicId={props.epicId}
      tabId={props.tabId}
      chatId={chat.id}
      hostId={chat.hostId}
      snapshotLoaded={props.snapshotLoaded}
    />
  );
}

function LandingChatLease(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly chatId: string;
  readonly hostId: string;
  readonly snapshotLoaded: boolean;
}) {
  const { chatId, hostId, snapshotLoaded } = props;
  const canvas = useEpicCanvas(props.tabId);
  const landed = !awaitsLanding(canvas.root);
  const landedElsewhere =
    landed &&
    !Object.values(canvas.tilesByInstanceId).some(
      (tile) =>
        tile?.type === "chat" && tile.id === chatId && tile.hostId === hostId,
    );
  const [handedOver, setHandedOver] = useState(false);
  useEffect(() => {
    if (!landed && !snapshotLoaded) return;
    const timer = setTimeout(
      () => setHandedOver(true),
      landed ? LANDING_LEASE_AFTER_PLACEMENT_MS : LEASE_AFTER_SNAPSHOT_MS,
    );
    return () => clearTimeout(timer);
  }, [landed, snapshotLoaded]);
  const setAside = useSetAsideChat(chatId, hostId);
  const hostAway = useChatOwnerPoolState(hostId) === "offline";
  useChatPrewarmSessionHandle(
    props.epicId,
    chatId,
    hostId,
    !handedOver && !landedElsewhere && !setAside && !hostAway,
  );
  return null;
}

function sameKeys(
  left: ReadonlySet<string>,
  right: ReadonlySet<string>,
): boolean {
  return left.size === right.size && [...left].every((key) => right.has(key));
}

function ActiveChatStreamPrewarm(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly snapshotLoaded: boolean;
  readonly openingHostId?: string | null;
}) {
  const visible = usePaneVisible();
  const openingHostId = props.openingHostId ?? null;
  const mobile = useIsMobileViewport();
  const canvas = useEpicCanvas(props.tabId);
  const pendingCreateIds = useEpicCanvasStore(
    (s) => s.pendingCreateArtifactIds,
  );
  const selfDeletedIds = useEpicCanvasStore((s) => s.selfDeletedArtifactIds);
  const refs = useMemo(
    () =>
      selectChatPrewarmRefs(
        canvas,
        mobile || openingHostId !== null,
        pendingCreateIds,
        selfDeletedIds,
      ).filter((ref) => openingHostId === null || ref.hostId === openingHostId),
    [canvas, mobile, openingHostId, pendingCreateIds, selfDeletedIds],
  );
  // A tab can become hidden while its state frame is in flight. Keep leases
  // that already started while visible through that brief handoff; releasing
  // them into the bounded warm pool can evict the transcript before its tile
  // acquires it. Never start a new speculative lease in a hidden pane.
  const selectedKeys = useMemo(
    () =>
      new Set(
        refs.map((ref) => sessionKeyOf([ref.instanceId, ref.hostId, ref.id])),
      ),
    [refs],
  );
  const [selection, setSelection] = useState(() => ({
    selectedKeys,
    startedWhileVisible: visible ? selectedKeys : new Set<string>(),
    visible,
  }));
  if (
    visible !== selection.visible ||
    !sameKeys(selectedKeys, selection.selectedKeys)
  ) {
    // Adjust the remembered leases during this render so React retries before
    // committing children; a hide must never briefly unmount an active lease.
    let startedWhileVisible: Set<string>;
    if (visible) {
      startedWhileVisible = selectedKeys;
    } else {
      startedWhileVisible = new Set(
        [...selection.startedWhileVisible].filter((key) =>
          selectedKeys.has(key),
        ),
      );
    }
    setSelection({ selectedKeys, startedWhileVisible, visible });
  }
  const eligibleRefs = refs.filter((ref) => {
    const key = sessionKeyOf([ref.instanceId, ref.hostId, ref.id]);
    return visible || selection.startedWhileVisible.has(key);
  });
  return eligibleRefs.map((ref) => (
    <ChatStreamPrewarmLease
      key={sessionKeyOf([ref.instanceId, ref.hostId, ref.id])}
      epicId={props.epicId}
      chatId={ref.id}
      hostId={ref.hostId}
      instanceId={ref.instanceId}
      snapshotLoaded={props.snapshotLoaded}
    />
  ));
}

function ChatStreamPrewarmLease(props: {
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
  readonly instanceId: string;
  readonly snapshotLoaded: boolean;
}) {
  const [startedBeforeSnapshot] = useState(() => !props.snapshotLoaded);
  const [handedOff, setHandedOff] = useState(false);
  useEffect(() => {
    if (!startedBeforeSnapshot || handedOff) return;
    return subscribeChatTileSessionAcquired(
      {
        epicId: props.epicId,
        hostId: props.hostId,
        chatId: props.chatId,
        instanceId: props.instanceId,
      },
      () => setHandedOff(true),
    );
  }, [
    props.epicId,
    props.hostId,
    props.chatId,
    props.instanceId,
    startedBeforeSnapshot,
    handedOff,
  ]);
  useEffect(() => {
    if (!props.snapshotLoaded || handedOff || !startedBeforeSnapshot) return;
    const timer = setTimeout(() => setHandedOff(true), LEASE_AFTER_SNAPSHOT_MS);
    return () => clearTimeout(timer);
  }, [props.snapshotLoaded, handedOff, startedBeforeSnapshot]);
  const member = useAdmittedChatOpenMember(props, props.instanceId);
  // A chat set aside reads nothing, prewarm included.
  const setAside = useSetAsideChat(props.chatId, props.hostId);
  // Nor is a host asked that is away: its tile reads the cloud's copy.
  const hostAway = useChatOwnerPoolState(props.hostId) === "offline";
  // The real tile selects the owner-qualified pool binding from placement on,
  // confirmed or not. The speculative shared lease has no owner and must not
  // open first, hydrate or fill its resume cache.
  useChatPrewarmSessionHandle(
    props.epicId,
    props.chatId,
    props.hostId,
    startedBeforeSnapshot &&
      !handedOff &&
      !setAside &&
      !hostAway &&
      member === null &&
      !isOwnerlessReferenceTile(props.instanceId),
  );
  return null;
}

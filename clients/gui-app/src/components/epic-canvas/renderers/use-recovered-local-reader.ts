import { useLayoutEffect, useState } from "react";
import type { ChatServingKey } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { doorStateRefusesForGood } from "@traycer-clients/shared/host-transport/host-door-state";
import { processReleasedHosts } from "@traycer-clients/shared/host-transport/released-sign-on";
import { fleetConfirmsHostAbsent } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { ChatPeerState } from "@/lib/chats/chat-peer-state";
import { subscribeHostBindingSnapshot } from "@/lib/host/runtime";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { hostTransportKeyFor } from "@/lib/host/transport-key";
import {
  chatTileSessionStillServes,
  getChatSessionRegistry,
  ownerStreamVerdict,
  type AcquiredChatSessionBinding,
} from "@/lib/registries/chat-session-registry";
import {
  readChatOpenExpectation,
  subscribeChatOpenExpectations,
} from "@/lib/chats/chat-open-expectations";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";
import { currentViewerGeneration } from "@/stores/auth/viewer-generation";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import {
  hostDoorStateFor,
  useHostDoorStateStore,
} from "@/stores/host/host-door-state-store";
import { connectionChatAccessVerdict } from "@/stores/chats/chat-session-store";
import { taskRefusesAccess } from "@/stores/epics/open-epic/task-access";

interface Candidate {
  tile: string;
  owner: string;
  host: HostRuntimeBinding<HostRpcRegistry>;
  task: OpenEpicStoreHandle;
  deadline: number;
  binding: AcquiredChatSessionBinding;
}
interface Reader extends Candidate {
  current: () => boolean;
  listen: (retire: () => void) => () => void;
}

function canKeepReader(route: {
  parked: boolean;
  dropHeld: boolean;
  peer: ChatPeerState;
}) {
  return !route.parked && !route.dropHeld && route.peer === "holding";
}

// The authority keeps an old editor deadline for other windows. Remember
// only a primary this tile actually selected while that deadline was live.
// An expired or interrupted reader cannot qualify itself from a later answer.
export function useRecoveredLocalReader(
  chat: ChatServingKey,
  tile: string,
  owner: string | undefined,
  route: { parked: boolean; dropHeld: boolean; peer: ChatPeerState },
) {
  const host = useHostBinding();
  const eligible = canKeepReader(route);
  const task = useMaybeOpenEpicHandle();
  const { hostId, epicId, chatId } = chat;
  const deadline = useSelectionAuthorityStore(
    (s) => s.editorRecoveries.findLast((x) => x.hostId === hostId)?.deadline,
  );
  const [record, setRecord] = useState<Reader | number | null>(null);
  const reader = typeof record === "object" ? record : null;
  const matches =
    reader !== null &&
    eligible &&
    reader.current() &&
    reader.binding.handle.epicId === epicId &&
    reader.binding.handle.chatId === chatId &&
    reader.binding.servingHostId === hostId &&
    reader.tile === tile &&
    reader.owner === owner &&
    reader.host === host &&
    reader.task === task;
  useLayoutEffect(() => {
    if (!reader) return;
    const invalidate = () =>
      setRecord((previous) =>
        previous === reader ? reader.deadline : previous,
      );
    const stop = reader.listen(invalidate);
    if (!reader.current()) invalidate();
    return stop;
  }, [reader]);

  function remember(binding: AcquiredChatSessionBinding | null) {
    if (reader && (!matches || reader.binding !== binding))
      setRecord(reader.deadline);
    if (
      !eligible ||
      !host ||
      !owner ||
      !task ||
      !binding ||
      deadline === undefined ||
      deadline === record ||
      reader?.deadline === deadline ||
      Date.now() >= deadline
    )
      return;
    const candidate = observeReader(chat, {
      tile,
      owner,
      host,
      task,
      binding,
      deadline,
    });
    if (candidate) setRecord(candidate);
  }
  return { continued: matches && deadline === undefined, remember };
}

function observeReader(
  chat: ChatServingKey,
  candidate: Candidate,
): Reader | null {
  const { task, host, deadline, owner, binding } = candidate;
  const { chatId, hostId, epicId } = chat;
  const { directory } = host;
  if (binding.servingHostId !== hostId || binding.address !== chatId)
    return null;
  const { handle } = binding;
  if (task.epicId !== epicId || task.userId !== handle.userId) return null;
  const { connectionEpoch } = handle.store.getState();
  const viewer = currentViewerGeneration();
  // A snapshot may arrive on a draining socket after the new process
  // has already appeared. Reject a write older than this endpoint even
  // before we have a reader to observe subsequent sequence changes.
  const written = handle.primarySend?.writtenAt;
  const since = directory.localEndpointSince;
  if (typeof written === "number" && since !== undefined && written <= since)
    return null;
  const endpoint = directory.localEndpointSequence;
  const principal = directory.getLocalEntry()?.owner;
  const instance = processReleasedHosts.currentInstance(hostId);
  const { projectionScope } = useSelectionAuthorityStore.getState();
  const registry = getChatSessionRegistry();
  const authorityCurrent = () => {
    const authority = useSelectionAuthorityStore.getState();
    const membership = authority.fleetMembership;
    return (
      authority.attached &&
      authority.projectionScope === projectionScope &&
      authority.targetHostId === hostId &&
      (membership?.accountId === undefined ||
        membership.accountId === handle.userId) &&
      !membership?.localContinuityBlocked &&
      !fleetConfirmsHostAbsent(membership, hostId) &&
      authority.leases.some(
        (l) => l.hostId === hostId && l.status === "ready",
      ) &&
      (authority.editorRecoveries.some(
        (item) => item.hostId === hostId && item.deadline === deadline,
      ) ||
        Date.now() >= deadline)
    );
  };
  const processCurrent = () =>
    endpoint > 0 &&
    directory.localEndpointSequence === endpoint &&
    processReleasedHosts.isCurrent(instance);
  const endpointCurrent = () => {
    const local = directory.getLocalEntry();
    const row = directory.findById(hostId);
    return (
      directory.hasFailedDiscovery() &&
      directory.getLocalHostId() === hostId &&
      local?.hostId === hostId &&
      row?.kind === "local" &&
      row.websocketUrl === local.websocketUrl &&
      row.transportDialability === "dialable" &&
      hostTransportKeyFor(row, false) !== null &&
      processCurrent() &&
      principal?.id === local.owner?.id &&
      principal?.kind === local.owner?.kind
    );
  };
  const accessCurrent = () => {
    const door = hostDoorStateFor(hostId);
    const auth = useAuthStore.getState();
    return (
      (!door || !doorStateRefusesForGood(door.kind)) &&
      viewer === currentViewerGeneration() &&
      signedInUserId(auth) === handle.userId &&
      auth.profile?.userId === handle.userId &&
      getOpenEpicRegistry().peek(epicId) === task &&
      !taskRefusesAccess(task.store.getState()) &&
      !task.store.getState().evictedChatIds.has(chatId)
    );
  };
  const streamCurrent = () => {
    const state = handle.store.getState();
    return (
      handle.epicId === epicId &&
      handle.chatId === chatId &&
      handle.servingHostId === hostId &&
      connectionEpoch === state.connectionEpoch &&
      !state.poolChatIdentityMismatch &&
      ownerStreamVerdict(state, owner) === "snapshot" &&
      connectionChatAccessVerdict(state).kind === "allowed"
    );
  };
  const bindingCurrent = () => {
    const expectation = readChatOpenExpectation(chat);
    return (
      registry.peekScopeKey(epicId, chatId, hostId) === binding.scopeKey &&
      (!expectation || expectation.expected.ownerUserId === owner) &&
      chatTileSessionStillServes({
        epicId,
        hostId,
        address: chatId,
        handle,
        expectationToken: expectation?.token ?? null,
      })
    );
  };
  const current = () =>
    authorityCurrent() &&
    endpointCurrent() &&
    accessCurrent() &&
    streamCurrent() &&
    bindingCurrent();
  if (!current()) return null;
  return {
    ...candidate,
    current,
    listen(retire) {
      // Check each source at delivery, even when React batches a loss and
      // return into one render. Chat updates never need a directory scan.
      const requireCurrent = (valid: () => boolean) => () => {
        if (!valid()) retire();
      };
      const sub = directory.onChange(requireCurrent(endpointCurrent));
      const stops = [
        handle.store.subscribe(requireCurrent(streamCurrent)),
        task.store.subscribe(requireCurrent(accessCurrent)),
        registry.subscribe(requireCurrent(bindingCurrent)),
        getOpenEpicRegistry().subscribe(requireCurrent(accessCurrent)),
        subscribeHostBindingSnapshot(retire),
        useAuthStore.subscribe(requireCurrent(accessCurrent)),
        useHostDoorStateStore.subscribe(requireCurrent(accessCurrent)),
        useSelectionAuthorityStore.subscribe(requireCurrent(authorityCurrent)),
        subscribeChatOpenExpectations(requireCurrent(bindingCurrent)),
        processReleasedHosts.subscribeInstanceChange(
          hostId,
          requireCurrent(processCurrent),
        ),
      ];
      return () => {
        sub.dispose();
        for (const stop of stops) stop();
      };
    },
  };
}

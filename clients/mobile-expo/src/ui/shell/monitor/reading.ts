import { useEffect, useMemo, useRef, useState } from "react";
import { ResourcesStreamClient } from "@traycer-clients/shared/host-transport/resources-stream-client";
import {
  EMPTY_GLOBAL_RESOURCE_PROJECTION,
  resourcesRegistry,
  useGlobalResourceProjection,
  useGlobalResourcesScopeSupport,
  type GlobalResourceProjection,
} from "@/stores/resources/resources-registry";
import { createResourcesStore } from "@/stores/resources/resources-store";
import type { ComputerClient } from "../../../client";
import { openTaskNow } from "../../../live/directory/task";
import { useScreenActive } from "../stack";
import { chatKey } from "./model";

type Remote = NonNullable<ComputerClient["remote"]>;

/**
 * What the computer uses now, streamed only while the calling screen is in
 * front. Coming back to it shows the last reading until the next one.
 */
export function useReading({ streamClient, hostId }: Remote) {
  const active = useScreenActive();
  useEffect(() => {
    if (!active) return;
    resourcesRegistry.acquireGlobal(streamClient, hostId, () =>
      createResourcesStore({
        scope: { kind: "global" },
        streamClientFactory: (scope, callbacks) =>
          new ResourcesStreamClient({
            wsStreamClient: streamClient,
            scope,
            callbacks,
          }),
      }),
    );
    const slowDown = resourcesRegistry.holdInteractiveGlobalDemand();
    return () => {
      slowDown();
      resourcesRegistry.releaseGlobal();
    };
  }, [active, streamClient, hostId]);
  const live = useGlobalResourceProjection();
  const unsupported = useGlobalResourcesScopeSupport(hostId) === "unsupported";
  const [last, setLast] = useState(EMPTY_GLOBAL_RESOURCE_PROJECTION);
  if (live !== last && live.sampledAt !== null && live.hostId === hostId)
    setLast(live);
  return { reading: last, unsupported };
}

const NO_CHATS: ReadonlyMap<string, string> = new Map();

/** The titles of the chats a reading names only by id. */
export function useChatTitles(
  computer: ComputerClient,
  reading: GlobalResourceProjection,
) {
  const [titles, setTitles] = useState(NO_CHATS);
  const asked = useRef(new Set<string>());
  const wanted = useMemo(
    () =>
      reading.owners.flatMap(({ owner, managedCommand }) => {
        const chatId =
          owner.kind === "chat"
            ? owner.ownerId
            : managedCommand?.createdByAgentId;
        return chatId ? [{ taskId: owner.epicId, chatId }] : [];
      }),
    [reading.owners],
  );
  useEffect(() => {
    const tasks = new Set<string>();
    for (const { taskId, chatId } of wanted) {
      const key = chatKey(taskId, chatId);
      const held = openTaskNow(computer, taskId)?.rows;
      if (asked.current.has(key) || held?.some(({ id }) => id === chatId))
        continue;
      asked.current.add(key);
      tasks.add(taskId);
    }
    for (const taskId of tasks)
      computer.chats(taskId).then(
        (chats) =>
          setTitles((old) => {
            const next = new Map(old);
            for (const chat of chats)
              next.set(chatKey(taskId, chat.id), chat.title);
            return next;
          }),
        // The next chat that starts there asks again.
        () => undefined,
      );
  }, [computer, wanted]);
  // A task open elsewhere in the app keeps its own titles current.
  return useMemo(() => {
    const known = new Map(titles);
    for (const taskId of new Set(wanted.map((chat) => chat.taskId)))
      for (const { id, title } of openTaskNow(computer, taskId)?.rows ?? [])
        if (title.trim()) known.set(chatKey(taskId, id), title);
    return known;
  }, [computer, titles, wanted]);
}

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { approvalDisplay } from "@traycer/protocol/host/agent/gui/agent-runtime-accumulator";
import { fileEditPathSummary } from "@traycer/protocol/host/agent/gui/approval-text";
import { shownPath } from "@traycer/protocol/host/agent/gui/path-display";
import type { ChatRequest } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  KIND_NOUN,
  type OpenRequestEntry,
} from "@/components/chat/open-requests-text";
import type { ChildRequestChat } from "@/components/chat/use-open-chat-requests";
import type { PermissionSubject } from "@/components/chat/segments/request-card-text";
import {
  censusOf,
  classifiableChat,
  classifyTaskChat,
} from "@/lib/bots-in-tasks/classify-task-chat";
import { displayTitle } from "@/lib/display-title";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import type { ChatsSlice } from "@/stores/epics/open-epic/types";
import type { ComputerClient, Thread } from "../../../../client";
import { openTask } from "../../../../live/directory/task";
import { useTranscript } from "../context";
import { useChatState, useSession } from "./session";

type PermissionRequest = Extract<ChatRequest, { kind: "permission" }>;

/** A permission a worker waits on, with the worker's own open session. */
interface WorkerRequest {
  readonly request: PermissionRequest;
  readonly chat: ChildRequestChat;
  readonly computer: ComputerClient;
  readonly thread: Thread;
}

/** One thing that waits on the person, from this chat or a worker below it. */
export interface OpenRequest extends OpenRequestEntry {
  readonly child: WorkerRequest | null;
}

const noRequests: readonly ChatRequest[] = [];
const noWorkerRequests: readonly WorkerRequest[] = [];
const never = () => () => undefined;

/** The workers under a chat, at any depth, that `asking` names. */
export function workersAsking(
  chats: ChatsSlice,
  rootId: string,
  asking: ReadonlyMap<string, unknown>,
): readonly ChildRequestChat[] {
  const census = censusOf({ chatIds: chats.allIds, uncheckedChatIds: [] });
  const seen = new Set([rootId]);
  const found: ChildRequestChat[] = [];
  let parents = new Set([rootId]);
  while (parents.size > 0) {
    const next = new Set<string>();
    for (const id of chats.allIds) {
      if (seen.has(id) || !Object.hasOwn(chats.byId, id)) continue;
      const chat = chats.byId[id];
      if (chat.parentId === null || !parents.has(chat.parentId)) continue;
      if (classifyTaskChat(classifiableChat(chat), census) !== "agent")
        continue;
      seen.add(id);
      next.add(id);
      if (chat.hostId !== null && asking.has(id))
        found.push({
          id,
          hostId: chat.hostId,
          name: displayTitle(chat.title, "agent"),
        });
    }
    parents = next;
  }
  return found;
}

function useWorkersAsking(): readonly ChildRequestChat[] {
  const { computer, taskId, chat } = useTranscript();
  const task = useMemo(
    () => (computer.remote === null ? null : openTask(computer, taskId)),
    [computer, taskId],
  );
  const key = useSyncExternalStore(task?.subscribe ?? never, () => {
    const live = task?.get();
    return live === undefined || live.needsYou.size === 0
      ? "[]"
      : JSON.stringify(
          workersAsking(live.census.chats, chat.id, live.needsYou),
        );
  });
  return useMemo((): readonly ChildRequestChat[] => JSON.parse(key), [key]);
}

const permissions = (state: ChatSessionState): readonly PermissionRequest[] =>
  state.pendingRequests.flatMap((request) =>
    request.kind === "permission" && request.settlement === null
      ? [request]
      : [],
  );

/** Holds each asking worker's session open while its requests are shown. */
function useWorkerRequests(): readonly WorkerRequest[] {
  const { computer, taskId } = useTranscript();
  const workers = useWorkersAsking();
  const [requests, setRequests] = useState(noWorkerRequests);
  useEffect(() => {
    const { remote } = computer;
    if (workers.length === 0 || remote === null || remote.signal.aborted)
      return;
    const byWorker = new Map<string, readonly WorkerRequest[]>();
    const stops: (() => void)[] = [];
    let held = true;
    const hold = (chat: ChildRequestChat, place: ComputerClient) => {
      const thread = place.open(taskId, chat.id);
      const { store } = thread.session;
      const read = (state: ChatSessionState) => {
        byWorker.set(
          chat.id,
          permissions(state).map((request) => ({
            request,
            chat,
            computer: place,
            thread,
          })),
        );
        setRequests(
          workers.flatMap(({ id }) => byWorker.get(id) ?? noWorkerRequests),
        );
      };
      const stop = store.subscribe((state, before) => {
        if (state.pendingRequests !== before.pendingRequests) read(state);
      });
      stops.push(() => {
        stop();
        thread.close();
      });
      read(store.getState());
    };
    for (const chat of workers) {
      if (chat.hostId === remote.hostId) hold(chat, computer);
      else
        computer
          .borrow?.(chat.hostId)
          .then(({ computer: place, release }) => {
            if (!held) {
              release();
              return;
            }
            hold(chat, place);
            stops.push(release);
          })
          .catch(() => undefined);
    }
    return () => {
      held = false;
      for (const stop of stops) stop();
      setRequests(noWorkerRequests);
    };
  }, [computer, taskId, workers]);
  return requests;
}

/** Everything open in this chat, then its workers' permissions. */
export function useOpenRequests(): readonly OpenRequest[] {
  const own = useChatState(
    useSession(),
    (state) => state.pendingRequests,
    noRequests,
  );
  const below = useWorkerRequests();
  return useMemo(
    () => [
      ...own
        .filter((request) => request.settlement === null)
        .map((request) => ({ request, childName: null, child: null })),
      ...below.map((child) => ({
        request: child.request,
        childName: child.chat.name,
        child,
      })),
    ],
    [below, own],
  );
}

/** What a request asks, in one line. */
export function requestTitle(
  request: ChatRequest,
  roots: readonly string[],
): string {
  switch (request.kind) {
    case "input":
      return (
        request.payload.title ??
        request.payload.fields.at(0)?.label ??
        KIND_NOUN.input.label
      );
    case "permission": {
      const { approval } = request.payload;
      if (approval.kind === "fileEdit")
        return fileEditPathSummary(
          approval.card.operation,
          approval.card.paths.map((path) => shownPath(path, roots)),
        );
      const { toolName, description, input } = approval.card;
      return (
        approvalDisplay(toolName, description, input).description || toolName
      );
    }
    case "secret":
      return request.payload.name;
  }
}

/** What a worker's request is for, which no row of this chat has recorded. */
export function requestSubject(request: PermissionRequest): PermissionSubject {
  const { approval } = request.payload;
  if (approval.kind === "fileEdit")
    return {
      kind: "fileEdit",
      paths: approval.card.paths,
      operation: approval.card.operation,
    };
  const { toolName, description, input } = approval.card;
  return {
    kind: "tool",
    segment: {
      id: request.blockId,
      kind: "approval",
      toolName,
      ...approvalDisplay(toolName, description, input),
      decision: null,
    },
  };
}

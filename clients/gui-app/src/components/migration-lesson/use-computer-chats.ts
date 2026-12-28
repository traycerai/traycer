import { isTransientHostRpcFailure } from "@traycer-clients/shared/host-transport/host-messenger";
import type { ChatDuringMigration } from "@traycer/protocol/host/epic/chats-during-migration";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import {
  useCloudChatHasCloudAuthorization,
  useCloudChatViewerId,
} from "@/hooks/chats/use-cloud-chat-queries";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useEpicStore } from "@/hooks/use-epic-store";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";

const METHOD = "epic.listChatsDuringMigration";
const NO_CHATS: readonly ChatDuringMigration[] = [];

/** What the task's computer said of the person's own chats in one wait. */
export interface ComputerChats {
  /** Names the last request. Only its own answer can count. */
  readonly request: string | null;
  /** Goes up with each Retry. */
  readonly tries: number;
  /** How many reads of the server's list had failed by the last request. */
  readonly failures: number;
  /** The last good answer, kept while the next one is on its way. */
  readonly chats: readonly ChatDuringMigration[];
}

export const NOTHING_SAID: ComputerChats = {
  request: null,
  tries: 0,
  failures: 0,
  chats: NO_CHATS,
};

/**
 * The person's own chats as the task's computer has them, with those the server
 * does not know. It is asked once for each connection and each try, and while it
 * has not answered the last request, only the names of the answer before stay.
 *
 * A failed read of the server's `list` can mean that access was refused. So it
 * takes these names away too, and the computer is asked anew: it looks at the
 * access before it answers.
 */
export function useComputerChats(
  held: ComputerChats,
  now: Pick<ComputerChats, "tries" | "failures">,
  mayAsk: boolean,
): ComputerChats & {
  /** Whether `chats` answer the last request, so that their roles count. */
  readonly isAnswered: boolean;
} {
  const { tries, failures } = now;
  const { epicId } = useOpenEpicHandle();
  const session = useEpicStore((state) => state.ingestFenceIdentity);
  const connection = useEpicStore((state) => state.statusCycle);
  const personId = useCloudChatViewerId();
  const mayUseCloud = useCloudChatHasCloudAuthorization();
  const canAnswer = useHostSupportsMethod(useEpicSessionHostId(), METHOD);
  const mayStay = held.failures === failures;
  const lastRequest = mayStay && held.tries === tries ? held.request : null;
  const request = mayAsk
    ? JSON.stringify([personId, session, connection, tries, failures])
    : lastRequest;
  const answer = useHostQuery<HostRpcRegistry, typeof METHOD>({
    client: useEpicSessionHostClient(),
    method: METHOD,
    params: { epicId },
    cacheKeyIdentity: [request],
    options: {
      enabled: mayAsk && mayUseCloud && canAnswer && personId !== "",
      staleTime: Infinity,
      retry: (_failureCount, error) => isTransientHostRpcFailure(error),
    },
  });
  const said =
    answer.isSuccess &&
    answer.data.kind === "chats" &&
    answer.data.epicId === epicId &&
    answer.data.ownerUserId === personId
      ? answer.data.chats
      : null;
  const before = answer.isPending && mayStay ? held.chats : NO_CHATS;
  return {
    request,
    tries,
    failures,
    chats: mayUseCloud ? (said ?? before) : NO_CHATS,
    isAnswered: mayUseCloud && said !== null,
  };
}

import type {
  ChatDuringMigration,
  ListChatsDuringMigrationResponse,
} from "@traycer/protocol/host/epic/chats-during-migration";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import {
  useCloudChatHasCloudAuthorization,
  useCloudChatViewerId,
} from "@/hooks/chats/use-cloud-chat-queries";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { useEpicStore } from "@/hooks/use-epic-store";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";

const METHOD = "epic.listChatsDuringMigration";
const NO_CHATS: readonly ChatDuringMigration[] = [];

/** What the task's computer said of the person's own chats in one wait. */
export interface ComputerChats {
  /** Goes up with each Retry. */
  readonly tries: number;
  /** How many reads of the server's list had failed by the last request. */
  readonly failures: number;
  /** The last good answer, kept while the next one is on its way. */
  readonly chats: readonly ChatDuringMigration[];
}

export const NOTHING_SAID: ComputerChats = {
  tries: 0,
  failures: 0,
  chats: NO_CHATS,
};

/**
 * The person's own chats as the task's computer has them, with those the server
 * does not know. It is asked once for each connection and each try, and while it
 * has not answered the last request, only the names of the answer before stay.
 * That is so too from the moment the connection is lost.
 *
 * A failed read of the server's `list` can mean that access was refused. So it
 * takes these names away too, and the computer is asked anew: it looks at the
 * access before it answers.
 */
export function useComputerChats(
  held: ComputerChats,
  now: Pick<ComputerChats, "tries" | "failures"> & {
    readonly mayAsk: boolean;
    /** Not without a wait, nor while the connection is lost. */
    readonly mayCount: boolean;
  },
): ComputerChats & {
  /** Whether `chats` answer the last request, so that their roles count. */
  readonly isAnswered: boolean;
  /** The computer cannot be asked for them, or its last answer has none. */
  readonly namesNone: boolean;
} {
  const { tries, failures, mayAsk, mayCount } = now;
  const { epicId } = useOpenEpicHandle();
  const session = useEpicStore((state) => state.ingestFenceIdentity);
  const connection = useEpicStore((state) => state.statusCycle);
  const personId = useCloudChatViewerId();
  const canAnswer = useHostMethodSupport(useEpicSessionHostId(), METHOD);
  const mayShow = useCloudChatHasCloudAuthorization() && canAnswer !== false;
  const mayStay = held.failures === failures;
  const request = mayCount
    ? JSON.stringify([personId, session, connection, tries, failures])
    : null;
  const answer = useHostQuery<HostRpcRegistry, typeof METHOD>({
    client: useEpicSessionHostClient(),
    method: METHOD,
    params: { epicId },
    cacheKeyIdentity: [request],
    options: {
      enabled: mayAsk && mayShow && canAnswer === true && personId !== "",
      staleTime: Infinity,
      retry: false,
      retryOnMount: false,
    },
  });
  const said = answer.isSuccess
    ? ownChats(answer.data, epicId, personId)
    : null;
  const before = answer.isPending && mayStay ? held.chats : NO_CHATS;
  return {
    tries,
    failures,
    chats: mayShow ? (said ?? before) : NO_CHATS,
    isAnswered: mayShow && said !== null,
    namesNone:
      canAnswer === false ||
      answer.isError ||
      (answer.isSuccess && said === null),
  };
}

/** The chats of an answer, `null` for one without, or about somebody else. */
function ownChats(
  answer: ListChatsDuringMigrationResponse,
  epicId: string,
  personId: string,
): readonly ChatDuringMigration[] | null {
  return answer.kind === "chats" &&
    answer.epicId === epicId &&
    answer.ownerUserId === personId
    ? answer.chats
    : null;
}

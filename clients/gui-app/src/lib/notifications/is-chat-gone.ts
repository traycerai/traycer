import type { QueryClient } from "@tanstack/react-query";
import { v4 as uuidv4 } from "uuid";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host";
import { resolvePoolTierHostClient } from "@/lib/host/binding-host-client";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";

const METHOD = "epic.getChatTitle";

/** The longest a press on a notice waits to learn whether its chat is gone. */
export const CHAT_GONE_WAIT_MS = 2_000;

/**
 * Whether the signed-in person can no longer open the chat, asked of Traycer
 * cloud now: it was deleted, or they lost access to it. `false` when the cloud
 * does not say so within `waitMs`, a refusal included, so a
 * chat is only ever called gone on its word. Each press reads under its own
 * key: an answer from before it proves nothing.
 */
export async function isChatGone(input: {
  readonly queryClient: QueryClient;
  readonly client: HostClient<HostRpcRegistry>;
  readonly epicId: string;
  readonly chatId: string;
  readonly waitMs: number;
}): Promise<boolean> {
  const { queryClient } = input;
  const cloud = resolvePoolTierHostClient(input.client);
  const params = { taskId: input.epicId, chatId: input.chatId };
  const queryKey = [
    ...hostQueryKeys.scope(cloud.getActiveHostId()),
    "operation",
    "notice-chat",
    uuidv4(),
    METHOD,
    params,
  ];
  // Cancelling the read rejects it here and aborts its request.
  const limit = setTimeout(
    () => void queryClient.cancelQueries({ queryKey }),
    input.waitMs,
  );
  try {
    const { chat } = await queryClient.fetchQuery({
      queryKey,
      queryFn: ({ signal }) => {
        cloudVerdictPreflight(METHOD)();
        return cloud.requestWithSignal(METHOD, params, signal);
      },
      networkMode: "always",
      retry: false,
      staleTime: 0,
      gcTime: 0,
    });
    return chat === null;
  } catch {
    return false;
  } finally {
    clearTimeout(limit);
  }
}

import { useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { readProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { useRoutedStreamClient } from "@/hooks/host/use-pool-tier";
import { ChatServingWitnessContext } from "@/lib/chats/chat-serving-witness";
import { PoolChatServingWitness } from "@/lib/chats/pool-chat-serving-witness";
import { useSurfaceHostStreamBinding } from "@/hooks/host/use-surface-host-stream-binding";
import { useStreamMethodSupportFor } from "@/lib/host/stream-runtime-context";
import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * Publishes the chat serving witness for every chat tile below it: the
 * server's per-chat state, read over the pool's `chat.serving.subscribe`.
 *
 * None in a build with no pool, and none once the pool's handshake says it
 * does not serve the stream: every chat is then served by its own host, as
 * before the witness existed.
 */
export function ChatServingWitnessProvider(props: {
  readonly children: ReactNode;
}) {
  const [witness] = useState(() => new PoolChatServingWitness());
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const binding = useSurfaceHostStreamBinding(null);
  const streamClient = useRoutedStreamClient(
    "chat.serving.subscribe",
    binding?.hostId ?? null,
    binding?.wsStreamClient ?? null,
    { userId, computerScope: "app-serving-peer" },
  ).client;
  const hasPool = readProcessHostRpcTierPlan().pool !== null;
  const poolStreamClient = hasPool ? streamClient : null;
  const support = useStreamMethodSupportFor(
    poolStreamClient,
    "chat.serving.subscribe",
  );
  // Before paint: the commit that brings in another account must not paint a
  // chat with the previous account's verdict.
  useLayoutEffect(() => {
    witness.setStreamClient(poolStreamClient, userId);
  }, [witness, poolStreamClient, userId]);
  useEffect(() => () => witness.dispose(), [witness]);
  const provided = hasPool && support !== "unsupported" ? witness : null;
  return (
    <ChatServingWitnessContext value={provided}>
      {props.children}
    </ChatServingWitnessContext>
  );
}

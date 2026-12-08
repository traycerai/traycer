import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { use, useEffect } from "react";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import type { ChatServing } from "@traycer/protocol/host/chat-serving/index";
import { ChatServingWitnessContext } from "@/lib/chats/chat-serving-witness";
import type { RetainingChatServingWitness } from "@/lib/chats/pool-chat-serving-witness";
import { useAuthStore } from "@/stores/auth/auth-store";
import { ChatServingWitnessProvider } from "@/providers/chat-serving-witness-provider";

const poolClient = vi.hoisted<{ value: FakeStreamClient | null }>(() => ({
  value: null,
}));

vi.mock(
  "@traycer-clients/shared/host-client/host-rpc-routing",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/host-rpc-routing")
      >();
    const plan = actual.createHostRpcTierPlan(
      (
        await import("@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures")
      ).poolEntry,
    );
    return { ...actual, readProcessHostRpcTierPlan: () => plan };
  },
);
vi.mock("@/hooks/host/use-pool-tier", () => ({
  useRoutedStreamClient: () => ({ client: poolClient.value, peerHostId: null }),
}));
vi.mock("@/hooks/host/use-surface-host-stream-binding", () => ({
  useSurfaceHostStreamBinding: () => null,
}));
vi.mock("@/lib/host/stream-runtime-context", () => ({
  useStreamMethodSupportFor: () => "supported",
}));

const CHAT = { hostId: "host-a", epicId: "epic-1", chatId: "chat-1" };
const LIVE: ChatServing = {
  ownerHostId: CHAT.hostId,
  state: "live",
  catchingUp: null,
};

function signInAs(userId: string): void {
  act(() => {
    useAuthStore.setState({
      status: "signed-in",
      profile: { userId, userName: userId, email: `${userId}@example.com` },
      contextMetadata: { userId, username: userId },
      subscriptionStatus: "FREE",
    });
  });
}

describe("ChatServingWitnessProvider", () => {
  beforeEach(() => {
    poolClient.value = new FakeStreamClient(true);
    useAuthStore.setState(useAuthStore.getInitialState(), true);
  });
  afterEach(() => {
    cleanup();
    useAuthStore.setState(useAuthStore.getInitialState(), true);
  });

  it("drops the verdicts heard for the previous account when the signed-in account changes", () => {
    signInAs("user-1");
    const seen: { witness: RetainingChatServingWitness | null } = {
      witness: null,
    };
    function Consumer() {
      const provided = use(ChatServingWitnessContext);
      useEffect(() => {
        seen.witness = provided;
        return provided?.retain(CHAT);
      }, [provided]);
      return null;
    }
    render(
      <ChatServingWitnessProvider>
        <Consumer />
      </ChatServingWitnessProvider>,
    );
    act(() => {
      poolClient.value?.sessions[0]?.emit(
        { kind: "serving", hasBinaryPayload: false, serving: LIVE },
        null,
      );
    });
    expect(seen.witness?.verdictFor(CHAT)).toBe("live");

    signInAs("user-2");

    expect(seen.witness?.verdictFor(CHAT)).toBe("unknown");
    expect(seen.witness?.servingFor(CHAT)).toBeNull();
  });
});

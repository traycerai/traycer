const hostDirectoryMock = vi.hoisted(() => ({
  findById: (hostId: string) => ({
    hostId,
    label: hostId,
    kind: "remote" as const,
    websocketUrl: `wss://${hostId}.example/stream`,
    version: "1.0.0",
    transportDialability: "dialable" as const,
  }),
  onChange: () => ({ dispose: () => undefined }),
}));

vi.mock("@/lib/host", () => ({
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
  useHostDirectory: () => hostDirectoryMock,
  useHostBinding: () => null,
}));

vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});

vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "host-a",
  useDerivedEffectiveHostId: () => "host-a",
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));

import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useCommGraphAgents } from "@/components/epic-canvas/comm-graph/use-comm-graph-agents";
import { TestEpicSessionWrapper } from "@/components/epic-canvas/__tests__/test-epic-session";
import {
  createEpicSessionTestHarness,
  type EpicHarnessSeed,
} from "@/components/epic-canvas/__tests__/test-epic-session-harness";
import { createAppQueryClient } from "@/lib/query-client";
import { listedChatRecord } from "@/stores/epics/open-epic/test-support/lane-session-fixture";

const EPIC_ID = "epic-comm-graph-agents";
const ORCHESTRATOR_CHAT_ID = "chat-orchestrator";
const BARE_CHAT_ID = "chat-bare";
const HOST_A = "host-a";

const harness = createEpicSessionTestHarness(EPIC_ID);

const SEED: EpicHarnessSeed = {
  title: "Epic",
  artifactRecords: [],
  chats: [
    listedChatRecord({
      chatId: ORCHESTRATOR_CHAT_ID,
      title: "Orchestrator",
      parentChatId: null,
      ownerUserId: "user-1",
      originHostId: HOST_A,
      docResident: true,
    }),
    listedChatRecord({
      chatId: BARE_CHAT_ID,
      title: "Fresh",
      parentChatId: null,
      ownerUserId: "user-1",
      originHostId: HOST_A,
      docResident: true,
    }),
  ],
};

function wrapper(props: { readonly children: ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>
      <TestEpicSessionWrapper epicId={EPIC_ID}>
        {props.children}
      </TestEpicSessionWrapper>
    </QueryClientProvider>
  );
}

let queryClient = createAppQueryClient();

beforeEach(() => {
  queryClient = createAppQueryClient();
  harness.install(SEED, "owner");
});

afterEach(() => {
  harness.teardown();
  cleanup();
});

/**
 * The office draws a harness logo on every desk and names the model on hover,
 * so both have to reach the canvas as facts about the AGENT. A chat's
 * persisted run settings are flattened into that one shape here.
 */
describe("useCommGraphAgents harness and model", () => {
  it("leaves both unresolved for a chat with no run settings", async () => {
    const { result } = renderHook(() => useCommGraphAgents(false), { wrapper });

    await waitFor(() => {
      expect(result.current.nodes.length).toBe(2);
    });
    const bare = result.current.nodes.find((node) => node.id === BARE_CHAT_ID);
    // Not guessed at from a default: a chat that has never been configured has
    // no harness, and the floor draws no logo rather than the wrong one.
    expect(bare?.harnessId).toBeNull();
    expect(bare?.model).toBeNull();
  });
});

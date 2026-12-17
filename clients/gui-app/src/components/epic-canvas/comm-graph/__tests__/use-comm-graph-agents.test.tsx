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

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import * as Y from "yjs";
import { useCommGraphAgents } from "@/components/epic-canvas/comm-graph/use-comm-graph-agents";
import { TestEpicSessionWrapper } from "@/components/epic-canvas/__tests__/test-epic-session";
import { createEpicSessionTestHarness } from "@/components/epic-canvas/__tests__/test-epic-session-harness";
import { createAppQueryClient } from "@/lib/query-client";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { chatListRow } from "@/lib/registries/test-support/record-list-rows";

const EPIC_ID = "epic-comm-graph-agents";
const SETTLED_CHAT_ID = "chat-settled";
const BARE_CHAT_ID = "chat-bare";
const HOST_A = "host-a";

const harness = createEpicSessionTestHarness(EPIC_ID);

function seedDoc(doc: Y.Doc): void {
  const epic = doc.getMap("epic");
  const chats = new Y.Map<unknown>();

  // A chat that has been given run settings carries a harness and a model.
  const settled = new Y.Map<unknown>();
  settled.set("id", SETTLED_CHAT_ID);
  settled.set("title", "Orchestrator");
  settled.set("parentId", null);
  settled.set("createdAt", 1);
  settled.set("updatedAt", 1);
  settled.set("hostId", HOST_A);
  const settings = new Y.Map<unknown>();
  settings.set("harnessId", "claude");
  settings.set("model", "opus");
  settings.set("permissionMode", "full_access");
  settings.set("reasoningEffort", null);
  settings.set("agentMode", "regular");
  settled.set("settings", settings);
  settled.set("messages", new Y.Array<unknown>());
  chats.set(SETTLED_CHAT_ID, settled);

  // One that has not: both fields stay unresolved rather than being guessed.
  const bare = new Y.Map<unknown>();
  bare.set("id", BARE_CHAT_ID);
  bare.set("title", "Fresh");
  bare.set("parentId", null);
  bare.set("createdAt", 2);
  bare.set("updatedAt", 2);
  bare.set("hostId", HOST_A);
  bare.set("messages", new Y.Array<unknown>());
  chats.set(BARE_CHAT_ID, bare);

  epic.set("title", "Epic");
  epic.set("artifacts", new Y.Map<unknown>());
  epic.set("chats", chats);
}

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
  harness.install(seedDoc, "owner");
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
  it("reads a chat's harness and model out of its run settings", async () => {
    const { result } = renderHook(() => useCommGraphAgents(false), { wrapper });

    await waitFor(() => {
      expect(result.current.nodes.length).toBe(2);
    });
    const settled = result.current.nodes.find(
      (node) => node.id === SETTLED_CHAT_ID,
    );
    expect(settled?.harnessId).toBe("claude");
    expect(settled?.model).toBe("opus");
  });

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

  it("leaves the document's model unknown once the chat's list row names another harness", async () => {
    const { result } = renderHook(() => useCommGraphAgents(false), { wrapper });
    await waitFor(() => {
      expect(
        result.current.nodes.find((node) => node.id === SETTLED_CHAT_ID)?.model,
      ).toBe("opus");
    });
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("the session is not mounted");

    act(() => {
      handle.store.getState().applyChatRecords(
        [
          {
            ...chatListRow(SETTLED_CHAT_ID, "Orchestrator", 1),
            originHostId: HOST_A,
            runSettingsSummary: "codex",
          },
        ],
        null,
      );
    });

    await waitFor(() => {
      const settled = result.current.nodes.find(
        (node) => node.id === SETTLED_CHAT_ID,
      );
      expect(settled?.harnessId).toBe("codex");
      expect(settled?.model).toBeNull();
    });
  });
});

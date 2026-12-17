/**
 * The harness `useCommGraphAgents` reads off the host's chat list. Rows are
 * ingested through the real open-epic store.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ReactNode } from "react";
import type { ChatRecordSummaryV17 } from "@traycer/protocol/host/epic/chat-records";
import type { CommGraphAgentNode } from "@/lib/comm-graph/comm-graph-model";
import { useCommGraphAgents } from "@/components/epic-canvas/comm-graph/use-comm-graph-agents";
import { streamedChatRecord } from "@/components/chat/__tests__/agent-reference-chip-support";
import { chatListRow } from "@/lib/registries/test-support/record-list-rows";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { newEmptyEpicSessionForUser } from "@/stores/epics/open-epic/test-support/empty-epic-session";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";

const EPIC_ID = "epic-listed-agents";
const HOST_A = "host-a";
const VIEWER = "viewer-1";

let session: OpenedStoreForTest;

function listedRow(
  chatId: string,
  harness: string | null,
): ChatRecordSummaryV17 {
  return {
    ...chatListRow(chatId, chatId, 1),
    ownerUserId: VIEWER,
    originHostId: HOST_A,
    runSettingsSummary: harness,
  };
}

async function listRows(rows: ReadonlyArray<ChatRecordSummaryV17>) {
  await act(async () => {
    session.store.getState().applyChatRecords(rows, null);
    await session.flush();
  });
}

function wrapper(props: { readonly children: ReactNode }) {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error("the session is not mounted");
  return (
    <EpicSessionContext value={handle}>{props.children}</EpicSessionContext>
  );
}

function nodeOf(nodes: ReadonlyArray<CommGraphAgentNode>, id: string) {
  return nodes.find((node) => node.id === id);
}

beforeEach(() => {
  // The store's projector reads the signed-in user off `profile`.
  useAuthStore.setState({
    profile: { userId: VIEWER, userName: VIEWER, email: "viewer@x.test" },
    contextMetadata: { userId: VIEWER, username: VIEWER },
  });
  session = newEmptyEpicSessionForUser(EPIC_ID, HOST_A, VIEWER).handle;
});

afterEach(() => {
  cleanup();
  __getOpenEpicRegistryForTests().disposeAll();
  session.dispose();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

describe("useCommGraphAgents on the host's chat list", () => {
  it("gives a node the harness its row names, and the next one once a later row names it", async () => {
    await listRows([listedRow("chat-1", "claude")]);
    const { result } = renderHook(() => useCommGraphAgents(), { wrapper });
    expect(nodeOf(result.current.nodes, "chat-1")?.harnessId).toBe("claude");
    // The list names no model.
    expect(nodeOf(result.current.nodes, "chat-1")?.model).toBeNull();

    await act(async () => {
      session.store.getState().applyChatRecordDelta({
        kind: "upsert",
        epicId: EPIC_ID,
        record: {
          ...streamedChatRecord("chat-1", VIEWER, "chat-1"),
          originHostId: HOST_A,
          runSettingsSummary: "codex",
          revision: 2,
        },
      });
      await session.flush();
    });

    expect(nodeOf(result.current.nodes, "chat-1")?.harnessId).toBe("codex");
  });

  it("gives a node no harness for an id this build does not know", async () => {
    await listRows([
      listedRow("chat-known", "claude"),
      listedRow("chat-future", "future-harness"),
    ]);

    const { result } = renderHook(() => useCommGraphAgents(), { wrapper });

    expect(nodeOf(result.current.nodes, "chat-known")?.harnessId).toBe(
      "claude",
    );
    expect(nodeOf(result.current.nodes, "chat-future")?.harnessId).toBeNull();
  });
});

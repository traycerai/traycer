import { createStore } from "zustand";
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import type { WorktreeBusyHolder } from "@traycer/protocol/framework/worktree-busy-holders";
import { TeardownForceDeleteDialog } from "@/components/worktree/teardown-force-delete-dialog";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { INERT_ARTIFACT_RECORDS } from "@/stores/epics/open-epic/test-support/root-state-port-fixture";
import {
  chatListRow,
  mountEpicSession,
  openLoadedEpicSession,
  replaceMountedEpicSession,
} from "@/lib/registries/test-support/epic-session-swap-test-support";
import { EMPTY_CHAT_MIGRATION_SLICE } from "@/stores/epics/open-epic/runtime/chat-migration-slice";

const HOLDER: WorktreeBusyHolder = {
  ownerRef: {
    epicId: "epic-1",
    ownerKind: "chat",
    ownerId: "chat-1",
  },
  holdKind: "chat-turn",
  activity: "working",
  label: "Old title is working",
};

function seedOpenEpicWithChatTitle(title: string): {
  rename: (next: string) => void;
} {
  let chatsById: Record<
    string,
    { readonly id: string; readonly title: string }
  > = {
    "chat-1": { id: "chat-1", title },
  };
  const listeners = new Set<(state: unknown, prior: unknown) => void>();
  const listAnswers = createStore<number>(() => 0);
  const stateOf = () => ({
    chats: { allIds: ["chat-1"] as const, byId: chatsById },
    // A store always carries the task's chat migration and its list's answers;
    // the chat-session registry watches both for every open task.
    chatMigration: EMPTY_CHAT_MIGRATION_SLICE,
    chatRecordListAnswerSequence: listAnswers,
    snapshotMeta: null,
    isDirty: false,
    unsyncedQueueSize: 0,
    // The registry's eligibility key reads all three work fields and the
    // transport.
    writeCommands: [],
    hostTransportStatus: "open",
  });
  const storeCallable = (_selector: unknown): unknown => stateOf();
  const storeBase: unknown = Object.assign(storeCallable, {
    getState: () => stateOf() as never,
    // As zustand calls a listener: with the state now and the state before.
    subscribe: (listener: (state: unknown, prior: unknown) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  });
  const handle: OpenEpicStoreHandle = {
    epicId: "epic-1",
    userId: null,
    hostId: "test-host",
    // A production handle has no `doc` / `awareness`: the replica lives on the
    // worker thread and a `Y.Doc` cannot cross a structured clone.
    projection: {
      accept: () => null,
      apply: () => {},
      reject: () => {},
    },
    body: { applyDocUpdate: () => {}, applyAwareness: () => {} },
    store: storeBase as OpenEpicStoreHandle["store"],
    dispose: () => undefined,
    detachTransport: () => undefined,
    requestFreshSnapshot: () => undefined,
    wakeTransport: () => undefined,
    isClean: () => true,
    hotArtifactRoomIdsForTests: () => [],
    ...INERT_ARTIFACT_RECORDS,
  };
  __getOpenEpicRegistryForTests().acquire("epic-1", () => handle);
  return {
    rename: (next: string) => {
      const prior = stateOf();
      chatsById = { "chat-1": { id: "chat-1", title: next } };
      const state = stateOf();
      for (const listener of listeners) listener(state, prior);
    },
  };
}

describe("useTeardownAgentNames", () => {
  afterEach(() => {
    cleanup();
    __getOpenEpicRegistryForTests().disposeAll();
  });

  it("updates the actor row when a chat is renamed under an open dialog", () => {
    const { rename } = seedOpenEpicWithChatTitle("Old title");
    render(
      <TeardownForceDeleteDialog
        open
        worktreeLabel="feat-busy"
        holders={[HOLDER]}
        onConfirm={() => undefined}
        onDismiss={() => undefined}
      />,
    );
    expect(screen.getByTestId("teardown-holder-label").textContent).toContain(
      "Old title",
    );
    act(() => {
      rename("Renamed title");
    });
    expect(screen.getByTestId("teardown-holder-label").textContent).toContain(
      "Renamed title",
    );
    expect(
      screen.getByTestId("teardown-holder-label").textContent,
    ).not.toContain("Old title");
  });

  it("shows a rename made in the session swapped in under an open dialog", () => {
    const outgoing = openLoadedEpicSession("epic-1");
    outgoing.store
      .getState()
      .applyChatRecords([chatListRow("chat-1", "Old title", 1)], null);
    mountEpicSession(outgoing);
    render(
      <TeardownForceDeleteDialog
        open
        worktreeLabel="feat-busy"
        holders={[HOLDER]}
        onConfirm={() => undefined}
        onDismiss={() => undefined}
      />,
    );
    const label = () => screen.getByTestId("teardown-holder-label").textContent;
    expect(label()).toContain("Old title");
    // Same titles, so the swap itself gives the dialog nothing to render.
    const successor = openLoadedEpicSession("epic-1");
    successor.store
      .getState()
      .applyChatRecords([chatListRow("chat-1", "Old title", 1)], null);
    act(() => {
      replaceMountedEpicSession(outgoing, successor);
    });
    expect(label()).toContain("Old title");

    act(() => {
      successor.store
        .getState()
        .applyChatRecords([chatListRow("chat-1", "Renamed title", 2)], null);
    });

    expect(successor.store.getState().chats.byId["chat-1"].title).toBe(
      "Renamed title",
    );
    expect(label()).toContain("Renamed title");
  });
});

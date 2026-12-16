import type { ReactNode } from "react";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { usePrQuoteTargets } from "@/hooks/pr/use-pr-quote-targets";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import type { EpicStreamClientFactory } from "@/stores/epics/open-epic/store";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

const fakeStreamClientFactory: EpicStreamClientFactory = () => ({
  applyUpdate: () => undefined,
  awareness: () => undefined,
  applyArtifactRoomUpdate: () => undefined,
  artifactRoomAwareness: () => undefined,
  retryMigration: () => undefined,
  close: () => undefined,
});

const handles: OpenedStoreForTest[] = [];

function chat(id: string, overrides: Partial<ChatProjection>): ChatProjection {
  return {
    id,
    title: "",
    parentId: null,
    createdAt: 0,
    updatedAt: 0,
    userId: null,
    ownedByViewer: true,
    hostId: "host-1",
    isTitleEditedByUser: false,
    docResident: false,
    pendingMove: false,
    archivedAt: null,
    settings: null,
    ...overrides,
  };
}

function targetTitles(rows: readonly ChatProjection[]): readonly string[] {
  const handle = openStoreForTest({
    epicId: "epic-1",
    userId: null,
    factories: {
      streamClientFactory: fakeStreamClientFactory,
      laneSelection: null,
    },
    writeCommand: null,
  });
  handles.push(handle);
  handle.store.setState({
    chats: {
      allIds: rows.map((row) => row.id),
      byId: Object.fromEntries(rows.map((row) => [row.id, row])),
    },
  });
  const wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <EpicSessionContext.Provider value={handle}>
      {props.children}
    </EpicSessionContext.Provider>
  );
  const { result } = renderHook(
    () => usePrQuoteTargets({ viewKey: "pr-view", owners: [] }),
    { wrapper },
  );
  return result.current.targets.map((target) => target.title);
}

afterEach(() => {
  cleanup();
  for (const handle of handles) handle.dispose();
  handles.length = 0;
});

describe("usePrQuoteTargets", () => {
  it("names an untitled chat of the task by its kind", () => {
    const titles = targetTitles([
      chat("u-bot", { updatedAt: 4 }),
      chat("u-thread", { chatKind: "thread", updatedAt: 3 }),
      chat("u-agent", { parentId: "u-bot", parentKind: "chat", updatedAt: 2 }),
      chat("titled", { title: "Kickoff", updatedAt: 1 }),
    ]);
    expect(titles).toEqual([
      "New bot",
      "New thread",
      "Untitled worker",
      "Kickoff",
    ]);
  });
});

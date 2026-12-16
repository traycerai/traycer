import type { ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PrOwnerRef } from "@traycer/protocol/host/pr-schemas";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  PrOwnerBadges,
  PrOwnerLabel,
} from "@/components/epic-canvas/pr/pr-owner-label";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import type { EpicStreamClientFactory } from "@/stores/epics/open-epic/store";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

// Opening a tile is out of scope here; a real task store supplies every read
// the labels make, so the kind each one names is the store's own answer.
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: () => null }),
}));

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

function openTaskHolding(rows: readonly ChatProjection[]): OpenedStoreForTest {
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
  return handle;
}

function inSession(handle: OpenedStoreForTest, children: ReactNode): ReactNode {
  return (
    <EpicSessionContext.Provider value={handle}>
      <TooltipProvider>{children}</TooltipProvider>
    </EpicSessionContext.Provider>
  );
}

afterEach(() => {
  cleanup();
  for (const handle of handles) handle.dispose();
  handles.length = 0;
});

// A bot, a thread and a worker (a child of the bot), all untitled.
const UNTITLED_TASK = [
  chat("bot-chat", {}),
  chat("thread-chat", { chatKind: "thread" }),
  chat("agent-chat", { parentId: "bot-chat", parentKind: "chat" }),
];

const CASES: ReadonlyArray<readonly [string, string]> = [
  ["bot-chat", "New bot"],
  ["thread-chat", "New thread"],
  ["agent-chat", "Untitled worker"],
];

describe("PrOwnerLabel names an untitled owner by its kind", () => {
  it.each(CASES)("reads %s as %s", (ownerId, expected) => {
    const handle = openTaskHolding(UNTITLED_TASK);
    render(
      inSession(
        handle,
        <PrOwnerLabel
          owner={{ ownerId, ownerKind: "chat" }}
          className={undefined}
        />,
      ),
    );
    expect(screen.getByText(expected)).toBeTruthy();
  });

  it("keeps a title the owner has", () => {
    const handle = openTaskHolding([chat("bot-chat", { title: "Release" })]);
    render(
      inSession(
        handle,
        <PrOwnerLabel
          owner={{ ownerId: "bot-chat", ownerKind: "chat" }}
          className={undefined}
        />,
      ),
    );
    expect(screen.getByText("Release")).toBeTruthy();
  });
});

describe("PrOwnerBadges names an untitled owner by its kind", () => {
  it.each(CASES)("reads %s as %s", (ownerId, expected) => {
    const handle = openTaskHolding(UNTITLED_TASK);
    const owners: readonly PrOwnerRef[] = [{ ownerId, ownerKind: "chat" }];
    render(
      inSession(
        handle,
        <PrOwnerBadges
          owners={owners}
          epicId="epic-1"
          fallbackHostId="host-1"
          className={undefined}
        />,
      ),
    );
    expect(screen.getByLabelText(`Open ${expected}`)).toBeTruthy();
  });
});

import { startColdDirectory } from "@/lib/host/test-support/cold-directory";
import { clearHostKeyPinStore } from "@traycer-clients/shared/host-client/host-key-pin";
import * as reach from "@/hooks/agent/use-host-reachability";
import * as reading from "@/hooks/host/use-host-directory-reading";
import type { ReactNode } from "react";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { useChatRowOpenRef } from "@/components/epic-canvas/sidebar/use-chat-row-open-ref";
import { useEpicAgentOpenRef } from "@/hooks/epic/use-epic-agent-open-ref";
import {
  CHAT_HOST_KINDS,
  chatHostEntry,
  directoryOf,
  publishChatHostLease,
} from "@/lib/chats/test-support/chat-hosts";
import { openListedEpic } from "@/lib/chats/test-support/listed-epic";
import type { HostDirectoryService } from "@/lib/host/host-directory-service";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";

const EPIC_ID = "epic-1";
const CHAT_ID = "chat-1";
const CHAT_HOST_ID = "host-chat";
const OWNER_USER_ID = "user-owner";
const SESSION_HOST_ID = "host-session";

const state = vi.hoisted(
  (): {
    hasPool: boolean;
    directory: HostDirectoryService | null;
    sessionHostIds: Set<string>;
  } => ({ hasPool: true, directory: null, sessionHostIds: new Set() }),
);

// What the app can dial at this moment, which decides an open only in a build
// with no pool.
vi.mock("@/hooks/agent/use-host-reachability", () => ({
  useHostReachability: () => ({ status: "unreachable", hostLabel: "Host" }),
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () =>
    state.directory === null ? null : { directory: state.directory },
}));

vi.mock(
  "@traycer-clients/shared/host-transport/remote",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@traycer-clients/shared/host-transport/remote")
    >()),
    hasReadyRemoteSession: (hostId: string) => state.sessionHostIds.has(hostId),
  }),
);

vi.mock(
  "@traycer-clients/shared/host-client/host-rpc-routing",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/host-rpc-routing")
      >();
    return {
      ...actual,
      readProcessHostRpcTierPlan: () =>
        state.hasPool
          ? actual.createHostRpcTierPlan(poolEntry)
          : actual.NO_POOL_HOST_RPC_TIER_PLAN,
    };
  },
);

/** The two places a listed chat is clicked. */
const CLICKS: ReadonlyArray<{
  readonly click: string;
  readonly useOpenRef: () => () => EpicCanvasTileRef;
}> = [
  {
    click: "the sidebar's row",
    useOpenRef: () =>
      useChatRowOpenRef({
        epicId: EPIC_ID,
        nodeId: CHAT_ID,
        nodeName: "Chat",
        ownerHostId: CHAT_HOST_ID,
        ownerUserId: OWNER_USER_ID,
        sessionHostId: SESSION_HOST_ID,
      }),
  },
  {
    click: "an agent's reference",
    useOpenRef: () =>
      useEpicAgentOpenRef({ epicId: EPIC_ID, nodeId: CHAT_ID, name: "Chat" }),
  },
];

/** The tile a click on the chat opens, in a task that `published` it or not. */
function clicked(
  useOpenRef: () => () => EpicCanvasTileRef,
  published: boolean,
): EpicCanvasTileRef {
  const epic = openListedEpic(EPIC_ID, SESSION_HOST_ID);
  epic.store.setState({
    chats: {
      allIds: [CHAT_ID],
      byId: {
        [CHAT_ID]: {
          id: CHAT_ID,
          title: "Chat",
          parentId: null,
          createdAt: 1,
          updatedAt: 2,
          userId: OWNER_USER_ID,
          ownedByViewer: true,
          hostId: CHAT_HOST_ID,
          isTitleEditedByUser: false,
          docResident: null,
          pendingMove: false,
          settings: null,
          archivedAt: null,
        },
      },
    },
    chatRecordHeads: published
      ? {
          [chatRecordKey(OWNER_USER_ID, CHAT_HOST_ID, CHAT_ID)]: {
            headSha256: "a".repeat(64),
            publishedAt: 1,
            throughRecordSeq: 1,
          },
        }
      : {},
  });
  return renderHook(useOpenRef, {
    wrapper: ({ children }: { readonly children: ReactNode }) => (
      <EpicSessionContext value={epic}>{children}</EpicSessionContext>
    ),
  }).result.current();
}

describe.each(CLICKS)("the tile $click opens", ({ useOpenRef }) => {
  afterEach(() => {
    cleanup();
    state.hasPool = true;
    state.directory = null;
    state.sessionHostIds.clear();
  });

  const PLACES = CHAT_HOST_KINDS.flatMap((kind) =>
    [true, false].map((running) => ({
      kind,
      running,
      when: running ? "that runs" : "that is away",
    })),
  );

  it.each(PLACES)(
    "is the chat's own, keyed by its owner, for a saved chat of $kind $when",
    ({ kind, running }) => {
      const entry = chatHostEntry(kind, CHAT_HOST_ID, running);
      state.directory = directoryOf(entry);
      if (running) state.sessionHostIds.add(CHAT_HOST_ID);
      publishChatHostLease(entry, running);

      expect(clicked(useOpenRef, true)).toMatchObject({
        type: "chat",
        id: CHAT_ID,
        hostId: CHAT_HOST_ID,
        ownerUserId: OWNER_USER_ID,
      });
    },
  );

  it("is the chat's own, keyed by its owner, before the app has found its hosts", () => {
    const entry = chatHostEntry("another computer", CHAT_HOST_ID, false);
    state.directory = Object.assign(directoryOf(entry), {
      hasConcludedDiscovery: () => false,
      hasSettledOmission: () => false,
    });

    expect(clicked(useOpenRef, true)).toMatchObject({
      type: "chat",
      hostId: CHAT_HOST_ID,
      ownerUserId: OWNER_USER_ID,
    });
  });

  it("is the chat's own, with no owner, for a chat with no saved copy on a host that is away", () => {
    const entry = chatHostEntry("another computer", CHAT_HOST_ID, false);
    state.directory = directoryOf(entry);
    publishChatHostLease(entry, false);

    const ref = clicked(useOpenRef, false);

    expect(ref).toMatchObject({ type: "chat", hostId: CHAT_HOST_ID });
    expect(ref).not.toHaveProperty("ownerUserId");
  });

  it("opens a saved copy when another computer is blocked on the first list", async () => {
    state.hasPool = false;
    const { directory } = await startColdDirectory(SESSION_HOST_ID, "blocked");
    state.directory = directory;
    const actual = await vi.importActual<
      typeof import("@/hooks/agent/use-host-reachability")
    >("@/hooks/agent/use-host-reachability");
    const read = vi
      .spyOn(reading, "useHostDirectoryReading")
      .mockReturnValue({ entries: directory.snapshot(), loading: false });
    const verdict = vi
      .spyOn(reach, "useHostReachability")
      .mockImplementation(actual.useHostReachability);
    try {
      expect(clicked(useOpenRef, true)).toMatchObject({
        type: "published-chat",
        hostId: SESSION_HOST_ID,
        ownerHostId: CHAT_HOST_ID,
        ownerUserId: OWNER_USER_ID,
      });
    } finally {
      cleanup();
      verdict.mockRestore();
      read.mockRestore();
      directory.dispose();
      clearHostKeyPinStore();
    }
  });

  it("is the published copy, read on the task's host, in a build with no pool when the chat's host is away", () => {
    state.hasPool = false;
    const entry = chatHostEntry("another computer", CHAT_HOST_ID, false);
    state.directory = directoryOf(entry);

    expect(clicked(useOpenRef, true)).toMatchObject({
      type: "published-chat",
      hostId: SESSION_HOST_ID,
      ownerHostId: CHAT_HOST_ID,
      ownerUserId: OWNER_USER_ID,
    });
  });
});

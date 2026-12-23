import { useLayoutEffect } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import {
  __getOpenEpicRegistryForTests,
  useLiveChatEpicIdsForEpics,
  useLiveChatHostIdsForEpics,
} from "@/lib/registries/epic-session-registry";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

const EPIC_ID = "epic-high-cardinality";
const initialIds = Array.from(
  { length: 8560 },
  (_unused, index) => `chat-${String(index)}`,
);
const projectionWork = { chatIdsVisited: 0 };

afterEach(() => {
  cleanup();
  __getOpenEpicRegistryForTests().disposeAll();
  projectionWork.chatIdsVisited = 0;
});

describe("high-cardinality live chat ownership projection", () => {
  it("does not walk unchanged chat ids after a foreign lease or unrelated epic write", () => {
    const handle = __getOpenEpicRegistryForTests().acquireMounted(EPIC_ID, () =>
      openStoreForTest({
        epicId: EPIC_ID,
        userId: null,
        factories: silentLaneFactories(),
        writeCommand: null,
      }),
    );
    const authority = mountTestSelectionAuthority({
      hosts: [
        {
          hostId: "foreign-host",
          kind: "remote",
          teamOwned: false,
          route: "relay",
        },
        {
          hostId: "local-host",
          kind: "local",
          teamOwned: false,
          route: "relay",
        },
      ],
      localHostId: "local-host",
      readyComputers: ["foreign-host"],
      pool: "disabled",
    });
    const trackedIds = new Proxy(initialIds, {
      get(target, property, _receiver) {
        if (property === "map") {
          return (
            callback: (
              value: string,
              index: number,
              array: string[],
            ) => unknown,
            thisArg: unknown,
          ) =>
            target.map((value, index, array) => {
              projectionWork.chatIdsVisited += 1;
              return callback.call(thisArg, value, index, array);
            });
        }
        if (property === "length") return target.length;
        if (typeof property === "string" && /^\d+$/.test(property)) {
          return target[Number(property)];
        }
        return undefined;
      },
    });
    handle.store.setState({ chats: { allIds: trackedIds, byId: {} } });

    let current: Readonly<Record<string, string>> = {};
    let commits = 0;
    function Consumer() {
      const result = useLiveChatEpicIdsForEpics([EPIC_ID]);
      const foreignLease = useSelectionAuthorityStore(
        (state) =>
          state.leases.find((lease) => lease.hostId === "foreign-host")?.status,
      );
      useLayoutEffect(() => {
        current = result;
        commits += 1;
      }, [result, foreignLease]);
      return null;
    }

    render(<Consumer />);
    expect(Object.keys(current)).toHaveLength(8560);
    expect(projectionWork.chatIdsVisited).toBeGreaterThan(0);

    projectionWork.chatIdsVisited = 0;
    const beforeForeignLeaseCommits = commits;
    act(() => {
      authority.goCold("foreign-host");
    });
    expect(
      authority
        .snapshot()
        .leases.find((lease) => lease.hostId === "foreign-host")?.status,
    ).toBe("dead");
    const foreignLeaseVisits = projectionWork.chatIdsVisited;
    expect(commits).toBe(beforeForeignLeaseCommits + 1);

    projectionWork.chatIdsVisited = 0;
    const beforeUnrelatedEpicWriteCommits = commits;
    act(() => {
      handle.store.setState({ durabilityStatus: "local" });
    });
    const unrelatedEpicVisits = projectionWork.chatIdsVisited;
    expect(commits).toBe(beforeUnrelatedEpicWriteCommits);

    expect(foreignLeaseVisits).toBe(0);
    expect(unrelatedEpicVisits).toBe(0);

    act(() => {
      handle.store.setState({ chats: { allIds: ["chat-added"], byId: {} } });
    });
    expect(current).toEqual({ "chat-added": EPIC_ID });
  });
});

function chatProjection(
  id: string,
  hostId: string | null,
  title: string,
): ChatProjection {
  return {
    id,
    title,
    parentId: null,
    createdAt: 0,
    updatedAt: 0,
    userId: null,
    ownedByViewer: true,
    hostId,
    isTitleEditedByUser: false,
    docResident: null,
    settings: null,
    archivedAt: null,
    pendingMove: false,
  };
}

function chatsOf(
  rows: ReadonlyArray<readonly [id: string, hostId: string | null]>,
  title: string,
) {
  return {
    allIds: rows.map(([id]) => id),
    byId: Object.fromEntries(
      rows.map(([id, hostId]) => [id, chatProjection(id, hostId, title)]),
    ),
  };
}

function openEpic(epicId: string) {
  return __getOpenEpicRegistryForTests().acquireMounted(epicId, () =>
    openStoreForTest({
      epicId,
      userId: null,
      factories: silentLaneFactories(),
      writeCommand: null,
    }),
  );
}

describe("live chat projections", () => {
  function renderProjections(epicIds: readonly string[]) {
    const seen = {
      epics: [] as Array<Readonly<Record<string, string>>>,
      hosts: [] as Array<Readonly<Record<string, string>>>,
    };
    function Consumer() {
      const epics = useLiveChatEpicIdsForEpics(epicIds);
      const hosts = useLiveChatHostIdsForEpics(epicIds);
      useLayoutEffect(() => {
        seen.epics.push(epics);
        seen.hosts.push(hosts);
      }, [epics, hosts]);
      return null;
    }
    render(<Consumer />);
    return {
      epics: () => seen.epics[seen.epics.length - 1],
      hosts: () => seen.hosts[seen.hosts.length - 1],
    };
  }

  it("keeps its previous records across a title-only write", () => {
    const handle = openEpic("epic-a");
    handle.store.setState({
      chats: chatsOf(
        [
          ["chat-b", "host-1"],
          ["chat-a", "host-2"],
        ],
        "before",
      ),
    });
    const read = renderProjections(["epic-a"]);
    const epics = read.epics();
    const hosts = read.hosts();

    act(() => {
      const held = handle.store.getState().chats;
      handle.store.setState({
        chats: {
          allIds: held.allIds,
          byId: chatsOf(
            [
              ["chat-b", "host-1"],
              ["chat-a", "host-2"],
            ],
            "after",
          ).byId,
        },
      });
    });

    expect(read.epics()).toBe(epics);
    expect(read.hosts()).toBe(hosts);
  });

  it("keeps its previous records when a chat list is rebuilt with the same chats", () => {
    const handle = openEpic("epic-a");
    handle.store.setState({ chats: chatsOf([["chat-a", "host-1"]], "t") });
    const read = renderProjections(["epic-a"]);
    const epics = read.epics();
    const hosts = read.hosts();

    act(() => {
      handle.store.setState({ chats: chatsOf([["chat-a", "host-1"]], "t") });
    });

    expect(read.epics()).toBe(epics);
    expect(read.hosts()).toBe(hosts);
  });

  it("answers in localeCompare order of chat id across epics when chats are added, removed or moved", () => {
    const first = openEpic("epic-a");
    const second = openEpic("epic-b");
    first.store.setState({
      chats: chatsOf(
        [
          ["chat-c", "host-1"],
          ["chat-a", "host-1"],
        ],
        "t",
      ),
    });
    second.store.setState({ chats: chatsOf([["chat-b", "host-2"]], "t") });
    const read = renderProjections(["epic-a", "epic-b"]);

    expect(Object.entries(read.epics())).toEqual([
      ["chat-a", "epic-a"],
      ["chat-b", "epic-b"],
      ["chat-c", "epic-a"],
    ]);
    expect(Object.entries(read.hosts())).toEqual([
      ["chat-a", "host-1"],
      ["chat-b", "host-2"],
      ["chat-c", "host-1"],
    ]);

    const beforeEpics = read.epics();
    const beforeHosts = read.hosts();
    act(() => {
      first.store.setState({
        chats: chatsOf(
          [
            ["chat-c", "host-1"],
            ["chat-a", "host-1"],
            ["chat-0", "host-3"],
          ],
          "t",
        ),
      });
    });
    expect(read.epics()).not.toBe(beforeEpics);
    expect(Object.entries(read.epics())).toEqual([
      ["chat-0", "epic-a"],
      ["chat-a", "epic-a"],
      ["chat-b", "epic-b"],
      ["chat-c", "epic-a"],
    ]);
    expect(Object.entries(read.hosts())).toEqual([
      ["chat-0", "host-3"],
      ["chat-a", "host-1"],
      ["chat-b", "host-2"],
      ["chat-c", "host-1"],
    ]);
    expect(read.hosts()).not.toBe(beforeHosts);

    act(() => {
      second.store.setState({ chats: chatsOf([["chat-b", "host-1"]], "t") });
    });
    expect(Object.entries(read.hosts())).toEqual([
      ["chat-0", "host-3"],
      ["chat-a", "host-1"],
      ["chat-b", "host-1"],
      ["chat-c", "host-1"],
    ]);

    act(() => {
      second.store.setState({ chats: chatsOf([], "t") });
    });
    expect(Object.entries(read.epics())).toEqual([
      ["chat-0", "epic-a"],
      ["chat-a", "epic-a"],
      ["chat-c", "epic-a"],
    ]);
    expect(Object.entries(read.hosts())).toEqual([
      ["chat-0", "host-3"],
      ["chat-a", "host-1"],
      ["chat-c", "host-1"],
    ]);
  });

  it("follows a chat that moves host, loses its host, or gains a host while the chat list keeps identity", () => {
    const handle = openEpic("epic-a");
    handle.store.setState({
      chats: chatsOf(
        [
          ["chat-a", "host-1"],
          ["chat-b", "host-1"],
          ["chat-c", null],
        ],
        "t",
      ),
    });
    const read = renderProjections(["epic-a"]);
    const epics = read.epics();
    const allIds = handle.store.getState().chats.allIds;

    const beforeMove = read.hosts();
    act(() => {
      handle.store.setState({
        chats: {
          allIds,
          byId: chatsOf(
            [
              ["chat-a", "host-2"],
              ["chat-b", "host-1"],
              ["chat-c", null],
            ],
            "t",
          ).byId,
        },
      });
    });
    expect(read.hosts()).not.toBe(beforeMove);
    expect(Object.entries(read.hosts())).toEqual([
      ["chat-a", "host-2"],
      ["chat-b", "host-1"],
    ]);

    const beforeLoss = read.hosts();
    act(() => {
      handle.store.setState({
        chats: {
          allIds,
          byId: chatsOf(
            [
              ["chat-a", "host-2"],
              ["chat-b", null],
              ["chat-c", null],
            ],
            "t",
          ).byId,
        },
      });
    });
    expect(read.hosts()).not.toBe(beforeLoss);
    expect(Object.entries(read.hosts())).toEqual([["chat-a", "host-2"]]);

    const beforeGain = read.hosts();
    act(() => {
      handle.store.setState({
        chats: {
          allIds,
          byId: chatsOf(
            [
              ["chat-a", "host-2"],
              ["chat-b", null],
              ["chat-c", "host-3"],
            ],
            "t",
          ).byId,
        },
      });
    });
    expect(read.hosts()).not.toBe(beforeGain);
    expect(Object.entries(read.hosts())).toEqual([
      ["chat-a", "host-2"],
      ["chat-c", "host-3"],
    ]);
    expect(read.epics()).toBe(epics);
  });
});

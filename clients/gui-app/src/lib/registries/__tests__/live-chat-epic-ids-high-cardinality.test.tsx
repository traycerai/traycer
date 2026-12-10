import { useLayoutEffect } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import {
  __getOpenEpicRegistryForTests,
  useLiveChatEpicIdsForEpics,
} from "@/lib/registries/epic-session-registry";
import type { EpicStreamClientFactory } from "@/stores/epics/open-epic/store";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

const EPIC_ID = "epic-high-cardinality";
const initialIds = Array.from(
  { length: 8560 },
  (_unused, index) => `chat-${String(index)}`,
);
const projectionWork = { chatIdsVisited: 0 };

const streamClientFactory: EpicStreamClientFactory = () => ({
  applyUpdate: () => undefined,
  awareness: () => undefined,
  applyArtifactRoomUpdate: () => undefined,
  artifactRoomAwareness: () => undefined,
  retryMigration: () => undefined,
  close: () => undefined,
});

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
        factories: { streamClientFactory, laneSelection: null },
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

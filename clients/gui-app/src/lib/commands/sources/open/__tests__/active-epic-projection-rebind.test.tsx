import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import {
  __getOpenEpicRegistryForTests,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import {
  useActiveEpicHostId,
  useActiveEpicProjection,
} from "@/lib/commands/sources/open/use-active-epic-projection";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";

/**
 * Swapping handles without changing the epic ID refreshes the snapshot
 * once. Only a subsequent change to the new store proves resubscription.
 * Renders cannot detect a leaked old subscription. It reads the same
 * replacement snapshot from the registry, so React skips the render.
 */

const EPIC = "epic-rebind";

function buildHandle(hostId: string): OpenedStoreForTest {
  const handle = openStoreForTest({
    epicId: EPIC,
    userId: null,
    factories: silentLaneFactories(),
    // Explicit: `null` means this suite never writes, so a write in
    // one that said so fails rather than resolving quietly.
    writeCommand: null,
  });
  handleHostIds.set(handle, hostId);
  return handle;
}

/**
 * The chat id list is a stand-in for any projection the sub-pages render.
 *
 * Only `allIds` is written - the probe reads its length and nothing walks
 * `byId`, so seeding records would add a shape to keep in step with the real
 * projector for no assertion's benefit.
 */
function setChatCount(handle: OpenedStoreForTest, count: number): void {
  const allIds: string[] = [];
  for (let i = 0; i < count; i += 1) allIds.push(`chat-${i}`);
  handle.store.setState((state) => ({
    chats: { ...state.chats, allIds },
  }));
}

function Probe(): ReactNode {
  const projection = useActiveEpicProjection(EPIC);
  const hostId = useActiveEpicHostId(EPIC);
  return (
    <>
      <span data-testid="chat-count">
        {projection === null ? "none" : String(projection.chats.allIds.length)}
      </span>
      <span data-testid="host-id">{hostId ?? "none"}</span>
    </>
  );
}

describe("the active epic's projection follows a re-point", () => {
  afterEach(() => {
    cleanup();
    __getOpenEpicRegistryForTests().disposeAll();
  });

  it("re-renders on mutations to the REPLACEMENT store, not just at the swap", () => {
    const registry = __getOpenEpicRegistryForTests();
    const outgoing = buildHandle("host-a");
    setChatCount(outgoing, 1);
    registry.acquireMounted(EPIC, () => outgoing);

    render(<Probe />);

    expect(screen.getByTestId("chat-count").textContent).toBe("1");
    expect(screen.getByTestId("host-id").textContent).toBe("host-a");

    const incoming = buildHandle("host-b");
    setChatCount(incoming, 2);
    act(() => {
      registry.replaceMounted(EPIC, outgoing, incoming, {
        hostStamp: "host-a",
        ownerIdentityKey: "key-a",
      });
    });

    expect(screen.getByTestId("chat-count").textContent).toBe("2");
    expect(screen.getByTestId("host-id").textContent).toBe("host-b");

    act(() => {
      setChatCount(incoming, 5);
    });
    expect(screen.getByTestId("chat-count").textContent).toBe("5");
  });
});

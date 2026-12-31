import { act } from "@testing-library/react";
import { expect, it, vi } from "vitest";
// Install the tile harness before importing the registry and its host dependencies.
import {
  installCutoff,
  retainReader,
  required,
} from "./chat-return-cutoff-support";

import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import * as parking from "@/lib/epics/epic-parking";
import { advanceLegendListTime } from "@/components/chat/__tests__/legend-list-test-environment";

import {
  CHAT_ARTIFACT,
  EPIC_ID,
  HOST_ID,
  MOCK_HOST_DIRECTORY,
  MOCK_HOST_ENTRY,
  publishPoolDirectoryChange,
  chatTileTestTree,
  renderChatTileWithNode,
} from "./chat-tile-test-support";

installCutoff();

it("a new reader at the same address cannot renew the old tile's binding", async () => {
  const chat = await retainReader();
  act(() =>
    getChatSessionRegistry().forceRelease(EPIC_ID, CHAT_ARTIFACT.id, HOST_ID),
  );
  await advanceLegendListTime(0);
  expect(chat.entry()).toBeNull();
  const other = renderChatTileWithNode({
    ...CHAT_ARTIFACT,
    instanceId: "another-reader",
    ownerUserId: "owner-1",
  });
  await advanceLegendListTime(0);
  expect(required(chat.entry()).session.sessionGeneration).toBeGreaterThan(
    chat.handle.sessionGeneration,
  );
  other.unmount();
  await advanceLegendListTime(0);
  expect(chat.entry()?.demand ?? 0).toBe(0);
});

it("retiring one reader preserves independent demand on its primary", async () => {
  const chat = await retainReader();
  const registry = getChatSessionRegistry();
  const scopeKey = required(
    registry.peekScopeKey(EPIC_ID, CHAT_ARTIFACT.id, HOST_ID),
  );
  const other = registry.acquire(
    { epicId: EPIC_ID, chatId: CHAT_ARTIFACT.id, hostId: HOST_ID, scopeKey },
    () => {
      throw new Error("Expected the existing primary");
    },
  );
  try {
    expect(other === chat.handle).toBe(true);
    expect(chat.entry()?.demand).toBe(3);
    act(() => chat.replace());
    expect(chat.entry()?.session === other).toBe(true);
    expect(chat.entry()?.demand).toBe(2);
  } finally {
    act(() =>
      registry.releaseHandle(EPIC_ID, CHAT_ARTIFACT.id, HOST_ID, other),
    );
  }
});

it("a transient local principal change ends continuity without changing the endpoint", async () => {
  const chat = await retainReader();
  act(() => {
    const changed = {
      ...MOCK_HOST_ENTRY,
      owner: { kind: "team", id: "another-team" },
    };
    const entry = vi
      .spyOn(MOCK_HOST_DIRECTORY, "getLocalEntry")
      .mockReturnValue(changed);
    publishPoolDirectoryChange();
    entry.mockRestore();
    publishPoolDirectoryChange();
  });
  chat.released();
});

it.each(["instance", "owner"])(
  "changing the tile %s cannot transfer retention",
  async (change) => {
    const chat = await retainReader();
    chat.view.rerender(
      chatTileTestTree(chat.view.queryClient, true, {
        ...CHAT_ARTIFACT,
        instanceId:
          change === "instance" ? "replacement" : CHAT_ARTIFACT.instanceId,
        ownerUserId: change === "owner" ? "another" : "owner-1",
      }),
    );
    await advanceLegendListTime(0);
    if (change === "owner") {
      chat.released();
      return;
    }
    // A new occurrence mounts under ordinary policy. It has no ended wait
    // to fall back from when the previous occurrence's endpoint changes.
    expect(chat.entry()?.demand).toBe(2);
    act(chat.replace);
    expect(chat.entry()?.demand).toBe(2);
    chat.view.unmount();
    await advanceLegendListTime(0);
    expect(chat.entry()?.demand ?? 0).toBe(0);
  },
);

it("parking releases the continued reader", async () => {
  const useActualParking = parking.useEpicParked;
  let parked = false;
  vi.spyOn(parking, "useEpicParked").mockImplementation((epicId) => {
    const current = useActualParking(epicId);
    return epicId === EPIC_ID ? parked : current;
  });
  const chat = await retainReader();
  parked = true;
  chat.view.rerender(
    chatTileTestTree(chat.view.queryClient, true, {
      ...CHAT_ARTIFACT,
      ownerUserId: "owner-1",
    }),
  );
  await advanceLegendListTime(0);
  chat.released();
});

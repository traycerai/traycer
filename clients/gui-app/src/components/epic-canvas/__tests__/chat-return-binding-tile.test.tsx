import { act } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { installCutoff, retainReader } from "./chat-return-cutoff-support";

import * as parking from "@/lib/epics/epic-parking";
import { advanceLegendListTime } from "@/components/chat/__tests__/legend-list-test-environment";

import {
  CHAT_ARTIFACT,
  EPIC_ID,
  chatTileTestTree,
} from "./chat-tile-test-support";

installCutoff();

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

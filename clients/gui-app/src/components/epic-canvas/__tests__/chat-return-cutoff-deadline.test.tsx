import { it, expect } from "vitest";
import { act } from "@testing-library/react";
import { installCutoff, openReturningChat } from "./chat-return-cutoff-support";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import {
  chatHarness,
  HOST_ID,
  poolWindowedSnapshot,
} from "./chat-tile-test-support";
installCutoff();
it.each([-1, 0, 1])(
  "checks completion %i ms from expiry even with delayed delivery",
  async (delta) => {
    const chat = await openReturningChat();
    chat.time.mockReturnValue(chat.deadline + delta);
    await chat.content("Answer", true);
    await chat.expire();
    if (delta < 0) chat.check();
    else chat.released();
  },
);
it("a ready sibling and a late snapshot cannot rescue a shown writer", async () => {
  const chat = await openReturningChat();
  expect(
    chat.authority
      .snapshot()
      .leases.some((l) => l.hostId === HOST_ID && l.status === "ready"),
  ).toBe(true);
  await chat.expire();
  chat.released();
  const count = chatHarness.streamCreations();
  act(() => {
    chat.owner.onConnectionStatus("open", null, null, null);
    chat.owner.onWindowedSnapshot(
      poolWindowedSnapshot({
        ownerUserId: "owner-1",
        messageText: "Late",
        canAct: true,
      }),
    );
  });
  chat.released();
  expect(chatHarness.streamCreations()).toBe(count);
});

it("cannot reuse a recovery that was withdrawn before expiry", async () => {
  const chat = await openReturningChat();
  await chat.content("Recovered", true);
  act(() => {
    const fresh = mountTestSelectionAuthority({
      hosts: chat.authority.fleetComputers(),
      readyComputers: [HOST_ID],
      localHostId: HOST_ID,
      accountId: "owner-1",
      authenticatedSessions: true,
    });
    expect(fresh.snapshot().editorRecoveries ?? []).toHaveLength(0);
    const restored = chat.authority.advance(0);
    expect(restored.editorRecoveries).toContainEqual(
      expect.objectContaining({ hostId: HOST_ID, deadline: chat.deadline }),
    );
  });
  await chat.expire();
  chat.released();
});

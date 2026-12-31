import { expect, it } from "vitest";
import { HOST_ID } from "./chat-tile-test-support";
import { act } from "@testing-library/react";
import { installCutoff, retainReader } from "./chat-return-cutoff-support";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";

installCutoff();

it("retires when the fleet and the complete registry are both empty", async () => {
  const chat = await retainReader();
  act(() => {
    chat.authority.publishFleet([], null);
    chat.authority.publishRegistry([]);
  });
  const { fleetMembership } = chat.authority.snapshot();
  expect(fleetMembership).toMatchObject({ complete: true, hostIds: [] });
  chat.released();
});

it.each(["lease", "authority"] as const)(
  "retires on transient %s change even within one commit",
  async (reason) => {
    const chat = await retainReader();
    const { authority } = chat;
    act(() => {
      switch (reason) {
        case "lease":
          authority.reattach("selection-first");
          break;
        case "authority":
          authority.reattach("snapshot");
          break;
      }
    });
    chat.released();
  },
);

it.each(["target", "account", "attachment"] as const)(
  "retires on a temporary change of %s despite an unchanged lease",
  async (reason) => {
    const chat = await retainReader();
    act(() => {
      chat.authority.publishRegistry([HOST_ID]);
    });
    chat.check();
    act(() => {
      if (reason === "attachment") {
        chat.authority.reattach("settled");
        return;
      }
      const accountId = reason === "account" ? "another" : "owner-1";
      const localHostId = reason === "target" ? null : HOST_ID;
      const replacement = mountTestSelectionAuthority({
        hosts: chat.authority.fleetComputers(),
        readyComputers: [HOST_ID],
        localHostId,
        accountId,
        authenticatedSessions: true,
      });
      const snapshot = replacement.publishRegistry([HOST_ID]);
      expect(snapshot.targetHostId).toBe(localHostId);
      expect(snapshot.fleetMembership?.accountId).toBe(accountId);
      expect(snapshot.leases).toContainEqual(
        expect.objectContaining({ hostId: HOST_ID, status: "ready" }),
      );
      chat.authority.advance(0);
    });
    chat.released();
  },
);

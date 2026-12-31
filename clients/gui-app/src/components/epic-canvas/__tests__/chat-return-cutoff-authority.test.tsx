import { expect, it } from "vitest";
import { HOST_ID } from "./chat-tile-test-support";
import { act } from "@testing-library/react";
import { installCutoff, retainReader } from "./chat-return-cutoff-support";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";

import { selectionAuthorityReader } from "@/stores/host/selection-authority-store";
installCutoff();

it("a complete empty membership retires the reader before its ready lease changes", async () => {
  const chat = await retainReader();
  act(() => {
    chat.authority.publishRegistry([HOST_ID]);
  });
  const before = selectionAuthorityReader.getState();
  act(() => {
    chat.authority.omitFleetBeforeSelection();
    const omitted = selectionAuthorityReader.getState();
    expect(omitted.fleetMembership).toMatchObject({
      complete: true,
      hostIds: [],
      accountId: before.fleetMembership?.accountId,
    });
    expect(omitted.leases).toEqual(before.leases);
    expect(omitted.targetHostId).toBe(HOST_ID);
    expect(omitted.attached).toBe(true);
    expect(omitted.projectionScope).toBe(before.projectionScope);
    chat.authority.publishRegistry([HOST_ID]);
  });
  chat.released();
});

it.each(["selection-first", "detached"] as const)(
  "retires on transient %s delivery even within one commit",
  async (delivery) => {
    const chat = await retainReader();
    const before = selectionAuthorityReader.getState();
    act(() => {
      chat.authority.reattach(delivery, () => {
        const during = selectionAuthorityReader.getState();
        expect(during.attached).toBe(delivery !== "detached");
        expect(during.leases).toEqual(
          delivery === "detached" ? before.leases : [],
        );
        expect(during.projectionScope).toBe(before.projectionScope);
        expect(during.targetHostId).toBe(HOST_ID);
        expect(during.fleetMembership).toEqual(before.fleetMembership);
      });
    });
    chat.released();
  },
);

it.each(["target", "account", "projection"] as const)(
  "retires on a temporary change of %s despite an unchanged lease",
  async (reason) => {
    const chat = await retainReader();
    act(() => {
      chat.authority.publishRegistry([HOST_ID]);
    });
    chat.check();
    act(() => {
      if (reason === "projection") {
        const before = selectionAuthorityReader.getState();
        chat.authority.reattach("settled", () => {
          const after = selectionAuthorityReader.getState();
          expect(after.attached).toBe(true);
          expect(after.projectionScope).not.toBe(before.projectionScope);
          expect(after.leases).toEqual(before.leases);
        });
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

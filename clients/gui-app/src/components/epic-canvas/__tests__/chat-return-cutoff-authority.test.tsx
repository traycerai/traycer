import { expect, it } from "vitest";
import { act } from "@testing-library/react";
import { installCutoff, retainReader } from "./chat-return-cutoff-support";

import {
  clearHostDoorState,
  noteHostDoorState,
} from "@/stores/host/host-door-state-store";
import { HOST_ID } from "./chat-tile-test-support";
installCutoff();

it("retires on a removal veto alone while the local host stays listed and ready", async () => {
  const chat = await retainReader();
  act(() => {
    chat.authority.publishRegistry([HOST_ID]);
  });
  chat.check();
  const before = chat.authority.snapshot();
  expect(before.fleetMembership).toMatchObject({
    complete: true,
    hostIds: [HOST_ID],
  });
  expect(before.fleetMembership?.localContinuityBlocked).toBeUndefined();
  act(() => {
    chat.authority.removeLocalRegistration();
  });
  const after = chat.authority.snapshot();
  expect(after.fleetMembership).toEqual({
    ...before.fleetMembership,
    localContinuityBlocked: true,
  });
  expect(after.leases).toContainEqual(
    expect.objectContaining({ hostId: HOST_ID, status: "ready" }),
  );
  chat.released();
});

it("retires when the fleet and the complete registry are both empty", async () => {
  const chat = await retainReader();
  act(() => {
    chat.authority.publishFleet([], null);
    chat.authority.publishRegistry([]);
  });
  const { fleetMembership } = chat.authority.snapshot();
  expect(fleetMembership).toMatchObject({ complete: true, hostIds: [] });
  expect(fleetMembership?.localContinuityBlocked).toBeUndefined();
  chat.released();
});

it.each(["lease", "removal", "authority", "door"] as const)(
  "retires on transient %s change even within one commit",
  async (reason) => {
    const chat = await retainReader();
    const { authority } = chat;
    act(() => {
      switch (reason) {
        case "lease":
          authority.reattach("selection-first");
          break;
        case "removal":
          authority.removeLocalRegistration();
          authority.publishRegistry([HOST_ID]);
          break;
        case "authority":
          authority.reattach("snapshot");
          break;
        case "door":
          noteHostDoorState({
            hostId: HOST_ID,
            kind: "membership-removed",
            detail: null,
          });
          clearHostDoorState(HOST_ID);
          break;
      }
    });
    chat.released();
  },
);

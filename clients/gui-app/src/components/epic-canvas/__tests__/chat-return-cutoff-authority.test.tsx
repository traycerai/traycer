import { expect, it } from "vitest";
import { HOST_ID } from "./chat-tile-test-support";
import { act } from "@testing-library/react";
import { installCutoff, retainReader } from "./chat-return-cutoff-support";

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

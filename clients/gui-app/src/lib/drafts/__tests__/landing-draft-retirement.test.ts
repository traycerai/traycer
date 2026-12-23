import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import { scopedPersistKey, STORE_KEYS } from "@/lib/persist";
import { landingDocument } from "@/lib/drafts/__tests__/draft-listing-test-support";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  applyLandingHostDocument,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import {
  completeLandingDraftDelete,
  landingDraftIsRetired,
  pendingLandingDraftDeletesForHost,
  resetLandingDraftRetirementsForTests,
  retireLandingDraft,
  retireLandingDraftForRetract,
} from "@/lib/drafts/landing-draft-retirement";

function writeOldShapeReceipt(
  draftId: string,
  receipt: {
    readonly hostId: string | null;
    readonly pendingDelete: boolean;
    readonly ownerResolved: boolean;
  },
): void {
  window.localStorage.setItem(
    scopedPersistKey(
      STORE_KEYS.landingDraftRetirement,
      encodeURIComponent(draftId),
    ),
    JSON.stringify(receipt),
  );
}

afterEach(() => {
  resetLandingDraftRetirementsForTests();
});

describe("landing draft retirement: retract field", () => {
  it("an old-shape receipt with no retract field reads back as a plain delete", () => {
    const draftId = "old-shape-receipt";
    writeOldShapeReceipt(draftId, {
      hostId: "host-a",
      pendingDelete: true,
      ownerResolved: true,
    });

    expect(pendingLandingDraftDeletesForHost("host-a")).toEqual([
      { draftId, retract: false },
    ]);
  });

  it("retireLandingDraftForRetract leaves an already-pending delete alone", () => {
    const draftId = "already-pending-delete";
    retireLandingDraft(draftId, "host-a");

    retireLandingDraftForRetract(draftId, "host-b");

    expect(pendingLandingDraftDeletesForHost("host-a")).toEqual([
      { draftId, retract: false },
    ]);
    expect(pendingLandingDraftDeletesForHost("host-b")).toEqual([]);
  });

  it("retireLandingDraftForRetract turns a completed (owner-unknown) receipt into a pending retract on the given host", () => {
    const draftId = "owner-unknown-then-retract";
    retireLandingDraft(draftId, null);
    expect(pendingLandingDraftDeletesForHost("host-c")).toEqual([]);

    retireLandingDraftForRetract(draftId, "host-c");

    expect(pendingLandingDraftDeletesForHost("host-c")).toEqual([
      { draftId, retract: true },
    ]);
  });
});

describe("landing draft retirement: receipts written before they had an account", () => {
  it("keeps the draft from coming back for any account, and offers its delete to each account until that account completes it", () => {
    const draftId = "sent-before-the-update";
    const host = "host-before-the-update";
    const { contextMetadata } = useAuthStore.getState();
    onTestFinished(() => {
      useAuthStore.setState({ contextMetadata });
      window.localStorage.clear();
    });
    const bindOwner = (userId: string): void =>
      useAuthStore.setState({ contextMetadata: { userId, username: userId } });
    const installs = (): boolean => {
      const copy = landingDocument(draftId, 2, "sent text");
      const applied = applyLandingHostDocument(copy, copy.portable.content);
      return (
        applied ||
        useLandingDraftStore.getState().drafts.some(({ id }) => id === draftId)
      );
    };
    writeOldShapeReceipt(draftId, {
      hostId: host,
      pendingDelete: true,
      ownerResolved: true,
    });

    bindOwner("retirement-owner-a");
    expect(landingDraftIsRetired(draftId)).toBe(true);
    expect(installs()).toBe(false);
    expect(pendingLandingDraftDeletesForHost(host)).toEqual([
      { draftId, retract: false },
    ]);

    bindOwner("retirement-owner-b");
    expect(landingDraftIsRetired(draftId)).toBe(true);
    expect(installs()).toBe(false);

    bindOwner("retirement-owner-a");
    completeLandingDraftDelete(draftId);
    expect(pendingLandingDraftDeletesForHost(host)).toEqual([]);
    expect(landingDraftIsRetired(draftId)).toBe(true);
    expect(installs()).toBe(false);

    bindOwner("retirement-owner-b");
    expect(pendingLandingDraftDeletesForHost(host)).toEqual([
      { draftId, retract: false },
    ]);
    expect(installs()).toBe(false);
  });
});

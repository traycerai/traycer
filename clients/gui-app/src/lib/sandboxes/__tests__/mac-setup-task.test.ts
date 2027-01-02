import { describe, it, expect } from "vitest";
import {
  BOOKED_MAC_ROW,
  EMPTY_BOOKING,
  REUSE_OFFER,
  TERM_OFFER,
} from "@traycer/protocol/host/__tests__/__fixtures__/sandbox-booking";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { macSetupChipLabel, macSetupTarget } from "../mac-setup-task";

const row = BOOKED_MAC_ROW;
const input = {
  environmentId: row.environmentId,
  now: row.createdAt,
  payer: row.booking.payer,
  offers: [TERM_OFFER, REUSE_OFFER],
  list: { sandboxes: [], bookings: [EMPTY_BOOKING] },
};
function select(...sandboxes: SandboxSummary[]) {
  return macSetupTarget({ ...input, list: { ...input.list, sandboxes } });
}

describe("macOS setup task", () => {
  it("picks the most recently active awake Mac in the environment, ahead of stopped and empty Macs", () => {
    const recent = {
      ...row,
      id: "recent",
      hostId: "recent-host",
      displayName: "ios-app",
      lastActivityAt: input.now + 8,
      booking: {
        ...row.booking,
        sandboxId: "recent",
        bookingId: "recent-booking",
      },
    };
    const other = {
      ...row,
      environmentId: "other",
      lastActivityAt: input.now + 9,
    };
    expect(
      select({ ...row, lastActivityAt: input.now + 1 }, recent, other, {
        ...row,
        state: "stopped",
      }),
    ).toEqual({ kind: "sandbox", name: "ios-app", row: recent });
  });
  it("picks the most recently active eligible stopped Mac ahead of an empty booking", () => {
    const stopped = {
      ...row,
      state: "stopped",
      lastActivityAt: input.now - 5,
      guestConfigured: null,
    } as const;
    const latest = {
      ...stopped,
      id: "nightly",
      hostId: "host-nightly",
      displayName: "nightly",
      lastActivityAt: input.now - 1,
      booking: {
        ...stopped.booking,
        sandboxId: "nightly",
        bookingId: "nightly-booking",
      },
    };
    expect(select(stopped, latest)).toEqual({
      kind: "sandbox",
      row: latest,
      name: "nightly",
    });
    expect(select(latest, stopped)).toEqual({
      kind: "sandbox",
      row: latest,
      name: "nightly",
    });
    expect(select(stopped, { ...latest, frozen: true })).toEqual({
      kind: "sandbox",
      row: stopped,
      name: stopped.displayName,
    });
  });
  it("skips broken, ending and ended stopped Macs for the free offer or the price sheet", () => {
    const stopped = { ...row, state: "stopped" } as const;
    const sandboxes: SandboxSummary[] = [
      { ...stopped, frozen: true },
      { ...stopped, failureCode: "broken" },
      { ...stopped, booking: { ...row.booking, status: "ending" } },
      { ...stopped, booking: { ...row.booking, status: "ended" } },
      { ...stopped, booking: { ...row.booking, status: "failed" } },
      { ...stopped, booking: { ...row.booking, workCutoffAt: input.now } },
      { ...stopped, booking: { ...row.booking, sandboxId: "elsewhere" } },
    ];
    expect(select(...sandboxes)).toEqual({ kind: "reuse", offer: REUSE_OFFER });
    expect(
      macSetupTarget({
        ...input,
        offers: [],
        list: { sandboxes, bookings: [] },
      }),
    ).toEqual({ kind: "book" });
  });
  it("ignores broken or ending Macs and rows from another environment", () => {
    expect(
      select(
        { ...row, frozen: true },
        { ...row, guestConfigured: false },
        { ...row, booking: { ...row.booking, status: "failed" } },
        { ...row, booking: { ...row.booking, status: "ending" } },
        { ...row, environmentId: "other", state: "stopped" },
      ),
    ).toEqual({ kind: "reuse", offer: REUSE_OFFER });
  });
  it("stops choosing a Mac exactly at the server cutoff", () => {
    const params = { ...input, list: { ...input.list, sandboxes: [row] } };
    const now = row.booking.workCutoffAt;
    expect(macSetupTarget({ ...params, now: now - 1 })?.kind).toBe("sandbox");
    expect(macSetupTarget({ ...params, now })).toEqual({
      kind: "reuse",
      offer: REUSE_OFFER,
    });
    expect(
      macSetupTarget({ ...params, now: EMPTY_BOOKING.workCutoffAt }),
    ).toEqual({ kind: "book" });
  });
  it("offers the eligible empty booking with the earliest cutoff, regardless of order", () => {
    const first = { ...row.booking, sandboxId: null };
    const offer = {
      ...REUSE_OFFER,
      bookingId: first.bookingId,
      generation: first.generation,
    };
    const list = { sandboxes: [], bookings: [EMPTY_BOOKING, first] };
    expect(
      macSetupTarget({ ...input, list, offers: [...input.offers, offer] }),
    ).toEqual({ kind: "reuse", offer });
    expect(
      macSetupTarget({
        ...input,
        list: { ...list, bookings: [first, EMPTY_BOOKING] },
        offers: [offer, ...input.offers],
      }),
    ).toEqual({ kind: "reuse", offer });
  });
  it("requires a current zero-cost offer, exact generation and matching payer", () => {
    for (const offers of [
      [],
      [TERM_OFFER],
      [{ ...REUSE_OFFER, generation: 1 }],
      [
        {
          ...REUSE_OFFER,
          payer: { kind: "team" as const, id: input.payer.id },
        },
      ],
    ]) {
      expect(macSetupTarget({ ...input, offers })).toBeNull();
    }
    expect(
      macSetupTarget({ ...input, payer: { ...input.payer, id: "other" } }),
    ).toEqual({ kind: "book" });
  });
  it("does not interpret incomplete reads as a request for a purchase", () => {
    expect(macSetupTarget({ ...input, offers: undefined })).toBeNull();
    expect(
      macSetupTarget({ ...input, list: { sandboxes: [], bookings: [] } }),
    ).toBeNull();
    expect(
      macSetupTarget({
        ...input,
        list: { sandboxes: [], bookings: [] },
        offers: [],
      }),
    ).toEqual({ kind: "book" });
    expect(macSetupTarget({ ...input, list: { sandboxes: [] } })).toBeNull();
  });
});

describe("macOS setup composer chip", () => {
  const booking = {
    ...row.booking,
    paidUntil: new Date(2027, 0, 3, 18, 5).getTime(),
    workCutoffAt: new Date(2027, 0, 3, 18, 0).getTime(),
  };
  it("names the selected Mac and follows the paid-until time after renewal", () => {
    const mac = { displayName: "ios-app", booking };
    expect(macSetupChipLabel(mac)).toBe(
      "ios-app · macOS · M6 · booked until 3 Jan, 18:05",
    );
    expect(
      macSetupChipLabel({
        ...mac,
        booking: {
          ...booking,
          paidUntil: new Date(2027, 0, 4, 18, 5).getTime(),
        },
      }),
    ).toBe("ios-app · macOS · M6 · booked until 4 Jan, 18:05");
  });
  it("leaves the existing label alone without a paid-until time", () => {
    expect(macSetupChipLabel({ displayName: "nightly" })).toBeNull();
    expect(
      macSetupChipLabel({
        displayName: "nightly",
        booking: { ...booking, paidUntil: null },
      }),
    ).toBeNull();
  });
});

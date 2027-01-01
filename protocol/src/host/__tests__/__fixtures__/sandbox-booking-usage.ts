// A capture on Jan 15 UTC and a full return on Jan 16, with no sandbox.
const capture = {
  termId: "term-7",
  receiptId: "receipt-7",
  kind: "capture",
  effectiveAtMs: 1_800_000_000_000,
  amountMc: 31_983,
} as const;
const returned = {
  ...capture,
  kind: "return",
  effectiveAtMs: 1_800_086_400_000,
  amountMc: -31_983,
} as const;

// The signed totals include the booking exactly once, even at 2.1.
export const LEGACY_USAGE = {
  window: { fromAtMs: 1_799_971_200_000, toAtMs: 1_800_144_000_000 },
  coverage: "complete",
  sortedBy: "charge",
  nextCursor: null,
  totals: {
    sandboxCount: 0,
    settledAmountMc: 0,
    days: [
      { date: "2027-01-15", settledAmountMc: 31_983 },
      { date: "2027-01-16", settledAmountMc: -31_983 },
    ],
  },
  sandboxes: [],
} as const;

export const BOOKING_USAGE = {
  ...LEGACY_USAGE,
  bookings: [{
    bookingId: "booking-7",
    settledAmountMc: 0,
    events: [capture, returned],
  }],
} as const;

// Jan 16 alone. todayYoursMillicredits is gross on both HTTP versions.
export const LEGACY_COST = {
  sandboxes: [],
  awakeBurnMillicreditsPerHour: 0,
  todayYoursMillicredits: 0,
  todayByEnvironment: [],
} as const;

// Only the signed net includes the return. No new charge was made today.
export const RETURN_DAY_COST = {
  ...LEGACY_COST,
  version: 2,
  todayYoursNetMillicredits: -31_983,
  bookings: [{
    bookingId: "booking-7",
    settledAmountMc: -31_983,
    events: [returned],
  }],
} as const;

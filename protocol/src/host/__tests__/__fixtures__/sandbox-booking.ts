import { SANDBOX_MAC_ROW_WIRE } from "./sandbox-macos-routes";

// Literal wire examples, independent of the parsers and of live prices.
const payer = { kind: "user", id: "person-1" } as const;
const model = "m6-12c-32g";
const region = "eu-central-prg-1";
const priceRevision = "2027-01-01";

// The older route fixture includes a transport diagnostic outside SandboxSummary.
const { degradedHop: _degradedHop, ...macRow } = SANDBOX_MAC_ROW_WIRE;

export const BOOKED_MAC_ROW = {
  ...macRow,
  region,
  regionLabel: "Prague",
  cpus: 12,
  memoryMb: 32_768,
  diskMb: 120_832,
  createdAt: 1_800_000_000_000,
  lastTransitionAt: 1_800_000_010_000,
  booking: {
    bookingId: "booking-1",
    payer,
    generation: 2,
    status: "active",
    sandboxId: SANDBOX_MAC_ROW_WIRE.id,
    model,
    region,
    termDays: 1,
    priceRevision,
    amountMc: 31_983,
    paidUntil: 1_800_086_400_000,
    workCutoffAt: 1_800_086_100_000,
    autoRenew: true,
    autoRenewChangeUntil: 1_800_085_800_000,
    returns: [],
  },
} as const;

export const EMPTY_BOOKING = {
  bookingId: "booking-2",
  payer,
  generation: 3,
  status: "active",
  sandboxId: null,
  model,
  region,
  termDays: 30,
  priceRevision,
  amountMc: 674_945,
  paidUntil: 1_802_592_000_000,
  workCutoffAt: 1_802_591_700_000,
  autoRenew: false,
  autoRenewChangeUntil: 1_802_591_400_000,
  returns: [],
} as const;

export const TERM_OFFER = {
  kind: "purchase",
  payer,
  model,
  region,
  termDays: 1,
  priceRevision,
  amountMc: 31_983,
  prepaid: true,
  expiresAt: 1_800_000_120_000,
} as const;

export const PURCHASE_REQUEST = {
  os: "macos",
  clientRequestId: "request-3",
  displayName: "build-mac",
  environmentId: null,
  quote: TERM_OFFER,
  autoRenew: true,
} as const;

export const REUSE_REQUEST = {
  os: "macos",
  clientRequestId: "request-4",
  displayName: "reuse-mac",
  environmentId: null,
  quote: {
    kind: "reuse",
    bookingId: EMPTY_BOOKING.bookingId,
    generation: EMPTY_BOOKING.generation,
    payer,
  },
} as const;

export const PENDING_BOOKING = {
  operation: {
    status: "pending",
    kind: "purchase",
    step: "reserving",
    payer,
    clientRequestId: PURCHASE_REQUEST.clientRequestId,
    bookingId: "booking-3",
  },
} as const;

export const BOOKING_LIST = {
  sandboxes: [BOOKED_MAC_ROW],
  bookings: [EMPTY_BOOKING],
} as const;

export const BOOKING_CATALOGUE = {
  providers: [],
  termOffers: [TERM_OFFER],
} as const;

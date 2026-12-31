/**
 * What the web dashboard and the apps share to draw "credit left": the words,
 * and when to read it from the server again.
 */
import type { CreditOffer } from "./credit-offers";
import type {
  AuthenticatedUserCampaignCredit,
  AuthenticatedUserCreditLeft,
  AuthenticatedUserTeamCreditLeft,
} from "./registry";

export type CreditLeftLine = AuthenticatedUserCreditLeft["lines"][number];
export type CreditLeftPart = CreditLeftLine["parts"][number];

/** Trial credit is about to end from this many days before its end. */
const TRIAL_ENDS_SOON_DAYS = 2;

export const CREDIT_LEFT_LINE_TITLES: Record<CreditLeftLine["pays"], string> = {
  model: "Only for model use",
  sandbox: "Only for sandboxes",
  any: "For anything",
};

/** Under the title of the line that pays for either. */
export const CREDIT_FOR_ANYTHING_USES =
  "Can be used on model use and sandboxes.";

/** The two parts of what a member has left on a team's account. */
export const TEAM_CREDIT_TITLES = {
  seat: "With your seat",
  budget: "Your budget",
} as const;

/** Over what the team's own account has left, where a member sees it. */
export const TEAM_SHARED_CREDIT_TITLE = "The team's shared credit";
export const TEAM_SHARED_CREDIT_LIMIT =
  "Your own use of it is limited to your budget.";

const KIND_WORDS: Record<CreditLeftLine["pays"], string> = {
  model: "Model use",
  sandbox: "Sandboxes",
  any: CREDIT_LEFT_LINE_TITLES.any,
};

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const dayFormat = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "short",
});

/** "1 Feb", in the reader's own language and time zone. */
function creditDay(at: string): string {
  return dayFormat.format(Date.parse(at));
}

function count(amount: number, unit: string): string {
  return `${String(amount)} ${unit}${amount === 1 ? "" : "s"}`;
}

/** Rounded down, so the words never promise time the credit does not have. */
function endsIn(endsAt: string, now: number): string {
  const left = Date.parse(endsAt) - now;
  if (left >= DAY_MS)
    return `ends in ${count(Math.floor(left / DAY_MS), "day")}`;
  if (left >= HOUR_MS) {
    return `ends in ${count(Math.floor(left / HOUR_MS), "hour")}`;
  }
  return "ends in under an hour";
}

function sumCredits(amounts: readonly number[]): number {
  return Math.round(amounts.reduce((sum, left) => sum + left, 0) * 100) / 100;
}

/**
 * The credit left at `now`: a record is read now and then, and credit that has
 * ended since is no longer there to spend.
 */
export function creditLeftAt(
  creditLeft: AuthenticatedUserCreditLeft,
  now: number,
): AuthenticatedUserCreditLeft {
  const lines = creditLeft.lines.map((line) => {
    const parts = line.parts.filter(
      (part) => part.endsAt === null || Date.parse(part.endsAt) > now,
    );
    return { ...line, parts, left: sumCredits(parts.map((part) => part.left)) };
  });
  return { total: sumCredits(lines.map((line) => line.left)), lines };
}

/**
 * What a line is made of: "$5 trial, ends in 9 days. $12 plan, new amount on
 * 1 Feb." The amount of a single part is the line's own, which stands above it:
 * "Bundle, never ends."
 */
export function creditPartsText(
  parts: readonly CreditLeftPart[],
  now: number,
  formatAmount: (credits: number) => string,
): string {
  if (parts.length === 1) {
    const [{ source, name }] = parts;
    const label = name ?? `${source[0].toUpperCase()}${source.slice(1)}`;
    return `${label}, ${partDate(parts[0], now)}.`;
  }
  return parts
    .map(
      (part) =>
        `${formatAmount(part.left)} ${part.name ?? part.source}, ${partDate(part, now)}.`,
    )
    .join(" ");
}

function partDate(part: CreditLeftPart, now: number): string {
  if (part.renewsAt !== null)
    return `new amount on ${creditDay(part.renewsAt)}`;
  return part.endsAt === null ? "never ends" : endsIn(part.endsAt, now);
}

/** Under "With your seat"; null when the seat's credit does not start again. */
export function seatCreditText(
  seat: AuthenticatedUserTeamCreditLeft["seat"],
): string | null {
  return seat.renewsAt === null
    ? null
    : `New amount on ${creditDay(seat.renewsAt)}.`;
}

/** Under "Your budget": "Of your $100 budget. Starts again on 1 Feb." */
export function budgetText(
  budget: AuthenticatedUserTeamCreditLeft["budget"],
  formatAmount: (credits: number) => string,
): string {
  const of = `Of your ${formatAmount(budget.of)} budget.`;
  return budget.renewsAt === null
    ? of
    : `${of} Starts again on ${creditDay(budget.renewsAt)}.`;
}

/** What the small version adds to its one number. */
export interface CreditLeftWarnings {
  /** The number itself is what runs low, so no note repeats it. */
  readonly totalLow: boolean;
  readonly notes: readonly string[];
}

/**
 * Which kinds of use run low, then the trial credit that is about to end. A
 * kind whose own credit is used up is named only when nothing else pays it. A
 * low kind comes with what is left for anything, which it can use too.
 */
export function creditLeftWarnings(
  creditLeft: AuthenticatedUserCreditLeft,
  now: number,
  formatAmount: (credits: number) => string,
): CreditLeftWarnings {
  const { total, lines } = creditLeft;
  const forAnything = lines.find((line) => line.pays === "any")?.left ?? 0;
  const low = lines.filter(
    (line) =>
      line.low && (line.pays === "any" || line.left > 0 || forAnything === 0),
  );
  const named = low.filter((line) => line.left !== total);
  const amounts = lines
    .filter(
      (line) =>
        named.includes(line) ||
        (named.length > 0 && line.pays === "any" && line.left > 0),
    )
    .map((line) => `${KIND_WORDS[line.pays]}: ${formatAmount(line.left)} left`);
  const trial = trialNote(creditLeft, now, formatAmount);
  return {
    totalLow: low.length > named.length,
    notes: [
      ...(amounts.length > 0 ? [amounts.join(", ")] : []),
      ...(trial === null ? [] : [trial]),
    ],
  };
}

/** The trial credit that ends first, once that is near: other trial credit can last longer. */
function trialNote(
  { total, lines }: AuthenticatedUserCreditLeft,
  now: number,
  formatAmount: (credits: number) => string,
): string | null {
  const ending = lines
    .flatMap((line) => line.parts)
    .flatMap(({ source, left, endsAt }) =>
      source === "trial" &&
      endsAt !== null &&
      Date.parse(endsAt) - now <= TRIAL_ENDS_SOON_DAYS * DAY_MS
        ? [{ left, endsAt, at: Date.parse(endsAt) }]
        : [],
    )
    .sort((a, b) => a.at - b.at);
  if (ending.length === 0) return null;
  const [first] = ending;
  const ends = endsIn(first.endsAt, now);
  const left = sumCredits(
    ending.filter((part) => part.at === first.at).map((part) => part.left),
  );
  return left === total
    ? `Trial credit ${ends}`
    : `Trial credit: ${formatAmount(left)} left, ${ends}`;
}

/** The small version's warnings for a member: their budget, once it is low. */
export function teamCreditLeftWarnings(
  { total, budget }: AuthenticatedUserTeamCreditLeft,
  formatAmount: (credits: number) => string,
): CreditLeftWarnings {
  const totalLow = budget.low && budget.left === total;
  return {
    totalLow,
    notes:
      budget.low && !totalLow
        ? [
            `${TEAM_CREDIT_TITLES.budget}: ${formatAmount(budget.left)} of ${formatAmount(budget.of)} left`,
          ]
        : [],
  };
}

/** When some of it next ends or starts again; null when none of it does. */
export function creditLeftChangesAt(
  creditLeft: AuthenticatedUserCreditLeft,
): number | null {
  return firstOf(creditDates(creditLeft));
}

/** The same, for a member's own share and what the team's account has. */
export function teamCreditLeftChangesAt({
  seat,
  budget,
  account,
}: AuthenticatedUserTeamCreditLeft): number | null {
  return firstOf([
    seat.renewsAt,
    budget.renewsAt,
    ...(account === undefined ? [] : creditDates(account)),
  ]);
}

function creditDates({
  lines,
}: AuthenticatedUserCreditLeft): (string | null)[] {
  return lines.flatMap((line) =>
    line.parts.flatMap((part) => [part.endsAt, part.renewsAt]),
  );
}

function firstOf(dates: readonly (string | null)[]): number | null {
  const times = dates.flatMap((at) => (at === null ? [] : [Date.parse(at)]));
  return times.length === 0 ? null : Math.min(...times);
}

/** A balance beside the claimed offers it counts, as the server sends the two. */
export interface BalanceWithOffers {
  readonly creditLeft?: AuthenticatedUserCreditLeft;
  readonly campaignCredits?: readonly AuthenticatedUserCampaignCredit[];
}

/** Whether what is left of this offer is in the balance. */
export function countsOffer(
  balance: BalanceWithOffers | undefined,
  offerId: string,
): boolean {
  return (
    balance?.creditLeft !== undefined &&
    (balance.campaignCredits ?? []).some(
      (credit) => credit.campaignId === offerId,
    )
  );
}

/**
 * Whether the balance does not count an offer listed as claimed yet: the list
 * shows a claim at once, and its credit exists a moment later.
 */
export function missesClaimedOffer(
  balance: BalanceWithOffers | undefined,
  offers: readonly Pick<CreditOffer, "id" | "claim" | "endsAt">[],
  now: number,
): boolean {
  return (
    balance?.creditLeft !== undefined &&
    offers.some(
      (offer) =>
        offer.claim === "active" &&
        Date.parse(offer.endsAt) > now &&
        !countsOffer(balance, offer.id),
    )
  );
}

/** The waits before each read of `readBalanceUntil`: about 10 seconds together. */
const BALANCE_READ_WAITS_MS = [0, 1_000, 2_000, 3_000, 4_000];

/**
 * Reads the balance again until `settled` accepts it, a few times at most: a
 * claim or a payment is in it only once the server has added it.
 */
export async function readBalanceUntil<T>(
  read: () => Promise<T>,
  settled: (balance: T) => boolean,
): Promise<void> {
  for (const wait of BALANCE_READ_WAITS_MS) {
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    if (settled(await read())) return;
  }
}

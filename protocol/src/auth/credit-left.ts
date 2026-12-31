/**
 * The words and the two thresholds of "credit left", one place for the server
 * that computes it and the web dashboard and apps that draw it.
 */
import type {
  AuthenticatedUserCreditLeft,
  AuthenticatedUserTeamCreditLeft,
} from "./registry";

export type CreditLeftLine = AuthenticatedUserCreditLeft["lines"][number];
export type CreditLeftPart = CreditLeftLine["parts"][number];

/** Credit is low once this much of what was given is used, the share a spending limit first warns at. */
const CREDIT_LOW_USED_PERCENT = 80;

/** Trial credit is about to end from this many days before its end. */
export const TRIAL_ENDS_SOON_DAYS = 2;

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

const KIND_WORDS = { model: "Model use", sandbox: "Sandboxes" } as const;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const dayFormat = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "short",
});

/** "1 Feb", in the reader's own language and time zone. */
export function creditDay(at: string): string {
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

/** Counted in whole cents: 80% of $3 is not exactly 2.4 as a decimal number. */
export function isCreditLow(left: number, given: number): boolean {
  const givenCents = Math.round(given * 100);
  const usedCents = givenCents - Math.round(left * 100);
  return (
    givenCents > 0 && usedCents * 100 >= givenCents * CREDIT_LOW_USED_PERCENT
  );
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

/** "$5 trial, ends in 9 days", or "$12 plan, new amount on 1 Feb". */
export function creditPartText(
  part: CreditLeftPart,
  now: number,
  formatAmount: (credits: number) => string,
): string {
  const credit = `${formatAmount(part.left)} ${part.name ?? part.source}`;
  if (part.renewsAt !== null) {
    return `${credit}, new amount on ${creditDay(part.renewsAt)}`;
  }
  if (part.endsAt !== null) return `${credit}, ${endsIn(part.endsAt, now)}`;
  return `${credit}, never ends`;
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

/**
 * What the small version says under its one number: which kind of use is
 * running low, then the trial credit that is about to end. Empty when neither.
 * A kind whose own credit is used up is named only when nothing else pays it.
 */
export function creditLeftNotes(
  creditLeft: AuthenticatedUserCreditLeft,
  now: number,
  formatAmount: (credits: number) => string,
): readonly string[] {
  const notes: string[] = [];
  const forAnything =
    creditLeft.lines.find((line) => line.pays === "any")?.left ?? 0;
  const low = creditLeft.lines.flatMap((line) =>
    line.pays !== "any" && line.low && (line.left > 0 || forAnything === 0)
      ? [`${KIND_WORDS[line.pays]}: ${formatAmount(line.left)} left`]
      : [],
  );
  if (low.length > 0) {
    notes.push(
      forAnything > 0
        ? `${low.join(", ")}, then the ${formatAmount(forAnything)} for anything`
        : low.join(", "),
    );
  }
  const endingTrial = creditLeft.lines
    .flatMap((line) => line.parts)
    .flatMap((part) =>
      part.source === "trial" &&
      part.endsAt !== null &&
      Date.parse(part.endsAt) - now <= TRIAL_ENDS_SOON_DAYS * DAY_MS
        ? [{ left: part.left, endsAt: part.endsAt }]
        : [],
    )
    .sort((a, b) => Date.parse(a.endsAt) - Date.parse(b.endsAt));
  if (endingTrial.length > 0) {
    const left = sumCredits(endingTrial.map((part) => part.left));
    notes.push(
      `Trial credit: ${formatAmount(left)} left, ${endsIn(endingTrial[0].endsAt, now)}`,
    );
  }
  return notes;
}

/** The small version's second line for a member: their budget, once it is low. */
export function teamCreditLeftNotes(
  creditLeft: AuthenticatedUserTeamCreditLeft,
  formatAmount: (credits: number) => string,
): readonly string[] {
  const { left, of } = creditLeft.budget;
  return isCreditLow(left, of)
    ? [
        `${TEAM_CREDIT_TITLES.budget}: ${formatAmount(left)} of ${formatAmount(of)} left`,
      ]
    : [];
}

/**
 * What an account has left. `CreditLeftView` is the full version, on
 * Settings ▸ Billing and the Traycer provider card; `CreditLeftSummary` is the
 * small one, in the header popover's account cards. The server computes the
 * amounts and `@traycer/protocol/auth/credit-left` holds the words, so the app
 * and the web dashboard say the same.
 *
 * The installed mobile app shows no `$` (see `formatCreditsPlain`): a figure
 * names its unit there, and a sentence beside a figure gives the bare number.
 */
import type {
  AuthenticatedUserCreditLeft,
  AuthenticatedUserTeamCreditLeft,
} from "@traycer/protocol/auth";
import {
  CREDIT_FOR_ANYTHING_USES,
  CREDIT_LEFT_LINE_TITLES,
  TEAM_CREDIT_TITLES,
  TEAM_SHARED_CREDIT_LIMIT,
  TEAM_SHARED_CREDIT_TITLE,
  budgetText,
  creditLeftAt,
  creditLeftChangedAt,
  creditLeftWarnings,
  creditPartsText,
  seatCreditText,
  teamCreditLeftChangedAt,
  teamCreditLeftWarnings,
  type CreditLeftLine,
  type CreditLeftWarnings,
} from "@traycer/protocol/auth/credit-left";
import type { ReactNode } from "react";
import { CREDITS_PAGE } from "@/components/settings/panels/credits-settings.definitions";
import { useRefreshCreditsAtChange } from "@/hooks/auth/use-refresh-credits-at-change";
import {
  formatCreditAmount,
  formatCredits,
  formatCreditsPlain,
  creditPartName,
  type AccountCreditLeft,
} from "@/lib/auth/traycer-subscription-content";
import { showsPlans } from "@/lib/buying/buying-offer";
import { useSampledNow } from "@/lib/relative-time";
import { cn } from "@/lib/utils";

// The usage charts' colours, which `usage-chart-root` defines: the theme's own
// chart colours are greys, and a grey part of the bar reads as an empty one.
const LINE_COLORS: Record<CreditLeftLine["pays"], string> = {
  model: "bg-(--usage-series-1)",
  sandbox: "bg-(--usage-series-3)",
  any: "bg-foreground",
};

export function CreditLeftView({
  account,
  personalTitle,
  updating,
}: {
  readonly account: AccountCreditLeft;
  /** The heading over a personal account's credit; a team's names the team. */
  readonly personalTitle: string;
  /** The amounts disagree with the offers, so none is shown yet. */
  readonly updating: boolean;
}): ReactNode {
  useRefreshCreditsAtChange((now) => accountChangedAt(account, now));
  return account.kind === "personal" ? (
    <AccountCreditLeftView
      title={personalTitle}
      note={null}
      creditLeft={account.creditLeft}
      updating={updating}
      testId="credit-left"
    />
  ) : (
    <MemberCreditLeftView
      teamName={account.teamName}
      creditLeft={account.creditLeft}
    />
  );
}

/** One number, and a line under it only when some of it is low or about to end. */
export function CreditLeftSummary({
  account,
}: {
  readonly account: AccountCreditLeft;
}): ReactNode {
  const now = useSampledNow();
  const installedApp = !showsPlans();
  const amountInText = installedApp ? formatCreditsPlain : formatCredits;
  useRefreshCreditsAtChange((at) => accountChangedAt(account, at));
  let total: number;
  let warnings: CreditLeftWarnings;
  if (account.kind === "personal") {
    const creditLeft = creditLeftAt(account.creditLeft, now);
    total = creditLeft.total;
    warnings = creditLeftWarnings(creditLeft, now, amountInText);
  } else {
    total = account.creditLeft.total;
    warnings = teamCreditLeftWarnings(account.creditLeft, amountInText);
  }
  return (
    <div className="flex flex-col gap-0.5" data-testid="credit-left-summary">
      <span
        className={cn(
          "text-ui-sm font-semibold tabular-nums",
          warnings.totalLow ? "text-warning-foreground" : "text-foreground",
        )}
      >
        {CREDITS_PAGE.remaining(formatCreditAmount(total, installedApp))}
      </span>
      {warnings.notes.map((note) => (
        <span key={note} className="text-ui-xs text-warning-foreground">
          {note}
        </span>
      ))}
    </div>
  );
}

function accountChangedAt(
  account: AccountCreditLeft,
  now: number,
): number | null {
  return account.kind === "personal"
    ? creditLeftChangedAt(account.creditLeft, now)
    : teamCreditLeftChangedAt(account.creditLeft, now);
}

/**
 * A line for each kind of use whose credit adds up to the total; none for a
 * kind with nothing left. A single line is the total, so it repeats neither
 * the amount nor the bar.
 */
function AccountCreditLeftView({
  title,
  note,
  creditLeft,
  updating,
  testId,
}: {
  readonly title: string;
  readonly note: string | null;
  readonly creditLeft: AuthenticatedUserCreditLeft;
  readonly updating: boolean;
  readonly testId: string;
}): ReactNode {
  const now = useSampledNow();
  const installedApp = !showsPlans();
  const { total, lines } = creditLeftAt(creditLeft, now);
  const shown = updating ? [] : lines.filter((line) => line.left > 0);
  const split = shown.length > 1;
  return (
    <div
      className="usage-chart-root flex w-full flex-col gap-3"
      data-testid={testId}
    >
      <div>
        <CreditLeftHeadline
          title={title}
          credits={updating ? null : total}
          unit="in total"
        />
        {note === null ? null : (
          <p className="mt-0.5 text-ui-xs text-muted-foreground">{note}</p>
        )}
      </div>
      {split ? (
        // Decoration for the lines below, which already say it.
        <div aria-hidden="true" className="flex h-1.5 w-full gap-0.5">
          {shown.map((line) => (
            <div
              key={line.pays}
              className={cn(
                "h-full min-w-1 basis-0 first:rounded-l-full last:rounded-r-full",
                LINE_COLORS[line.pays],
              )}
              style={{ flexGrow: line.left }}
            />
          ))}
        </div>
      ) : null}
      {shown.length === 0 ? null : (
        <ul className="flex flex-col gap-3">
          {shown.map((line) => (
            <CreditLeftRow
              key={line.pays}
              title={CREDIT_LEFT_LINE_TITLES[line.pays]}
              color={split ? LINE_COLORS[line.pays] : null}
              credits={split ? line.left : null}
            >
              {line.pays === "any" ? <p>{CREDIT_FOR_ANYTHING_USES}</p> : null}
              <p>
                {creditPartsText(
                  line.parts.map((part) => ({
                    ...part,
                    name: creditPartName(part, installedApp),
                  })),
                  now,
                  installedApp ? formatCreditsPlain : formatCredits,
                )}
              </p>
            </CreditLeftRow>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * What the reader can still use on a team's account, as one number in two
 * parts, over what the team's account itself has left.
 */
function MemberCreditLeftView({
  teamName,
  creditLeft,
}: {
  readonly teamName: string;
  readonly creditLeft: AuthenticatedUserTeamCreditLeft;
}): ReactNode {
  const amountInText = showsPlans() ? formatCredits : formatCreditsPlain;
  const { total, seat, budget, account } = creditLeft;
  const seatText = seatCreditText(seat);
  // A budget of nothing is still one the team's admin set.
  const budgetSet = budget.renewsAt !== null;
  return (
    <div className="flex w-full flex-col gap-3" data-testid="credit-left">
      <CreditLeftHeadline
        title={`Your credit in ${teamName}`}
        credits={total}
        unit="left"
      />
      {seat.left > 0 || budgetSet ? (
        <ul className="flex flex-col gap-3">
          {seat.left > 0 ? (
            <CreditLeftRow
              title={TEAM_CREDIT_TITLES.seat}
              color={null}
              credits={seat.left}
            >
              {seatText === null ? null : <p>{seatText}</p>}
            </CreditLeftRow>
          ) : null}
          {budgetSet ? (
            <CreditLeftRow
              title={TEAM_CREDIT_TITLES.budget}
              color={null}
              credits={budget.left}
            >
              <p>{budgetText(budget, amountInText)}</p>
              {budget.of > 0 ? (
                // Decoration for the two figures above, which already say it.
                <div
                  aria-hidden="true"
                  className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-foreground/15"
                >
                  <div
                    className="h-full rounded-full bg-primary"
                    style={{
                      width: `${String(Math.min(100, (budget.left / budget.of) * 100))}%`,
                    }}
                  />
                </div>
              ) : null}
            </CreditLeftRow>
          ) : null}
        </ul>
      ) : null}
      {account === undefined ? null : (
        <div className="border-t border-border/60 pt-3">
          <AccountCreditLeftView
            title={TEAM_SHARED_CREDIT_TITLE}
            note={TEAM_SHARED_CREDIT_LIMIT}
            creditLeft={account}
            updating={false}
            testId="team-credit-left"
          />
        </div>
      )}
    </div>
  );
}

function CreditLeftHeadline({
  title,
  credits,
  unit,
}: {
  readonly title: string;
  /** Null while the total is not known yet. */
  readonly credits: number | null;
  readonly unit: string;
}): ReactNode {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-3">
      <p className="min-w-0 text-ui-sm font-medium text-foreground wrap-anywhere">
        {title}
      </p>
      {credits === null ? (
        <p className="text-ui-xs text-muted-foreground">Updating…</p>
      ) : (
        <p className="text-ui-xs text-muted-foreground">
          <span className="text-title-md font-semibold tabular-nums text-foreground">
            {formatCreditAmount(credits, !showsPlans())}
          </span>{" "}
          {unit}
        </p>
      )}
    </div>
  );
}

function CreditLeftRow({
  title,
  color,
  credits,
  children,
}: {
  readonly title: string;
  /** The line's colour in the bar above; null when it is not in one. */
  readonly color: string | null;
  /** Null when the headline above already is this line's amount. */
  readonly credits: number | null;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <li>
      <div className="flex items-baseline justify-between gap-3 text-ui-sm font-medium text-foreground">
        <span className="flex min-w-0 items-center gap-2">
          {color === null ? null : (
            <span
              aria-hidden="true"
              className={cn("size-2 shrink-0 rounded-full", color)}
            />
          )}
          {title}
        </span>
        {credits === null ? null : (
          <span className="shrink-0 tabular-nums">
            {formatCreditAmount(credits, !showsPlans())}
          </span>
        )}
      </div>
      <div
        className={cn(
          "mt-0.5 text-ui-xs text-muted-foreground",
          color !== null && "pl-4",
        )}
      >
        {children}
      </div>
    </li>
  );
}

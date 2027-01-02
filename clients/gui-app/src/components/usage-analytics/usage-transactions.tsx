import { useMemo, type ReactNode } from "react";
import type { CreditTransaction } from "@traycer/protocol/auth/credit-transactions";
import type { CreditTransactionsRequest } from "@traycer-clients/shared/auth/credit-transactions";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAuthListCreditTransactions } from "@/hooks/auth/use-credit-transactions-query";
import type { UsageSummaryWindowDays } from "@/hooks/usage-analytics/use-usage-summary-query";
import { formatTransactionAmount } from "@/lib/auth/traycer-subscription-content";
import { showsPlans } from "@/lib/buying/buying-offer";
import { useSampledNow } from "@/lib/relative-time";
import { lastNCalendarDays } from "@/lib/usage-analytics/day-window";
import {
  calendarToday,
  chosenTransactionPeriod,
  trailingTransactionPeriod,
  type TransactionDates,
} from "@/lib/usage-analytics/transaction-period";
import { USAGE_WINDOW_OPTIONS } from "@/lib/usage-analytics/usage-window-options";
import { getViewerTimeZone } from "@/lib/usage-analytics/viewer-timezone";

const CUSTOM_DATES = "custom";

interface UsageTransactionsProps {
  /** The days the other panes cover, which this one opens on. */
  readonly windowDays: UsageSummaryWindowDays;
  readonly onWindowDaysChange: (windowDays: UsageSummaryWindowDays) => void;
  /** Days of the person's own choice, in place of `windowDays`. */
  readonly dates: TransactionDates | null;
  readonly onDatesChange: (dates: TransactionDates | null) => void;
  /** Whose credit this is, where the picker's own name says something else. */
  readonly note: string | null;
}

/** What was taken from the signed-in person's credit, newest first. */
export function UsageTransactions(props: UsageTransactionsProps): ReactNode {
  const { windowDays, dates } = props;
  const now = useSampledNow();
  const timeZone = getViewerTimeZone();
  const period =
    dates === null
      ? trailingTransactionPeriod(windowDays, timeZone, now)
      : chosenTransactionPeriod(dates, timeZone, now);
  return (
    <>
      <PeriodPicker {...props} timeZone={timeZone} now={now} />
      {props.note === null ? null : (
        <p className="text-ui-sm text-muted-foreground">{props.note}</p>
      )}
      <p className="text-ui-xs text-muted-foreground">
        Listed by the day they were charged, not the day of use.
      </p>
      {period.kind === "invalid" ? (
        <p role="status" className="text-ui-sm text-muted-foreground">
          {period.message}
        </p>
      ) : (
        <TransactionList
          from={period.from}
          to={period.to}
          timeZone={timeZone}
        />
      )}
    </>
  );
}

function PeriodPicker(
  props: UsageTransactionsProps & {
    readonly timeZone: string;
    readonly now: number;
  },
): ReactNode {
  const { windowDays, dates, onDatesChange, timeZone, now } = props;
  const today = calendarToday(timeZone, now);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Tabs
        value={dates === null ? String(windowDays) : CUSTOM_DATES}
        onValueChange={(value) => {
          if (value === CUSTOM_DATES) {
            const from = lastNCalendarDays(windowDays, timeZone, now)[0];
            onDatesChange({ from, to: today });
            return;
          }
          const option = USAGE_WINDOW_OPTIONS.find(
            (entry) => String(entry.value) === value,
          );
          if (option === undefined) return;
          onDatesChange(null);
          props.onWindowDaysChange(option.value);
        }}
      >
        <TabsList aria-label="Window" size="wrap">
          {USAGE_WINDOW_OPTIONS.map((option) => (
            <TabsTrigger key={option.value} value={String(option.value)}>
              {option.label}
            </TabsTrigger>
          ))}
          <TabsTrigger value={CUSTOM_DATES}>Custom dates</TabsTrigger>
        </TabsList>
      </Tabs>
      {dates === null ? null : (
        <>
          <DateField
            label="From"
            value={dates.from}
            max={today}
            onChange={(from) => onDatesChange({ ...dates, from })}
          />
          <DateField
            label="To"
            value={dates.to}
            max={today}
            onChange={(to) => onDatesChange({ ...dates, to })}
          />
        </>
      )}
    </div>
  );
}

function DateField(props: {
  readonly label: string;
  readonly value: string;
  readonly max: string;
  readonly onChange: (value: string) => void;
}): ReactNode {
  return (
    <label className="flex items-center gap-1.5 text-ui-xs text-muted-foreground">
      {props.label}
      <Input
        type="date"
        size="sm"
        className="w-auto"
        value={props.value}
        max={props.max}
        onChange={(event) => props.onChange(event.target.value)}
      />
    </label>
  );
}

function TransactionList(
  props: Pick<CreditTransactionsRequest, "from" | "to"> & {
    readonly timeZone: string;
  },
): ReactNode {
  const list = useAuthListCreditTransactions({
    from: props.from,
    to: props.to,
  });
  if (list.data === undefined) {
    return list.isError ? (
      <TeamReadFailed
        message="Couldn't read your transactions."
        onRetry={() => void list.refetch()}
      />
    ) : (
      <div className="flex items-center gap-2 py-8 text-ui-sm text-muted-foreground">
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
        />
        Loading transactions…
      </div>
    );
  }
  // A read in flight still carries the last one's error, and may be of the other
  // kind, so neither line is said before a read ends.
  const settled = !list.isFetching;
  return (
    <>
      {settled && list.isRefetchError ? (
        <TeamReadFailed
          message="Couldn't refresh your transactions."
          onRetry={() => void list.refetch()}
        />
      ) : null}
      {list.data.length === 0 ? (
        <p className="text-ui-sm text-muted-foreground">
          No transactions in this period.
        </p>
      ) : (
        <TransactionTable transactions={list.data} timeZone={props.timeZone} />
      )}
      {settled && list.isFetchNextPageError ? (
        <p role="alert" className="text-ui-sm text-muted-foreground">
          Couldn&apos;t load more transactions.
        </p>
      ) : null}
      {list.hasNextPage ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="self-start"
          disabled={list.isFetchingNextPage}
          onClick={() => void list.fetchNextPage()}
        >
          {list.isFetchingNextPage ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          ) : null}
          Show more
        </Button>
      ) : null}
    </>
  );
}

/** The moment it was posted, which a narrow column breaks after the day alone. */
function postedAt(createdAt: string, format: Intl.DateTimeFormat): string {
  return format.format(Date.parse(createdAt)).replace(/([^,])\s/g, "$1\u00a0");
}

function TransactionTable(props: {
  readonly transactions: readonly CreditTransaction[];
  /** The one the period's days are counted in. */
  readonly timeZone: string;
}): ReactNode {
  const installedApp = !showsPlans();
  const { timeZone } = props;
  const postedFormat = useMemo(
    () =>
      new Intl.DateTimeFormat(undefined, {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        timeZone,
      }),
    [timeZone],
  );
  return (
    <table
      className="w-full border-collapse text-ui-sm"
      data-testid="usage-transactions"
    >
      <thead>
        <tr className="border-b border-border/60 text-left text-ui-xs text-muted-foreground">
          <th scope="col" className="py-1.5 pr-3 font-medium">
            Date
          </th>
          <th scope="col" className="py-1.5 pr-3 font-medium sm:w-1/2">
            Used for
          </th>
          <th scope="col" className="py-1.5 pr-3 font-medium">
            Paid from
          </th>
          <th scope="col" className="py-1.5 text-right font-medium">
            Amount
          </th>
        </tr>
      </thead>
      <tbody>
        {props.transactions.map((transaction) => (
          <TransactionRow
            key={transaction.id}
            transaction={transaction}
            postedFormat={postedFormat}
            installedApp={installedApp}
          />
        ))}
      </tbody>
    </table>
  );
}

function TransactionRow(props: {
  readonly transaction: CreditTransaction;
  readonly postedFormat: Intl.DateTimeFormat;
  readonly installedApp: boolean;
}): ReactNode {
  const { transaction, postedFormat, installedApp } = props;
  // Only a finished one was charged; any other amount is not a charge yet.
  const charged = transaction.status === "SUCCESS";
  return (
    <tr className="border-b border-border/40 align-top last:border-b-0">
      <td className="py-1.5 pr-3 text-muted-foreground sm:whitespace-nowrap">
        {postedAt(transaction.createdAt, postedFormat)}
      </td>
      {/* `wrap-anywhere`: one unbroken word of a request or a source's name
          would otherwise widen the table past a phone. */}
      <td className="py-1.5 pr-3 wrap-anywhere text-foreground">
        {transaction.name} <TransactionStatus status={transaction.status} />
        {transaction.userQuery === null ? null : (
          // `w-0 min-w-full`: as wide as the column, and never what widens it.
          <p className="line-clamp-1 w-0 min-w-full text-ui-xs text-muted-foreground">
            {transaction.userQuery}
          </p>
        )}
      </td>
      <td className="py-1.5 pr-3 whitespace-pre-line wrap-anywhere text-muted-foreground">
        {charged ? transactionSources(transaction.sources, installedApp) : null}
      </td>
      <td className="py-1.5 text-right tabular-nums font-medium text-foreground">
        {charged
          ? formatTransactionAmount(transaction.amount, installedApp)
          : null}
      </td>
    </tr>
  );
}

function TransactionStatus(props: { readonly status: string }): ReactNode {
  switch (props.status) {
    case "IN_PROGRESS":
      return (
        <Badge variant="muted" size="sm">
          In progress
        </Badge>
      );
    case "FAILED":
      return (
        <Badge variant="destructive" size="sm">
          Failed
        </Badge>
      );
    default:
      return null;
  }
}

/**
 * The installed app shows no price, and no check finds every price in a name
 * that people wrote. Plan and bonus are the server's own fixed words.
 */
function sourceName(
  source: CreditTransaction["sources"][number],
  installedApp: boolean,
): string {
  const fixed = source.kind === "plan" || source.kind === "bonus";
  return fixed || !installedApp ? source.label : "Bundle";
}

/** One source pays the row's amount; several each say their share, a line each. */
function transactionSources(
  sources: CreditTransaction["sources"],
  installedApp: boolean,
): string {
  return sources
    .map((source) => {
      const name = sourceName(source, installedApp);
      return sources.length === 1
        ? name
        : `${name} ${formatTransactionAmount(source.amount, installedApp)}`;
    })
    .join("\n");
}

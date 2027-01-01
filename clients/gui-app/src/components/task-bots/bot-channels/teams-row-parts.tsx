import { ATTEMPT_TONES } from "./attempt-tones";
import type { ReactNode } from "react";
import { ArrowUpRight } from "lucide-react";
import { CONNECTOR_LIST_COPY } from "@traycer/protocol/environment/connector-list";
import {
  AttemptWaysOn,
  ReturnCodeEntry,
} from "@/components/settings/environment/connector-attempt";
import {
  attemptCancel,
  attemptPhase,
  attemptStatus,
} from "@/components/settings/environment/connector-attempt-status";
import { attemptFailure } from "@/components/settings/environment/connector-list-model";
import {
  returnActions,
  returnNotice,
  type ReturnView,
} from "@/components/settings/environment/connector-return-broker";
import type { ServiceRowStatus } from "./service-row";
import type { TeamsRow } from "./teams-row";
import { CopyRequestButton, RowButton } from "./teams-row-buttons";
import { CONNECT_FAILED_LINE, TEAMS_ROW_COPY as COPY } from "./teams-row-copy";
import type { CodeEntry } from "./use-slack-row";
import type { TeamsRowControl } from "./use-teams-row";

const TEAMS = "Teams";
const CONNECTOR = {
  catalogueId: "teams",
  name: TEAMS,
  environment: null,
  connectorsUrl: null,
};
/** What the app says of a failure it has no words for. */
const UNKNOWN_FAILURE = attemptFailure({ failure: null }, CONNECTOR).line;

/** What ✕ on a row ends or puts away. */
export interface TeamsRowEnd {
  readonly label: "Cancel" | "Dismiss";
  readonly disabled: boolean;
  /** Tells whether it went through. */
  readonly run: () => Promise<boolean>;
}

/** What a bot's Teams row says and offers, wherever it is drawn. */
export interface TeamsRowParts {
  readonly status: ServiceRowStatus;
  readonly buttons: ReactNode;
  readonly end: TeamsRowEnd | null;
  readonly below: ReactNode;
}

/** How a trip's row is drawn, and what holds its controls. */
export interface TeamsTripOptions {
  /** A button may stand out as the next step. */
  readonly leads: boolean;
  /** The window holds every control, Cancel too. */
  readonly locked: boolean;
}

/** The browser trip that connects Teams, for the bot it is for. */
export function tripParts(
  teams: TeamsRowControl,
  view: ReturnView,
  code: CodeEntry,
  options: TeamsTripOptions,
): TeamsRowParts {
  const { leads, locked } = options;
  const phase = attemptPhase(view);
  if (phase === "failed") {
    const failure = attemptFailure(view, CONNECTOR);
    return {
      status: {
        text:
          failure.line === UNKNOWN_FAILURE ? CONNECT_FAILED_LINE : failure.line,
        tone: "failed",
      },
      buttons: (
        <>
          {failure.message === null ? null : (
            <CopyRequestButton
              text={failure.message}
              label={CONNECTOR_LIST_COPY.copyMessage}
            />
          )}
          {failure.retry ? (
            <RowButton
              primary={leads}
              disabled={locked}
              onClick={returnActions(view).again}
            >
              {COPY.tryAgain}
            </RowButton>
          ) : null}
        </>
      ),
      end: {
        label: "Dismiss",
        disabled: locked,
        run: () => {
          teams.dismissTrip();
          return Promise.resolve(true);
        },
      },
      below: null,
    };
  }
  const { line, tone } = attemptStatus(
    view,
    phase,
    TEAMS,
    CONNECTOR_LIST_COPY.waiting(TEAMS),
  );
  const status: ServiceRowStatus = {
    text: line,
    tone: ATTEMPT_TONES[tone],
  };
  const cancel = attemptCancel(view);
  const end: TeamsRowEnd | null =
    cancel === null
      ? null
      : {
          label: CONNECTOR_LIST_COPY.cancel,
          disabled: cancel === "waits" || locked,
          run: returnActions(view).cancelAndWait,
        };
  const buttons = code.asked ? null : (
    <AttemptWaysOn
      view={view}
      look="row"
      onEnterCode={code.open}
      onCopyRequest={teams.copyTripRequest}
      onCancel={returnActions(view).cancel}
      locked={locked}
      cancelLocked={locked}
    />
  );
  if (code.view !== null)
    return {
      status,
      buttons,
      end,
      below: (
        <ReturnCodeEntry
          view={view}
          look="row"
          name={TEAMS}
          onBack={code.close}
          locked={locked}
        />
      ),
    };
  const notice = returnNotice(view);
  return {
    status,
    buttons,
    end,
    below: notice && (
      <p role="alert" className="text-ui-xs text-destructive">
        {notice}
      </p>
    ),
  };
}

/** When a team is already live, adding another won't trigger a notification. */
export function pendingTeamWait(row: TeamsRow): string | null {
  return row.note !== null &&
    row.tone === "plain" &&
    row.inTeams?.change !== "asked"
    ? COPY.setupTime
    : null;
}

/** A bot that is in Teams, or on its way there. */
export function standingParts(args: {
  readonly teams: TeamsRowControl;
  readonly row: TeamsRow;
  /** Null where the row has no "Open in Teams". */
  readonly openUrl: string | null;
  readonly disabled: boolean;
  /** A button may stand out as the next step. */
  readonly leads: boolean;
}): TeamsRowParts {
  const { teams, row, openUrl, disabled } = args;
  const { action, detail, end, request } = row;
  const wait = pendingTeamWait(row);
  return {
    status: {
      text: row.line,
      tone: row.tone,
      ...(detail === null ? {} : { detail }),
    },
    buttons: (
      <>
        {request === null ? null : (
          <CopyRequestButton
            text={request}
            label={CONNECTOR_LIST_COPY.copyRequest}
          />
        )}
        {action === null ? null : (
          <RowButton
            primary={args.leads ? action.primary : false}
            disabled={disabled || teams.busy}
            onClick={() => void teams.run(action.step)}
          >
            {action.label}
            {action.step.kind === "open" ? <ArrowUpRight aria-hidden /> : null}
          </RowButton>
        )}
        {openUrl === null ? null : (
          <RowButton
            primary={false}
            disabled={false}
            onClick={() => void teams.run({ kind: "open", url: openUrl })}
          >
            {COPY.openInTeams}
            <ArrowUpRight aria-hidden />
          </RowButton>
        )}
      </>
    ),
    end:
      end === null
        ? null
        : {
            label: end.label,
            disabled:
              disabled || (end.step.kind === "cancel-connection" && teams.busy),
            run: () => teams.run(end.step),
          },
    below:
      row.note === null ? null : (
        <p
          role="status"
          className="order-last basis-full text-ui-xs wrap-anywhere text-muted-foreground"
        >
          {wait === null ? row.note : `${row.note} ${wait}`}
        </p>
      ),
  };
}

/** Nothing is known of the bot in Teams, because the first read failed. */
export function unreadParts(
  unread: NonNullable<TeamsRowControl["unread"]>,
): TeamsRowParts {
  return {
    status: { text: COPY.loadFailed, tone: "failed" },
    buttons: (
      <RowButton primary={false} disabled={false} onClick={unread.retry}>
        {COPY.retry}
      </RowButton>
    ),
    end: null,
    below: null,
  };
}

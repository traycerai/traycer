import type { ConnectorUsageResponse } from "@traycer/protocol/environment/connector-bindings";
import {
  githubUsageLoss,
  GITHUB_USAGE_COPY,
} from "@traycer/protocol/environment/connector-github-usage";
import { useRef, useState, type ReactNode } from "react";
import {
  GITHUB_ACCOUNT_COPY as COPY,
  type GithubConnectorAccount,
} from "@traycer/protocol/environment/connector-installs";
import { CONNECTOR_LIST_COPY } from "@traycer/protocol/environment/connector-list";
import type { GithubSignInLoss } from "@traycer/protocol/environment/github-accounts";
import {
  githubAccountName,
  githubLossLines,
} from "@traycer/protocol/environment/github-account-view";
import { OPEN_OVERLAY_SELECTOR } from "@/components/onboarding/guide-overlays";
import type { GithubConnection } from "@/hooks/environment/use-github-connect";
import { useAppReturn } from "@/hooks/use-app-return";
import { useGithubView } from "@/stores/settings/github-accounts-store";
import {
  useCanEditConfiguration,
  useConfigurationSource,
} from "./configuration-source";
import {
  dismissFailedReturn,
  returnActions,
  type ReturnView,
} from "./connector-return-broker";
import {
  GithubAccountListDialog,
  GithubListExpired,
} from "./github-account-list-dialog";
import { GithubAnswers, GithubDialog } from "./github-dialog";
import { useConfigurationName } from "./mcp-servers-model";

/** What goes with a GitHub user: `login` is the one who goes. */
function GithubLoss(props: {
  readonly loss: GithubSignInLoss;
  readonly login: string;
}): ReactNode {
  const lines = githubLossLines(props.loss, props.login);
  if (lines.length === 0) return null;
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-lg border px-3 py-2.5">
      <h3 className="text-ui-xs font-medium text-muted-foreground">
        {COPY.youLose}
      </h3>
      <ul className="flex min-w-0 flex-col">
        {lines.map((line) => (
          <li key={line} className="py-1 font-medium wrap-anywhere">
            {line}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function GithubDisconnectQuestion(props: {
  readonly usage: ConnectorUsageResponse | undefined;
  readonly account: GithubConnectorAccount;
  readonly returnFocusTo: HTMLElement;
  readonly onClose: () => void;
  readonly onConfirm: () => void;
}): ReactNode {
  const name = githubAccountName(props.account.accountLogin);
  const loss = githubUsageLoss(props.usage, props.account);
  const environment = useConfigurationName();
  return (
    <GithubDialog
      title={COPY.disconnectTitle(name, environment)}
      size="question"
      returnFocusTo={props.returnFocusTo}
      onClose={props.onClose}
      footer={
        <GithubAnswers
          keep={CONNECTOR_LIST_COPY.cancel}
          action={COPY.disconnect}
          pending={false}
          onKeep={props.onClose}
          onAction={props.onConfirm}
        />
      }
    >
      {/* Bots already don't work with an account that is off. */}
      {props.account.status === "connected" ? (
        <p className="text-muted-foreground">
          {loss?.sentence ?? COPY.disconnectCost(name)}
        </p>
      ) : null}
      {loss?.alerts.length ? (
        <div className="flex flex-col gap-1 wrap-anywhere">
          <p>{GITHUB_USAGE_COPY.alerts}</p>
          <p className="whitespace-pre-line">{loss.alerts.join("\n")}</p>
        </div>
      ) : null}
    </GithubDialog>
  );
}

export function GithubUnlinkQuestion(props: {
  readonly loss: GithubSignInLoss & { readonly login: string };
  readonly pending: boolean;
  readonly returnFocusTo: HTMLElement;
  readonly onClose: () => void;
  readonly onConfirm: () => void;
}): ReactNode {
  const { loss, pending } = props;
  return (
    <GithubDialog
      title={COPY.unlinkUserTitle(loss.login)}
      size="question"
      returnFocusTo={props.returnFocusTo}
      onClose={() => {
        if (!pending) props.onClose();
      }}
      footer={
        <GithubAnswers
          keep={CONNECTOR_LIST_COPY.cancel}
          action={COPY.confirmUnlink}
          pending={pending}
          onKeep={props.onClose}
          onAction={props.onConfirm}
        />
      }
    >
      <GithubLoss loss={loss} login={loss.login} />
    </GithubDialog>
  );
}

function GithubSwitchQuestion(props: {
  readonly attempt: ReturnView;
  readonly asked: Extract<ReturnView["state"], { kind: "github-switch" }>;
}): ReactNode {
  const { attempt, asked } = props;
  const { cancel, submit } = returnActions(attempt);
  const pending = attempt.busy;
  const keep = (): void => {
    if (!pending) cancel();
  };
  return (
    <GithubDialog
      title={COPY.switchTitle(asked.to)}
      size="question"
      returnFocusTo={null}
      onClose={keep}
      footer={
        <GithubAnswers
          keep={COPY.keepUser(asked.from)}
          action={COPY.switchConfirm}
          pending={pending}
          onKeep={keep}
          onAction={() => submit({ kind: "github-switch" })}
        />
      }
    >
      <GithubLoss loss={asked.loss} login={asked.from} />
    </GithubDialog>
  );
}

/**
 * What GitHub asks between Connect and a connected account: which one, and
 * whether to go on with another GitHub user. A view that shows GitHub has this
 * once, and the one in front asks.
 */
export function GithubConnectWindows(props: {
  readonly connection: GithubConnection;
}): ReactNode {
  const { connection } = props;
  const { attempt, row, scope } = connection;
  const source = useConfigurationSource();
  const canEdit = useCanEditConfiguration();
  // The page counts also while its row or the person's role is read again.
  const mayAsk =
    source.kind === "pool" && (canEdit || source.effectiveRole === null);
  const inFront = useGithubView(mayAsk ? source.environmentId : null);
  const state = attempt?.state;
  const ranOut = useRanOutAsking(attempt);
  const way = useWayBackToList(connection, inFront);
  if (!inFront || row === undefined || scope === null) return null;
  if (attempt !== null && state?.kind === "github-switch")
    return attempt.cancelling ? null : (
      <GithubSwitchQuestion attempt={attempt} asked={state} />
    );
  if (attempt !== null && ranOut)
    return (
      <GithubListExpired
        onRetry={returnActions(attempt).again}
        onClose={() => dismissFailedReturn(attempt)}
      />
    );
  if (connection.listOpen)
    return (
      <GithubAccountListDialog
        connection={connection}
        row={row}
        scope={scope}
      />
    );
  return way;
}

/**
 * Opens the list again when the person comes back from its "Use a different
 * account". What it returns marks this view, for what else is open over it.
 */
function useWayBackToList(
  connection: GithubConnection,
  inFront: boolean,
): ReactNode {
  const { attempt, backToList } = connection;
  const place = useRef<HTMLSpanElement>(null);
  const away = attempt?.state.kind === "waiting" && !attempt.busy;
  useAppReturn(inFront && away, () => {
    // Read now: a renewed sign-in draws the view again while the trip is read.
    const behind = windowsBehind(place.current);
    return backToList(() => busyElsewhere(behind));
  });
  return away ? <span ref={place} hidden /> : null;
}

function openWindows(): Element[] {
  return [
    ...document.querySelectorAll(
      `${OPEN_OVERLAY_SELECTOR}, :is([role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], dialog)[data-state="open"]`,
    ),
  ];
}

/**
 * The windows that the view holding `place` was opened from. A window opened
 * later stands later in the document.
 */
function windowsBehind(place: Element | null): ReadonlySet<Element> {
  return new Set(
    openWindows().filter(
      (open) =>
        place !== null &&
        (place.compareDocumentPosition(open) &
          Node.DOCUMENT_POSITION_FOLLOWING) ===
          0,
    ),
  );
}

/**
 * Whether a window other than those `behind` the view is open, or the person
 * is in the middle of a form.
 */
function busyElsewhere(behind: ReadonlySet<Element>): boolean {
  if (openWindows().some((open) => !behind.has(open))) return true;
  const field = document.activeElement;
  if (field instanceof HTMLElement && field.isContentEditable)
    return field.textContent !== "";
  return (
    (field instanceof HTMLInputElement ||
      field instanceof HTMLTextAreaElement) &&
    (field.value !== "" || field.form !== null)
  );
}

/** Whether the time ran out over the question about another user. */
function useRanOutAsking(attempt: ReturnView | null): boolean {
  const state = attempt?.state.kind ?? null;
  const [asked, setAsked] = useState(false);
  if (state === "github-switch" && !asked) setAsked(true);
  if (asked && (state === null || state === "starting")) setAsked(false);
  return asked && attempt?.failure?.code === "connector_state_expired";
}

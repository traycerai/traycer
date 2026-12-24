import {
  type ReactNode,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  GITHUB_ACCOUNT_COPY as COPY,
  githubAccountActions,
  githubAccountStart,
  githubStandsConnected,
  type GithubConnectorAccount,
} from "@traycer/protocol/environment/connector-installs";
import type { GithubConnection } from "@/hooks/environment/use-github-connect";
import { useOpenLink } from "@/lib/links/open-link";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { useConfigurationIsPersonal } from "./configuration-source";
import { ConnectorCountButton } from "./connector-count-button";
import { ConnectorReturnControls } from "./connector-return-controls";
import { ConnectorMark } from "./connector-mark";
import { dropSecondPress } from "./drop-second-press";
import { useConfigurationName } from "./mcp-servers-model";
import { disconnectReach, disconnectTitle } from "./mcp-skills-copy";

export function GithubFeedback({
  connection,
  relink,
}: {
  readonly connection: GithubConnection;
  /**
   * Marks the relink press as this surface's person press, or null where the
   * surface may not offer the relink recovery.
   */
  readonly relink: (() => void) | null;
}) {
  const controls = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const target = controls.current;
    if (!connection.waiting || target === null || !connection.opener) return;
    const opener = connection.opener;
    target.focus();
    return () => {
      if (
        opener instanceof HTMLElement &&
        opener.isConnected &&
        (document.activeElement === document.body ||
          target.contains(document.activeElement))
      )
        opener.focus();
    };
  }, [connection.waiting, connection.opener]);
  const github = connection.row?.github;
  // A connected row already offers Link my account.
  const offerLink =
    relink !== null &&
    connection.install?.relink === true &&
    github !== undefined &&
    !github.personLinked &&
    !github.accounts.some((account) => account.status === "connected");
  if (!connection.install && !connection.person && !connection.message)
    return null;
  return (
    <div ref={controls} tabIndex={-1} className="flex flex-col gap-2">
      {connection.install ? (
        <ConnectorReturnControls view={connection.install} />
      ) : null}
      {offerLink ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="self-start"
          // The failed Connect refreshes the services read; a person link
          // admitted against the read it replaces would be refused.
          disabled={connection.busy || connection.isFetching}
          onClick={() => {
            if (connection.busy || connection.isFetching) return;
            relink();
            connection.link();
          }}
        >
          {COPY.link}
        </Button>
      ) : null}
      {connection.person ? (
        <ConnectorReturnControls view={connection.person} />
      ) : null}
      {connection.message ? (
        <p role="status" className="text-ui-xs text-muted-foreground">
          {connection.message}
        </p>
      ) : null}
    </div>
  );
}

function needsOwner(account: GithubConnectorAccount): boolean {
  return (
    account.status === "awaiting_approval" &&
    account.statusReason === "github_install_approved" &&
    account.viewerCanFinish === false
  );
}

/** Which of a connected account's repositories are on, where that is known. */
function repositoriesOn(account: GithubConnectorAccount): string | null {
  if (account.repositorySelection === "all") return COPY.all;
  return account.repositoryCount === null
    ? null
    : COPY.count(account.repositoryCount);
}

function accountDetail(account: GithubConnectorAccount): string | null {
  if (account.status === "disconnected") return COPY.disconnected;
  if (account.status === "awaiting_approval") {
    if (account.statusReason !== "github_install_approved")
      return COPY.requested;
    return needsOwner(account)
      ? COPY.approvedByOwner(account.accountLogin)
      : COPY.approved;
  }
  return (
    repositoriesOn(account) ??
    (account.manageUrl === null ? COPY.unknown : COPY.manage)
  );
}

/** The repositories of a connected account can be changed at GitHub. */
function repositoriesUrl(account: GithubConnectorAccount): string | null {
  return account.status === "connected" ? account.manageUrl : null;
}

function AccountSummary({
  account,
  loginId,
  login,
}: {
  readonly account: GithubConnectorAccount;
  readonly loginId: string;
  readonly login: string;
}) {
  // An account whose repositories can be changed says them on its button.
  const detail =
    repositoriesUrl(account) === null ? accountDetail(account) : null;
  return (
    <span className="min-w-0 grow break-words text-ui-xs text-muted-foreground">
      <span id={loginId}>{login}</span>
      {detail !== null ? " · " : null}
      {detail}
      {account.status === "connected" ? (
        <span className="sr-only">{COPY.connected}</span>
      ) : null}
    </span>
  );
}

/** An account as its Disconnect question names it: others may stay connected. */
function accountEntry(account: GithubConnectorAccount): string {
  return account.accountLogin === null
    ? "this GitHub account"
    : `${account.accountLogin} on GitHub`;
}

/** The account as it stood at the press is the one a Disconnect sends. */
interface DisconnectQuestion {
  readonly account: GithubConnectorAccount;
  readonly button: HTMLButtonElement;
}

function useDisconnectQuestion(canEdit: boolean) {
  const [asking, setAsking] = useState<DisconnectQuestion | null>(null);
  // Only a press asks: a question that closed under the person stays closed.
  if (asking !== null && !canEdit) setAsking(null);
  return {
    asking,
    // The second press of a double press must neither answer the question
    // the first opened nor reach the page behind one the first closed.
    setAsking: (next: DisconnectQuestion | null): void => {
      dropSecondPress();
      setAsking(next);
    },
  };
}

function DisconnectAccountQuestion(props: {
  readonly asking: DisconnectQuestion | null;
  readonly onClose: () => void;
  readonly onConfirm: (
    account: GithubConnectorAccount,
    button: HTMLButtonElement,
  ) => void;
}) {
  const { asking } = props;
  const personal = useConfigurationIsPersonal();
  const name = useConfigurationName();
  if (asking === null) return null;
  const entry = accountEntry(asking.account);
  return (
    <ConfirmDestructiveDialog
      open
      onOpenChange={props.onClose}
      title={disconnectTitle(entry)}
      description={
        // Bots already don't work with an account that is off.
        asking.account.status === "connected"
          ? disconnectReach(personal, name, entry)
          : null
      }
      cascadeSummary={null}
      actionLabel={COPY.disconnect}
      isPending={false}
      blockedReason={null}
      returnFocusTo={asking.button}
      onConfirm={() => {
        props.onClose();
        props.onConfirm(asking.account, asking.button);
      }}
    />
  );
}

function AccountRow({
  account,
  connection,
  canEdit,
  pending,
  onConnect,
  onDisconnect,
}: {
  readonly pending: "connect" | "disconnect" | null;
  readonly onConnect: () => void;
  readonly onDisconnect: (
    account: GithubConnectorAccount,
    button: HTMLButtonElement,
  ) => void;
  readonly account: GithubConnectorAccount;
  readonly connection: GithubConnection;
  readonly canEdit: boolean;
}) {
  const open = useOpenLink();
  const loginId = useId();
  const login = account.accountLogin ?? COPY.account;
  const actions = githubAccountActions(account.status, account.statusReason);
  const start = githubAccountStart(account);
  const manageUrl = repositoriesUrl(account);
  // An approved request is finished or cancelled; an account that was
  // connected comes back or is disconnected.
  const wording = actions.cancel
    ? {
        start: COPY.connect,
        end: COPY.cancelRequest,
        endName: COPY.cancel(login),
      }
    : {
        start: COPY.reconnect,
        end: COPY.disconnect,
        endName: `${COPY.disconnect} ${login}`,
      };
  return (
    <li className="flex min-w-0 flex-wrap items-center justify-end gap-2">
      <AccountSummary account={account} loginId={loginId} login={login} />
      {manageUrl !== null ? (
        <ConnectorCountButton
          label={repositoriesOn(account) ?? COPY.manage}
          onPress={() => void open(manageUrl, "account", null)}
          disabled={false}
          describedBy={loginId}
        />
      ) : null}
      {canEdit && start !== null ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          // Opening the account's page on GitHub takes no write slot.
          disabled={start.kind === "start" && connection.busy}
          aria-describedby={loginId}
          onClick={
            start.kind === "start"
              ? onConnect
              : () => void open(start.url, "account", null)
          }
        >
          {start.kind === "start" && pending === "connect" ? (
            <MutedAgentSpinner />
          ) : null}
          {wording.start}
        </Button>
      ) : null}
      {canEdit && (actions.cancel || actions.disconnect) ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={connection.busy}
          aria-label={wording.endName}
          onClick={(event) => onDisconnect(account, event.currentTarget)}
        >
          {pending === "disconnect" ? <MutedAgentSpinner /> : null}
          {wording.end}
        </Button>
      ) : null}
    </li>
  );
}

function GithubLinkOffer({
  connection,
  pending,
  onPress,
}: {
  readonly pending: boolean;
  readonly onPress: () => void;
  readonly connection: GithubConnection;
}) {
  const github = connection.row?.github;
  if (!github) return null;
  // Link my account belongs to a connected row.
  if (
    github.personLinked ||
    !github.accounts.some((account) => account.status === "connected")
  )
    return null;
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      disabled={connection.busy}
      onClick={() => {
        if (connection.busy) return;
        onPress();
        connection.link();
      }}
    >
      {pending ? <MutedAgentSpinner /> : null}
      {COPY.link}
    </Button>
  );
}

export function GithubAccountsStatus({
  fetching,
}: {
  readonly fetching: boolean;
}) {
  return fetching ? (
    <MutedAgentSpinner />
  ) : (
    <span role="status">{COPY.unavailable}</span>
  );
}

export function GithubConnectorRow({
  connection,
  canEdit,
  focused,
  usage,
  children,
}: {
  readonly children?: ReactNode;
  readonly usage: ReactNode;
  readonly connection: GithubConnection;
  readonly canEdit: boolean;
  readonly focused: boolean;
}) {
  // All actions share a write slot. Only the control pressed shows progress.
  const [pressed, setPressed] = useState<
    "add" | "person" | { linkId: string; kind: "connect" | "disconnect" }
  >("add");
  const pending = connection.busy ? pressed : null;
  const add = useRef<HTMLButtonElement>(null);
  const removing = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    if (!connection.busy && removing.current && !removing.current.isConnected) {
      if (document.activeElement === document.body) add.current?.focus();
      removing.current = null;
    }
  });
  const { asking, setAsking } = useDisconnectQuestion(canEdit);
  function disconnect(
    account: GithubConnectorAccount,
    button: HTMLButtonElement,
  ) {
    if (connection.busy) return;
    setPressed({ kind: "disconnect", linkId: account.linkId });
    removing.current = button;
    connection.disconnect(account);
  }
  /** A request is cancelled at once. A connected account is asked about first. */
  function pressDisconnect(
    account: GithubConnectorAccount,
    button: HTMLButtonElement,
  ) {
    if (githubAccountActions(account.status, account.statusReason).cancel)
      disconnect(account, button);
    else if (!connection.busy) setAsking({ account, button });
  }
  const github = connection.row?.github;
  const accounts = github?.accounts ?? [];
  return (
    <div className="flex min-w-0 items-start gap-3 rounded-lg border border-border/60 p-3">
      <ConnectorMark name="GitHub" catalogueId="github" />
      <div className="flex min-w-0 grow flex-col gap-1">
        <div className="flex flex-wrap items-center justify-end gap-2">
          <span className="grow text-ui-sm font-medium">GitHub</span>
          {usage}
          {github === undefined ? (
            <GithubAccountsStatus fetching={connection.isFetching} />
          ) : (
            <>
              {!focused ? (
                <GithubLinkOffer
                  connection={connection}
                  pending={pending === "person"}
                  onPress={() => setPressed("person")}
                />
              ) : null}
              {canEdit ? (
                <Button
                  ref={add}
                  type="button"
                  size="sm"
                  disabled={connection.busy}
                  onClick={() => {
                    setPressed("add");
                    connection.connect(null);
                  }}
                >
                  {pending === "add" ? <MutedAgentSpinner /> : null}
                  {focused || !githubStandsConnected(accounts)
                    ? COPY.connect
                    : COPY.add}
                </Button>
              ) : null}
            </>
          )}
        </div>
        {accounts.length > 0 ? (
          <ul className="flex min-w-0 flex-col gap-1">
            {accounts.map((account) => (
              <AccountRow
                key={account.linkId}
                account={account}
                connection={connection}
                pending={
                  pending &&
                  typeof pending === "object" &&
                  pending.linkId === account.linkId
                    ? pending.kind
                    : null
                }
                onConnect={() => {
                  setPressed({ kind: "connect", linkId: account.linkId });
                  connection.connect(account);
                }}
                onDisconnect={pressDisconnect}
                canEdit={canEdit ? !focused : false}
              />
            ))}
          </ul>
        ) : null}
        <GithubFeedback
          connection={connection}
          relink={canEdit && !focused ? () => setPressed("person") : null}
        />
        {children}
      </div>
      <DisconnectAccountQuestion
        asking={asking}
        onClose={() => setAsking(null)}
        onConfirm={disconnect}
      />
    </div>
  );
}

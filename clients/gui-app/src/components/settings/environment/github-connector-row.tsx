import {
  type ReactNode,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  GITHUB_ACCOUNT_COPY as COPY,
  GITHUB_UNLINK_COST,
  githubAccountActions,
  type GithubConnectorAccount,
} from "@traycer/protocol/environment/connector-installs";
import type { GithubConnection } from "@/hooks/environment/use-github-connect";
import { useOpenLink } from "@/lib/links/open-link";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { ConnectorReturnControls } from "./connector-return-controls";
import { ConnectorMark } from "./connector-mark";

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

function accountDetail(account: GithubConnectorAccount): string | null {
  if (account.status === "disconnected") return COPY.disconnected;
  if (account.status === "awaiting_approval") {
    if (account.statusReason !== "github_install_approved")
      return COPY.requested;
    return needsOwner(account)
      ? COPY.approvedByOwner(account.accountLogin)
      : COPY.approved;
  }
  if (account.repositorySelection === "all") return COPY.all;
  if (account.repositoryCount !== null)
    return COPY.count(account.repositoryCount);
  return account.manageUrl === null ? COPY.unknown : COPY.manage;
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
  const open = useOpenLink();
  const detail = accountDetail(account);
  const manageUrl = account.status === "connected" ? account.manageUrl : null;
  return (
    <span className="min-w-0 grow break-words text-ui-xs text-muted-foreground">
      <span id={loginId}>{login}</span>
      {detail !== null ? " · " : null}
      {manageUrl === null ? (
        detail
      ) : (
        <button
          type="button"
          className="underline"
          onClick={() => void open(manageUrl, "account", null)}
        >
          {detail}
        </button>
      )}
      {account.status === "connected" ? (
        <span className="sr-only">{COPY.connected}</span>
      ) : null}
    </span>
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
  const loginId = useId();
  const login = account.accountLogin ?? COPY.account;
  const actions = githubAccountActions(account.status, account.statusReason);
  return (
    <li className="flex min-w-0 flex-wrap items-center gap-2">
      <AccountSummary account={account} loginId={loginId} login={login} />
      {canEdit && actions.connect && !needsOwner(account) ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={connection.busy}
          aria-describedby={loginId}
          onClick={onConnect}
        >
          {pending === "connect" ? <MutedAgentSpinner /> : null}
          {COPY.connect}
        </Button>
      ) : null}
      {canEdit && (actions.cancel || actions.disconnect) ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={connection.busy}
          aria-label={
            actions.cancel ? COPY.cancel(login) : `${COPY.disconnect} ${login}`
          }
          onClick={(event) => onDisconnect(account, event.currentTarget)}
        >
          {pending === "disconnect" ? <MutedAgentSpinner /> : null}
          {actions.cancel ? COPY.cancelRequest : COPY.disconnect}
        </Button>
      ) : null}
    </li>
  );
}

function GithubPerson({
  connection,
  pending,
  onPress,
}: {
  readonly pending: boolean;
  readonly onPress: () => void;
  readonly connection: GithubConnection;
}) {
  const [confirm, setConfirm] = useState<string | null>(null);
  const github = connection.row?.github;
  if (!github) return null;
  // Link my account belongs to a connected row.
  if (
    !github.personLinked &&
    !github.accounts.some((account) => account.status === "connected")
  )
    return null;
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={connection.busy}
        onClick={() => {
          if (connection.busy) return;
          if (github.personLinked) setConfirm(github.selectionVersion);
          else {
            onPress();
            connection.link();
          }
        }}
      >
        {pending ? <MutedAgentSpinner /> : null}
        {github.personLinked ? COPY.confirmUnlink : COPY.link}
      </Button>
      {github.personLinked ? (
        <ConfirmDestructiveDialog
          open={confirm === github.selectionVersion}
          onOpenChange={(open) => {
            if (!open) setConfirm(null);
          }}
          title={
            github.viewerLogin
              ? COPY.unlinkTitleFor(github.viewerLogin)
              : COPY.unlinkTitle
          }
          description={GITHUB_UNLINK_COST}
          actionLabel={COPY.confirmUnlink}
          isPending={connection.busy}
          cascadeSummary={null}
          blockedReason={null}
          onConfirm={() => {
            setConfirm(null);
            onPress();
            connection.unlink();
          }}
        />
      ) : null}
    </>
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
  function disconnect(
    account: GithubConnectorAccount,
    button: HTMLButtonElement,
  ) {
    if (connection.busy) return;
    setPressed({ kind: "disconnect", linkId: account.linkId });
    removing.current = button;
    connection.disconnect(account);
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
                <GithubPerson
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
                    connection.connect();
                  }}
                >
                  {pending === "add" ? <MutedAgentSpinner /> : null}
                  {focused || connection.row?.events.status !== "connected"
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
                  connection.connect();
                }}
                onDisconnect={disconnect}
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
    </div>
  );
}

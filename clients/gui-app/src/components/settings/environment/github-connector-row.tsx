import {
  type ReactNode,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  GITHUB_ACCOUNT_STATUS_REASONS,
  type GithubAccountStatusReason,
  type GithubConnectorAccount,
} from "@traycer/protocol/environment/connector-installs";
import type { GithubConnection } from "@/hooks/environment/use-github-connect";
import { useOpenLink } from "@/lib/links/open-link";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { ConnectorMark } from "./connector-mark";

export const GITHUB_UNAVAILABLE = "Unavailable";

const COPY = {
  connected: "Connected",
  account: "GitHub account",
  add: "Add account",
  all: "All repositories",
  count: (n: number) => (n === 1 ? "1 repository" : `${n} repositories`),
  unknown: "Repository count unavailable",
  manage: "Manage repositories",
  waiting: "Waiting for GitHub",
  requested: "Waiting for approval on GitHub",
  approved: "Approved on GitHub. Connect to finish.",
  disconnected: "Not connected",
  link: "Link my account",
  unlink: "Unlink my account",
  unlinkTitle: "Unlink your GitHub account?",
  unlinkCost:
    "This unlinks your GitHub account across environments. Bots and sandboxes may lose access to repositories.",
  cancelRequest: "Cancel request",
  cancel: (login: string) => `Cancel request for ${login}`,
} as const;

export function GithubFeedback({
  connection,
}: {
  readonly connection: GithubConnection;
}) {
  const refresh = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const target = refresh.current;
    if (!connection.waiting || target === null) return;
    const opener = connection.opener;
    target.focus();
    return () => {
      if (
        opener instanceof HTMLElement &&
        opener.isConnected &&
        (document.activeElement === document.body ||
          document.activeElement === null ||
          target.parentElement?.contains(document.activeElement))
      )
        opener.focus();
    };
  }, [connection.waiting, connection.opener]);
  if (!connection.waiting)
    return connection.message === null ? null : (
      <p role="status" className="text-ui-xs text-muted-foreground">
        {connection.message}
      </p>
    );
  return (
    <div className="flex flex-wrap items-center gap-2 text-ui-xs">
      <span role="status">{COPY.waiting}</span>
      <Button
        ref={refresh}
        type="button"
        size="sm"
        variant="outline"
        onClick={connection.refresh}
      >
        Refresh
      </Button>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        onClick={connection.cancel}
      >
        Cancel
      </Button>
    </div>
  );
}

function AccountDetail({
  account,
}: {
  readonly account: GithubConnectorAccount;
}) {
  const open = useOpenLink();
  if (account.status === "disconnected") return COPY.disconnected;
  if (account.status === "awaiting_approval")
    return account.statusReason === "github_install_approved"
      ? COPY.approved
      : COPY.requested;
  const { manageUrl, repositoryCount, repositorySelection } = account;
  const count = repositoryCount === null ? null : COPY.count(repositoryCount);
  const label = repositorySelection === "all" ? COPY.all : count;
  return manageUrl === null ? (
    (label ?? COPY.unknown)
  ) : (
    <button
      type="button"
      className="underline"
      onClick={() => void open(manageUrl, "account", null)}
    >
      {label ?? COPY.manage}
    </button>
  );
}

// Suspended and unavailable links are still removable. Unknown combinations
// are display-only until the app understands the server's reason.
function accountActions({ status, statusReason }: GithubConnectorAccount): {
  connect: boolean;
  remove: "cancel" | "disconnect";
} | null {
  if (statusReason === null)
    return status === "connected"
      ? { connect: false, remove: "disconnect" }
      : null;
  const reason: GithubAccountStatusReason | undefined =
    GITHUB_ACCOUNT_STATUS_REASONS.find((value) => value === statusReason);
  switch (reason) {
    case undefined:
      return null;
    case "github_install_requested":
    case "github_install_approved":
      return status === "awaiting_approval"
        ? { connect: reason === "github_install_approved", remove: "cancel" }
        : null;
    case "github_installation_suspended":
    case "github_unavailable":
    case "github_reproving":
      return status === "disconnected"
        ? { connect: reason === "github_reproving", remove: "disconnect" }
        : null;
  }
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
  const actions = canEdit ? accountActions(account) : null;
  const cancel = actions?.remove === "cancel";
  return (
    <li className="flex min-w-0 flex-wrap items-center gap-2">
      <span className="min-w-0 grow break-words text-ui-xs text-muted-foreground">
        <span id={loginId}>{login}</span> · <AccountDetail account={account} />
        {account.status === "connected" ? (
          <span className="sr-only">{COPY.connected}</span>
        ) : null}
      </span>
      {actions?.connect ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={connection.busy}
          aria-describedby={loginId}
          onClick={onConnect}
        >
          {pending === "connect" ? <MutedAgentSpinner /> : null}
          Connect
        </Button>
      ) : null}
      {actions ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={connection.busy}
          aria-label={cancel ? COPY.cancel(login) : `Disconnect ${login}`}
          onClick={(event) => onDisconnect(account, event.currentTarget)}
        >
          {pending === "disconnect" ? <MutedAgentSpinner /> : null}
          {cancel ? COPY.cancelRequest : "Disconnect"}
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
        {github.personLinked ? COPY.unlink : COPY.link}
      </Button>
      {github.personLinked ? (
        <ConfirmDestructiveDialog
          open={confirm === github.selectionVersion}
          onOpenChange={(open) => {
            if (!open) setConfirm(null);
          }}
          title={COPY.unlinkTitle}
          description={COPY.unlinkCost}
          actionLabel={COPY.unlink}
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

export function GithubConnectorRow({
  connection,
  canEdit,
  focused,
  children,
}: {
  readonly children?: ReactNode;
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
        <div className="flex flex-wrap items-center gap-2">
          <span className="grow text-ui-sm font-medium">GitHub</span>
          {github === undefined ? (
            <span role="status">{GITHUB_UNAVAILABLE}</span>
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
                  {focused || !accounts.length ? "Connect" : COPY.add}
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
        <GithubFeedback connection={connection} />
        {children}
      </div>
    </div>
  );
}

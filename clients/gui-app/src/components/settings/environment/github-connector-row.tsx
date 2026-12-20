import {
  type ReactNode,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { GithubConnectorAccount } from "@traycer/protocol/environment/connector-installs";
import type { GithubConnection } from "@/hooks/environment/use-github-connect";
import { useOpenLink } from "@/lib/links/open-link";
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
    const opener = document.activeElement;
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
  }, [connection.waiting]);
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

function AccountRow({
  account,
  connection,
  canEdit,
  onDisconnect,
}: {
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
  const waiting = account.status === "awaiting_approval";
  const reconnect =
    account.status === "disconnected" ||
    (waiting && account.statusReason === "github_install_approved");
  return (
    <li className="flex min-w-0 flex-wrap items-center gap-2">
      <span className="min-w-0 grow break-words text-ui-xs text-muted-foreground">
        <span id={loginId}>{login}</span> · <AccountDetail account={account} />
        {account.status === "connected" ? (
          <span className="sr-only">{COPY.connected}</span>
        ) : null}
      </span>
      {canEdit && reconnect ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-disabled={connection.busy}
          aria-describedby={loginId}
          onClick={connection.connect}
        >
          Connect
        </Button>
      ) : null}
      {canEdit && account.status !== "disconnected" ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-disabled={connection.busy}
          aria-label={waiting ? COPY.cancel(login) : `Disconnect ${login}`}
          onClick={(event) => onDisconnect(account, event.currentTarget)}
        >
          {waiting ? COPY.cancelRequest : "Disconnect"}
        </Button>
      ) : null}
    </li>
  );
}

function GithubPerson({
  connection,
}: {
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
        aria-disabled={connection.busy}
        onClick={() => {
          if (connection.busy) return;
          if (github.personLinked) setConfirm(github.selectionVersion);
          else connection.link();
        }}
      >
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
  const add = useRef<HTMLButtonElement>(null);
  const removing = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    if (removing.current && !removing.current.isConnected) {
      if (document.activeElement === document.body) add.current?.focus();
      removing.current = null;
    }
  });
  function disconnect(
    account: GithubConnectorAccount,
    button: HTMLButtonElement,
  ) {
    if (connection.busy) return;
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
              {!focused ? <GithubPerson connection={connection} /> : null}
              {canEdit ? (
                <Button
                  ref={add}
                  type="button"
                  size="sm"
                  aria-disabled={connection.busy}
                  onClick={connection.connect}
                >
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

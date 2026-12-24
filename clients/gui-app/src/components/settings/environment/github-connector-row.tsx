import { useId, useLayoutEffect, useRef } from "react";
import {
  GITHUB_ACCOUNT_COPY as COPY,
  type GithubConnectorAccount,
} from "@traycer/protocol/environment/connector-installs";
import type { GithubConnection } from "@/hooks/environment/use-github-connect";
import { useOpenLink } from "@/lib/links/open-link";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { ConnectorCountButton } from "./connector-count-button";
import { repositoriesOn } from "./connector-list-model";
import { ConnectorReturnControls } from "./connector-return-controls";
import { ConnectorMark } from "./connector-mark";

export function GithubFeedback({
  connection,
}: {
  readonly connection: GithubConnection;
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
  if (!connection.install && !connection.person && !connection.message)
    return null;
  return (
    <div ref={controls} tabIndex={-1} className="flex flex-col gap-2">
      {connection.install ? (
        <ConnectorReturnControls view={connection.install} />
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

function AccountRow({ account }: { readonly account: GithubConnectorAccount }) {
  const open = useOpenLink();
  const loginId = useId();
  const manageUrl = repositoriesUrl(account);
  return (
    <li className="flex min-w-0 flex-wrap items-center justify-end gap-2">
      <AccountSummary
        account={account}
        loginId={loginId}
        login={account.accountLogin ?? COPY.account}
      />
      {manageUrl !== null ? (
        <ConnectorCountButton
          label={repositoriesOn(account) ?? COPY.manage}
          onPress={() => void open(manageUrl, "account", null)}
          disabled={false}
          describedBy={loginId}
        />
      ) : null}
    </li>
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

/** GitHub while a bot's settings or a chat sent the person to connect it. */
export function GithubVisitRow({
  connection,
  canEdit,
}: {
  readonly connection: GithubConnection;
  readonly canEdit: boolean;
}) {
  const github = connection.row?.github;
  const accounts = github?.accounts ?? [];
  return (
    <div className="flex min-w-0 items-start gap-3 rounded-lg border border-border/60 p-3">
      <ConnectorMark name="GitHub" catalogueId="github" />
      <div className="flex min-w-0 grow flex-col gap-1">
        <div className="flex flex-wrap items-center justify-end gap-2">
          <span className="grow text-ui-sm font-medium">GitHub</span>
          {github === undefined ? (
            <GithubAccountsStatus fetching={connection.isFetching} />
          ) : null}
          {github !== undefined && canEdit ? (
            <Button
              type="button"
              size="sm"
              disabled={connection.busy}
              onClick={() => connection.connect(null)}
            >
              {connection.busy ? <MutedAgentSpinner /> : null}
              {COPY.connect}
            </Button>
          ) : null}
        </div>
        {accounts.length > 0 ? (
          <ul className="flex min-w-0 flex-col gap-1">
            {accounts.map((account) => (
              <AccountRow key={account.linkId} account={account} />
            ))}
          </ul>
        ) : null}
        <GithubFeedback connection={connection} />
      </div>
    </div>
  );
}

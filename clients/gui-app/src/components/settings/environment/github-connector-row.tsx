import { useId, useLayoutEffect, useRef, type RefObject } from "react";
import {
  GITHUB_ACCOUNT_COPY as COPY,
  type GithubConnectorAccount,
} from "@traycer/protocol/environment/connector-installs";
import {
  githubAccountName,
  githubAccountView,
  githubRepositoriesLabel,
} from "@traycer/protocol/environment/github-account-view";
import type { GithubConnection } from "@/hooks/environment/use-github-connect";
import { useOpenLink } from "@/lib/links/open-link";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { ConnectorCountButton } from "./connector-count-button";
import { ConnectorReturnControls } from "./connector-return-controls";
import { ConnectorMark } from "./connector-mark";
import { githubConnectLines } from "./connector-selection";
import { GithubConnectLine } from "./github-account-line";
import { useKnownConfigurationName } from "./mcp-servers-model";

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
        // The sign-in may end by itself, with the person elsewhere.
        opener.focus({ preventScroll: true });
    };
  }, [connection.waiting, connection.opener]);
  if (!connection.attempt && !connection.message) return null;
  return (
    <div ref={controls} tabIndex={-1} className="flex flex-col gap-2">
      {connection.attempt ? (
        <ConnectorReturnControls view={connection.attempt} />
      ) : null}
      {connection.message ? (
        <p role="status" className="text-ui-xs text-muted-foreground">
          {connection.message}
        </p>
      ) : null}
    </div>
  );
}

/** The repositories of a connected account can be changed at GitHub. */
function repositoriesUrl(account: GithubConnectorAccount): string | null {
  return account.status === "connected" ? account.manageUrl : null;
}

function AccountSummary({
  account,
  line,
  loginId,
}: {
  readonly account: GithubConnectorAccount;
  /** How it stands, in the words of its line in Connectors. */
  readonly line: string;
  readonly loginId: string;
}) {
  const connected = account.status === "connected";
  const repositories = githubRepositoriesLabel(account);
  // An account whose repositories can be changed says them on its button.
  const shown = repositoriesUrl(account) === null ? repositories : null;
  const detail = connected ? shown : line;
  return (
    <span className="min-w-0 grow break-words text-ui-xs text-muted-foreground">
      <span id={loginId}>{githubAccountName(account.accountLogin)}</span>
      {detail !== null ? " · " : null}
      {detail}
      {connected ? <span className="sr-only">{COPY.connected}</span> : null}
    </span>
  );
}

function AccountRow({
  account,
  line,
}: {
  readonly account: GithubConnectorAccount;
  readonly line: string;
}) {
  const open = useOpenLink();
  const loginId = useId();
  const manageUrl = repositoriesUrl(account);
  return (
    <li className="flex min-w-0 flex-wrap items-center justify-end gap-2">
      <AccountSummary account={account} line={line} loginId={loginId} />
      {manageUrl !== null ? (
        <ConnectorCountButton
          label={githubRepositoriesLabel(account) ?? COPY.manage}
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
  connectButton,
  canEdit,
}: {
  readonly connection: GithubConnection;
  readonly connectButton: RefObject<HTMLButtonElement | null>;
  readonly canEdit: boolean;
}) {
  const github = connection.row?.github;
  const accounts = github?.accounts ?? [];
  const { listed, added } = githubConnectLines(accounts, connection.connects);
  const standing = { signIn: github?.signIn, accounts };
  const environment = useKnownConfigurationName();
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
              ref={connectButton}
              type="button"
              size="sm"
              disabled={connection.busy}
              onClick={connection.connect}
            >
              {connection.busy ? <MutedAgentSpinner /> : null}
              {COPY.connect}
            </Button>
          ) : null}
        </div>
        {accounts.length + added.length > 0 ? (
          <ul className="flex min-w-0 flex-col gap-1">
            {accounts.map((account) => {
              const connect = listed.get(account.linkId);
              return connect === undefined ? (
                <AccountRow
                  key={account.linkId}
                  account={account}
                  line={githubAccountView(account, standing, environment).line}
                />
              ) : (
                <GithubConnectLine
                  key={account.linkId}
                  canEdit={canEdit}
                  connection={connection}
                  connect={connect}
                />
              );
            })}
            {added.map((connect) => (
              <GithubConnectLine
                key={connect.installationId}
                canEdit={canEdit}
                connection={connection}
                connect={connect}
              />
            ))}
          </ul>
        ) : null}
        <GithubFeedback connection={connection} />
      </div>
    </div>
  );
}

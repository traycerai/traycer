import { useId, useState, type ReactNode } from "react";
import { GITHUB_ACCOUNT_COPY as COPY } from "@traycer/protocol/environment/connector-installs";
import {
  CONNECTOR_LIST_COPY,
  githubConnectMessage,
} from "@traycer/protocol/environment/connector-list";
import type {
  GithubAccountList,
  GithubListedAccount,
} from "@traycer/protocol/environment/github-accounts";
import {
  githubAccountName,
  githubListedAccountView,
  githubRepositoryNamesShown,
} from "@traycer/protocol/environment/github-account-view";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import type { GithubOperationScope } from "@/hooks/environment/github-account-operations";
import {
  needsGithubSignIn,
  useGithubAccountListQuery,
  useGithubRepositoryNamesQuery,
} from "@/hooks/environment/use-github-accounts";
import type { GithubConnection } from "@/hooks/environment/use-github-connect";
import { useAppReturn } from "@/hooks/use-app-return";
import { environmentQueryKeys } from "@/lib/query-keys";
import { CopyMessageButton } from "./connector-attempt";
import { ConnectorLine, type ConnectorTone } from "./connector-list-row";
import { GithubAvatar } from "./github-avatar";
import {
  GithubDialog,
  GithubDialogAside,
  GithubRows,
  OnGithub,
} from "./github-dialog";
import {
  useGithubAccountPage,
  type OpenGithubPage,
} from "./use-github-account-page";

/** How many repositories an account names in the list. */
const LISTED_NAMES = 10;

/** The accounts the person's GitHub user can connect here. */
interface GithubAccountListProps {
  readonly connection: GithubConnection;
  readonly scope: GithubOperationScope;
}

export function GithubAccountListDialog(
  props: GithubAccountListProps,
): ReactNode {
  if (props.connection.listNeedsSignIn && !props.connection.waiting)
    return <SignInEnded connection={props.connection} />;
  return <AccountList {...props} />;
}

function AccountList(props: GithubAccountListProps): ReactNode {
  const { connection, scope } = props;
  const { client, environmentId, viewerId } = scope;
  const list = useGithubAccountListQuery(environmentId);
  const reread = () =>
    client.invalidateQueries({
      queryKey: environmentQueryKeys.githubAccounts(environmentId, viewerId),
    });
  const openPage = useGithubAccountPage(connection, reread);
  // Over a trip, the person can go back to GitHub and finish there.
  useAppReturn(connection.waiting, reread);
  const { data } = list;
  if (needsGithubSignIn(list.error))
    return <SignInEnded connection={connection} />;
  if (data === undefined)
    return (
      <GithubListNotice
        {...unreadList(connection, list.isFetching, list.error, () => {
          void list.refetch();
        })}
        onClose={connection.closeList}
      />
    );
  const connected = data.accounts.filter(({ state }) => state === "connected");
  return (
    <GithubDialog
      title={COPY.choose}
      size="list"
      returnFocusTo={null}
      onClose={connection.closeList}
      footer={
        <>
          <GithubDialogAside>
            <Button
              type="button"
              variant="outline"
              size="default-touch"
              onClick={connection.leaveList}
            >
              {COPY.differentAccount}
              <OnGithub />
            </Button>
          </GithubDialogAside>
          <CancelList onClose={connection.closeList} />
          {connected.length > 0 ? (
            <p className="w-full text-ui-xs wrap-anywhere text-muted-foreground">
              {connected.length === 1
                ? COPY.accountStaysConnected(
                    githubAccountName(connected[0].accountLogin),
                  )
                : COPY.accountsStayConnected}
            </p>
          ) : null}
        </>
      }
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <GithubAvatar login={data.login} organization={false} />
        <span className="min-w-0 wrap-anywhere text-muted-foreground">
          {COPY.signedInAs(data.login)}
        </span>
        <SwitchUser connection={connection} />
      </div>
      <ListedAccounts
        list={data}
        environmentId={environmentId}
        openPage={openPage}
        onConnect={connection.connectAccount}
      />
    </GithubDialog>
  );
}

function SignInEnded({
  connection,
}: {
  readonly connection: GithubConnection;
}): ReactNode {
  return (
    <GithubListNotice
      tone="waiting"
      line={COPY.signInEnded}
      action={
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="default-touch"
            onClick={() => connection.start({ trip: "connect" })}
          >
            {COPY.signIn}
            <OnGithub />
          </Button>
          <SwitchUser connection={connection} />
        </div>
      }
      onClose={connection.closeList}
    />
  );
}

function SwitchUser({
  connection,
}: {
  readonly connection: GithubConnection;
}): ReactNode {
  return (
    <Button
      type="button"
      variant="outline"
      size="default-touch"
      onClick={() => connection.start({ trip: "switch" })}
    >
      {COPY.switchUser}
      <OnGithub />
    </Button>
  );
}

function CancelList(props: { readonly onClose: () => void }): ReactNode {
  return (
    <Button
      type="button"
      variant="ghost"
      size="default-touch"
      onClick={props.onClose}
    >
      {CONNECTOR_LIST_COPY.cancel}
    </Button>
  );
}

interface ListNotice {
  readonly tone: ConnectorTone;
  readonly line: string;
  readonly action: ReactNode;
}

/** Why the list has no accounts yet, and the way on. */
function unreadList(
  connection: GithubConnection,
  reading: boolean,
  error: Error | null,
  retry: () => void,
): ListNotice {
  const loading = reading || error === null;
  return {
    tone: loading ? "busy" : "failed",
    line: loading ? COPY.loadingAccounts : COPY.accountsFailed,
    action: (
      <div className="flex flex-wrap items-center gap-2">
        {loading ? null : <TryAgain onPress={retry} />}
        <SwitchUser connection={connection} />
      </div>
    ),
  };
}

function TryAgain(props: { readonly onPress: () => void }): ReactNode {
  return (
    <Button
      type="button"
      variant="outline"
      size="default-touch"
      onClick={props.onPress}
    >
      {COPY.tryAgain}
    </Button>
  );
}

/** The list's window with one line in place of the accounts. */
function GithubListNotice(
  props: ListNotice & { readonly onClose: () => void },
): ReactNode {
  return (
    <GithubDialog
      title={COPY.choose}
      size="question"
      returnFocusTo={null}
      onClose={props.onClose}
      footer={<CancelList onClose={props.onClose} />}
    >
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <span role="status" className="min-w-0">
          <ConnectorLine tone={props.tone}>{props.line}</ConnectorLine>
        </span>
        {props.action}
      </div>
    </GithubDialog>
  );
}

/** In place of a question that waited too long for its answer. */
export function GithubListExpired(props: {
  readonly onRetry: () => void;
  readonly onClose: () => void;
}): ReactNode {
  return (
    <GithubListNotice
      tone="failed"
      line={COPY.expired}
      action={<TryAgain onPress={props.onRetry} />}
      onClose={props.onClose}
    />
  );
}

function ListedAccounts(props: {
  readonly list: GithubAccountList;
  readonly environmentId: string;
  readonly openPage: OpenGithubPage;
  readonly onConnect: GithubConnection["connectAccount"];
}): ReactNode {
  const { login, version, accounts } = props.list;
  if (accounts.length === 0) return null;
  const available = accounts.filter(({ state }) => state === "available");
  return (
    <GithubRows label={null}>
      {accounts.map((account) => (
        <ListedAccount
          key={account.installationId ?? `request/${account.accountLogin}`}
          account={account}
          login={login}
          environmentId={props.environmentId}
          only={available.length === 1}
          openPage={props.openPage}
          onConnect={(installationId) =>
            props.onConnect(
              {
                installationId,
                accountLogin: account.accountLogin,
                accountType: account.accountType,
              },
              version,
            )
          }
        />
      ))}
    </GithubRows>
  );
}

function ListedAccount(props: {
  readonly account: GithubListedAccount;
  /** The GitHub user whose list it is. */
  readonly login: string;
  readonly environmentId: string;
  /** No other account in the list can be connected. */
  readonly only: boolean;
  readonly openPage: OpenGithubPage;
  readonly onConnect: (installationId: string) => void;
}): ReactNode {
  const { account } = props;
  const { installationId } = account;
  const nameId = useId();
  const name = githubAccountName(account.accountLogin);
  const view = githubListedAccountView(account, props.login);
  return (
    <li className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-2 sm:flex-nowrap">
      <GithubAvatar
        login={account.accountLogin}
        organization={account.accountType === "Organization"}
      />
      <span className="flex min-w-0 flex-1 flex-col">
        <span id={nameId} className="font-medium wrap-anywhere">
          {name}
        </span>
        <ListedDetail
          account={account}
          kind={view.kind}
          repositories={view.repositories}
          environmentId={props.environmentId}
        />
        {view.alsoIn === null ? null : (
          <span className="text-ui-xs wrap-anywhere text-muted-foreground">
            {view.alsoIn}
          </span>
        )}
      </span>
      {view.state === null ? null : (
        <ConnectorLine tone={view.state.tone}>{view.state.line}</ConnectorLine>
      )}
      {account.state === "owner_only" ? (
        <CopyMessageButton
          look="row"
          shown={false}
          message={githubConnectMessage(name)}
          label={CONNECTOR_LIST_COPY.copyMessage}
          describedBy={nameId}
        />
      ) : null}
      {account.state === "available" && installationId !== null ? (
        <span className="flex w-full flex-row-reverse items-center justify-end gap-1 pl-9.5 sm:w-auto sm:shrink-0 sm:flex-row sm:pl-0">
          <CheckOnGithub account={account} openPage={props.openPage} />
          <Button
            type="button"
            variant={props.only ? "default" : "outline"}
            size="default-touch"
            aria-label={COPY.named.connect(name)}
            onClick={() => props.onConnect(installationId)}
          >
            {COPY.connect}
          </Button>
        </span>
      ) : null}
    </li>
  );
}

function CheckOnGithub(props: {
  readonly account: GithubListedAccount;
  readonly openPage: OpenGithubPage;
}): ReactNode {
  const { account } = props;
  const { manageUrl } = account;
  if (manageUrl === null) return null;
  return (
    <Button
      type="button"
      variant="ghost"
      size="default-touch"
      aria-label={COPY.named.check(githubAccountName(account.accountLogin))}
      onClick={() => props.openPage(account, manageUrl)}
    >
      {COPY.checkOnGithub}
      <OnGithub />
    </Button>
  );
}

/** What an account is, and its repositories, whose names open under it. */
function ListedDetail(props: {
  readonly account: GithubListedAccount;
  readonly kind: string | null;
  readonly repositories: string | null;
  readonly environmentId: string;
}): ReactNode {
  const { account, kind, repositories } = props;
  const { installationId } = account;
  const [open, setOpen] = useState(false);
  const names = installationId !== null && open;
  return (
    <>
      <span className="text-ui-xs wrap-anywhere text-muted-foreground">
        {kind}
        {kind === null || repositories === null ? null : " · "}
        {repositories !== null &&
        installationId !== null &&
        account.repositorySelection === "selected" ? (
          <Button
            type="button"
            variant="quiet-link"
            size="inline-xs"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            {repositories}
          </Button>
        ) : (
          repositories
        )}
      </span>
      {names ? (
        <ListedNames
          environmentId={props.environmentId}
          installationId={installationId}
          count={account.repositoryCount}
        />
      ) : null}
    </>
  );
}

function ListedNames(props: {
  readonly environmentId: string;
  readonly installationId: string;
  readonly count: number | null;
}): ReactNode {
  const { data, isFetching } = useGithubRepositoryNamesQuery(
    props.environmentId,
    props.installationId,
  );
  if (data === undefined)
    return isFetching ? (
      <MutedAgentSpinner />
    ) : (
      <ConnectorLine tone="failed">{COPY.noAnswer}</ConnectorLine>
    );
  const { names, rest } = githubRepositoryNamesShown(
    data,
    props.count,
    LISTED_NAMES,
  );
  return (
    <span className="text-ui-xs wrap-anywhere text-muted-foreground">
      {names.join(", ")}
      {rest === null ? null : ` ${rest}`}
    </span>
  );
}

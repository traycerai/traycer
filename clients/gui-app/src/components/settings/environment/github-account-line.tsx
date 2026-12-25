import { useId, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import type { ConfigurationConnectorServer } from "@traycer-clients/shared/environment/configuration-settings";
import {
  GITHUB_ACCOUNT_COPY as COPY,
  type GithubConnectorAccount,
  type GithubSignIn,
} from "@traycer/protocol/environment/connector-installs";
import { CONNECTOR_LIST_COPY } from "@traycer/protocol/environment/connector-list";
import {
  githubAccountName,
  githubAccountView,
  githubConnectRefusalView,
  type GithubAccountAction,
  type GithubAccountView,
} from "@traycer/protocol/environment/github-account-view";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useGithubRepositoryNamesQuery } from "@/hooks/environment/use-github-accounts";
import type { GithubConnection } from "@/hooks/environment/use-github-connect";
import { environmentQueryKeys } from "@/lib/query-keys";
import { cn } from "@/lib/utils";
import type { GithubDirectConnect } from "@/stores/settings/github-accounts-store";
import { CopyMessageButton } from "./connector-attempt";
import { hasGithubTools } from "./connector-list-model";
import { githubInstallTrip } from "./connector-selection";
import {
  ConnectorLine,
  ConnectorMenu,
  type ConnectorMenuItem,
  type ConnectorTone,
} from "./connector-list-row";
import type { ConnectorRowPage } from "./connector-settled-row";
import { GithubAgentsDialog } from "./github-agents-dialog";
import { GithubAvatar } from "./github-avatar";
import { OnGithub } from "./github-dialog";
import { GithubDisconnectQuestion } from "./github-questions";
import { GithubRepositoriesDialog } from "./github-repositories-dialog";
import {
  useConfigurationName,
  useKnownConfigurationName,
} from "./mcp-servers-model";
import {
  useGithubAccountPage,
  type OpenGithubPage,
} from "./use-github-account-page";

/** The frame of a line under GitHub's row. */
export function GithubLine(props: {
  readonly id: string;
  readonly nameId: string | undefined;
  readonly name: string;
  readonly picture: ReactNode;
  readonly tone: ConnectorTone | null;
  readonly line: ReactNode;
  /** Buttons that take a line of their own where there is little room. */
  readonly buttons: ReactNode;
  readonly wraps: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const { tone, wraps } = props;
  return (
    <li
      data-connector={`github/${props.id}`}
      tabIndex={-1}
      className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-border/60 py-1.5 pr-3 outline-none"
    >
      {props.picture}
      <span className="flex min-w-0 flex-1 basis-40 flex-col">
        <span
          id={props.nameId}
          className="text-ui-sm font-medium wrap-anywhere"
        >
          {props.name}
        </span>
        {tone === null ? null : (
          <span role="status">
            <ConnectorLine tone={tone}>{props.line}</ConnectorLine>
          </span>
        )}
      </span>
      <div
        className={cn(
          "ml-auto flex flex-wrap items-center justify-end gap-1.5 empty:hidden",
          wraps &&
            "@max-[560px]:w-full @max-[560px]:justify-start @max-[560px]:pl-10",
        )}
      >
        {props.buttons}
      </div>
      {props.children}
    </li>
  );
}

interface AccountLineProps {
  readonly page: ConnectorRowPage;
  readonly connection: GithubConnection;
  readonly toolsServer: ConfigurationConnectorServer | undefined;
}

/** A connected account, one that no longer is, or a request to an owner. */
export function GithubAccountLine(
  props: AccountLineProps & {
    readonly account: GithubConnectorAccount;
    /** Its connection without a browser, while that isn't settled. */
    readonly connect: GithubDirectConnect | null;
  },
): ReactNode {
  const { page, connection, account, connect } = props;
  const environment = useKnownConfigurationName();
  const github = connection.row?.github;
  const removing = connection.disconnecting === account.linkId;
  if (connect !== null)
    return (
      <GithubConnectLine
        canEdit={page.canEdit}
        connection={connection}
        connect={connect}
      />
    );
  const view = githubAccountView(
    account,
    { signIn: github?.signIn, accounts: github?.accounts ?? [] },
    environment,
  );
  if (removing && view.giveUp === null)
    return (
      <BusyLine
        id={account.linkId}
        account={account}
        line={COPY.disconnecting}
      />
    );
  return (
    <SettledLine
      page={page}
      connection={connection}
      toolsServer={props.toolsServer}
      account={account}
      view={view}
      removing={removing}
    />
  );
}

function BusyLine(props: {
  readonly id: string;
  readonly account: Pick<GithubDirectConnect, "accountLogin" | "accountType">;
  readonly line: string;
}): ReactNode {
  const { account } = props;
  return (
    <GithubLine
      id={props.id}
      nameId={undefined}
      name={githubAccountName(account.accountLogin)}
      picture={<AccountPicture account={account} />}
      tone="busy"
      line={props.line}
      buttons={null}
      wraps={false}
    >
      {null}
    </GithubLine>
  );
}

function AccountPicture(props: {
  readonly account: Pick<GithubDirectConnect, "accountLogin" | "accountType">;
}): ReactNode {
  const { accountLogin, accountType } = props.account;
  return (
    <GithubAvatar
      login={accountLogin}
      organization={accountType === "Organization"}
    />
  );
}

/** An account while it is connected without a browser, and when that failed. */
export function GithubConnectLine(props: {
  readonly canEdit: boolean;
  readonly connection: GithubConnection;
  readonly connect: GithubDirectConnect;
}): ReactNode {
  const { connection, connect } = props;
  const { installationId, code } = connect;
  const nameId = useId();
  const name = githubAccountName(connect.accountLogin);
  if (code === null)
    return (
      <BusyLine id={installationId} account={connect} line={COPY.connecting} />
    );
  const view = githubConnectRefusalView(code, name);
  return (
    <GithubLine
      id={installationId}
      nameId={nameId}
      name={name}
      picture={<AccountPicture account={connect} />}
      tone={view.tone}
      line={view.line}
      wraps={view.action !== null || view.message !== null}
      buttons={
        props.canEdit ? (
          <>
            <OwnerMessage message={view.message} nameId={nameId} />
            <ActionButton
              action={view.action}
              name={name}
              nameId={nameId}
              disabled={connection.busy}
              onPress={(action) => connection.goOn(connect, action)}
            />
            <DismissButton
              nameId={nameId}
              disabled={false}
              onPress={() => connection.dismissConnect(installationId)}
            />
          </>
        ) : null
      }
    >
      {null}
    </GithubLine>
  );
}

/** The action of an account's own line, on the way that needs no browser first. */
function pressAccountAction(
  connection: GithubConnection,
  account: GithubConnectorAccount,
  action: GithubAccountAction,
  openPage: OpenGithubPage,
): void {
  const { accountLogin, accountType, linkId, installationId } = account;
  const github = connection.row?.github;
  switch (action.kind) {
    case "open":
      openPage(account, action.url);
      return;
    case "install":
      connection.start(githubInstallTrip(accountLogin, linkId));
      return;
    case "sign-in":
      if (action.linkId === null) connection.choose();
      else connection.start({ trip: "connect", linkId: action.linkId });
      return;
    case "again":
    case "connect":
      if (installationId === undefined || github === undefined)
        connection.start({ trip: "connect", linkId });
      else
        connection.connectAccount(
          { installationId, accountLogin, accountType },
          github.signIn?.version ?? github.selectionVersion,
        );
  }
}

type AccountWindow = {
  readonly kind: "repositories" | "agents" | "disconnect";
  readonly opener: HTMLElement;
  /** The account as it stood at the press is the one a Disconnect sends. */
  readonly pressed: GithubConnectorAccount;
};

/** Whether what an open window needs is still there. */
function windowOffered(
  kind: AccountWindow["kind"] | null,
  namesFor: string | null,
  toolsServer: AccountLineProps["toolsServer"],
): boolean {
  if (kind === "repositories") return namesFor !== null;
  return kind !== "agents" || toolsServer !== undefined;
}

function SettledLine(
  props: AccountLineProps & {
    readonly account: GithubConnectorAccount;
    readonly view: GithubAccountView;
    readonly removing: boolean;
  },
): ReactNode {
  const { page, connection, account, view, removing } = props;
  const { canEdit } = page;
  const nameId = useId();
  const name = githubAccountName(account.accountLogin);
  const namesFor = canEdit
    ? repositoriesReadFor(account, connection.row?.github.signIn)
    : null;
  const [window, setWindow] = useState<AccountWindow | null>(null);
  // Only a press opens one: what closed under the person stays closed.
  const offered =
    canEdit && windowOffered(window?.kind ?? null, namesFor, props.toolsServer);
  if (window !== null && !offered) setWindow(null);
  const open = (kind: AccountWindow["kind"], opener: HTMLElement): void =>
    setWindow({ kind, opener, pressed: account });
  const { scope } = connection;
  const openPage = useGithubAccountPage(connection, async () => {
    await Promise.all([
      connection.reread(),
      scope?.client.invalidateQueries({
        queryKey: environmentQueryKeys.githubAccounts(
          scope.environmentId,
          scope.viewerId,
        ),
      }),
    ]);
  });
  const items = useAccountMenu({ ...props, open, openPage });
  return (
    <GithubLine
      id={account.linkId}
      nameId={nameId}
      name={name}
      picture={<AccountPicture account={account} />}
      tone={view.tone}
      line={
        <>
          {view.line}
          <Repositories
            words={view.repositories}
            nameId={nameId}
            onOpen={
              namesFor === null
                ? null
                : (opener) => open("repositories", opener)
            }
          />
        </>
      }
      wraps={
        canEdit ? view.action !== null || view.giveUp === "stop-waiting" : false
      }
      buttons={
        canEdit ? (
          <>
            <OwnerMessage message={view.message} nameId={nameId} />
            <ActionButton
              action={view.action}
              name={name}
              nameId={nameId}
              disabled={connection.busy}
              onPress={(action) =>
                pressAccountAction(connection, account, action, openPage)
              }
            />
            <GiveUpButton
              view={view}
              nameId={nameId}
              disabled={connection.busy}
              removing={removing}
              onPress={() => void connection.disconnect(account)}
            />
            <ConnectorMenu
              name={name}
              items={items}
              pending={false}
              held={connection.busy}
            />
          </>
        ) : null
      }
    >
      {window === null || scope === null ? null : (
        <AccountWindows
          {...props}
          name={name}
          environmentId={scope.environmentId}
          installationId={namesFor}
          window={window}
          openPage={openPage}
          onClose={() => setWindow(null)}
        />
      )}
    </GithubLine>
  );
}

/**
 * The installation whose repositories the person can have named, if any. The
 * names are read with the person's own GitHub sign-in.
 */
function repositoriesReadFor(
  account: GithubConnectorAccount,
  signIn: GithubSignIn | undefined,
): string | null {
  const signedIn = signIn?.status === "linked" || signIn?.status === "known";
  return signedIn &&
    account.status === "connected" &&
    account.repositorySelection === "selected"
    ? (account.installationId ?? null)
    : null;
}

function Repositories(props: {
  readonly words: string | null;
  readonly nameId: string;
  /** Null where they can't be named. */
  readonly onOpen: ((opener: HTMLElement) => void) | null;
}): ReactNode {
  const { words, onOpen } = props;
  if (words === null) return null;
  return (
    <>
      {" · "}
      {onOpen === null ? (
        words
      ) : (
        <Button
          type="button"
          variant="quiet-link"
          size="inline-xs"
          aria-describedby={props.nameId}
          onClick={(event) => onOpen(event.currentTarget)}
        >
          {words}
        </Button>
      )}
    </>
  );
}

function useAccountMenu(
  props: AccountLineProps & {
    readonly account: GithubConnectorAccount;
    readonly view: GithubAccountView;
    readonly open: (kind: AccountWindow["kind"], opener: HTMLElement) => void;
    readonly openPage: OpenGithubPage;
  },
): readonly ConnectorMenuItem[] {
  const { account, toolsServer, open } = props;
  const environment = useConfigurationName();
  const { manageUrl, alsoIn } = account;
  // A request or a line that is only a notice has a button to be rid of it.
  if (props.view.giveUp !== null) return [];
  const above: ConnectorMenuItem[] = [];
  if (account.status === "connected" && manageUrl !== null)
    above.push({
      label: COPY.changeRepositories,
      detail: alsoIn?.length ? COPY.alsoChanges(alsoIn) : null,
      external: true,
      opensPanel: false,
      destructive: false,
      onSelect: () => props.openPage(account, manageUrl),
    });
  if (toolsServer !== undefined && hasGithubTools(toolsServer))
    above.push({
      label: COPY.agents,
      opensPanel: false,
      destructive: false,
      onSelect: (menu) => open("agents", menu),
    });
  return [
    ...above,
    {
      label: COPY.disconnectFrom(environment),
      separated: above.length > 0,
      opensPanel: false,
      destructive: true,
      onSelect: (menu) => open("disconnect", menu),
    },
  ];
}

function AccountWindows(
  props: AccountLineProps & {
    readonly account: GithubConnectorAccount;
    readonly name: string;
    readonly environmentId: string;
    /** Whose repositories can be named. Null while they can't be. */
    readonly installationId: string | null;
    readonly window: AccountWindow;
    readonly openPage: OpenGithubPage;
    readonly onClose: () => void;
  },
): ReactNode {
  const { account, connection, toolsServer, installationId, onClose } = props;
  const { kind, opener, pressed } = props.window;
  switch (kind) {
    case "disconnect":
      return (
        <GithubDisconnectQuestion
          account={pressed}
          returnFocusTo={opener}
          onClose={onClose}
          onConfirm={() => {
            onClose();
            void connection.disconnect(pressed);
          }}
        />
      );
    case "agents":
      return toolsServer === undefined ? null : (
        <GithubAgentsDialog
          name={props.name}
          server={toolsServer}
          providers={props.page.providers}
          onIssue={props.page.onIssue}
          returnFocusTo={opener}
          onClose={onClose}
        />
      );
    case "repositories":
      return installationId === null ? null : (
        <AccountRepositories
          account={account}
          environmentId={props.environmentId}
          installationId={installationId}
          openPage={props.openPage}
          returnFocusTo={opener}
          onClose={onClose}
        />
      );
  }
}

function AccountRepositories(props: {
  readonly account: GithubConnectorAccount;
  readonly environmentId: string;
  readonly installationId: string;
  readonly openPage: OpenGithubPage;
  readonly returnFocusTo: HTMLElement;
  readonly onClose: () => void;
}): ReactNode {
  const { account } = props;
  const names = useGithubRepositoryNamesQuery(
    props.environmentId,
    props.installationId,
  );
  const manageUrl = names.data?.manageUrl ?? account.manageUrl;
  return (
    <GithubRepositoriesDialog
      account={account}
      names={names}
      onChange={
        manageUrl === null ? null : () => props.openPage(account, manageUrl)
      }
      returnFocusTo={props.returnFocusTo}
      onClose={props.onClose}
    />
  );
}

function OwnerMessage(props: {
  readonly message: string | null;
  readonly nameId: string;
}): ReactNode {
  return props.message === null ? null : (
    <CopyMessageButton message={props.message} describedBy={props.nameId} />
  );
}

/** Says which account a button is for, where the boards have words for it. */
function actionName(
  { kind, label }: GithubAccountAction,
  name: string,
): string | undefined {
  if (kind === "again") return COPY.named.tryAgain(name);
  if (label === COPY.connect) return COPY.named.connect(name);
  return label === COPY.reconnect ? COPY.named.reconnect(name) : undefined;
}

function ActionButton(props: {
  readonly action: GithubAccountAction | null;
  readonly name: string;
  readonly nameId: string;
  readonly disabled: boolean;
  readonly onPress: (action: GithubAccountAction) => void;
}): ReactNode {
  const { action } = props;
  if (action === null) return null;
  const { kind, label } = action;
  const named = actionName(action, props.name);
  return (
    <Button
      type="button"
      variant={
        kind === "open" || label === COPY.askAgain ? "outline" : "default"
      }
      size="default-touch"
      // Opening the account's page on GitHub takes no write slot.
      disabled={kind !== "open" && props.disabled}
      aria-label={named}
      aria-describedby={named === undefined ? props.nameId : undefined}
      onClick={() => props.onPress(action)}
    >
      {label}
      {kind === "open" || label === COPY.signIn ? <OnGithub /> : null}
    </Button>
  );
}

function GiveUpButton(props: {
  readonly view: GithubAccountView;
  readonly nameId: string;
  readonly disabled: boolean;
  readonly removing: boolean;
  readonly onPress: () => void;
}): ReactNode {
  const { nameId, disabled, onPress } = props;
  switch (props.view.giveUp) {
    case null:
      return null;
    case "dismiss":
      return (
        <DismissButton nameId={nameId} disabled={disabled} onPress={onPress} />
      );
    case "stop-waiting":
      return (
        <Button
          type="button"
          variant="ghost"
          size="default-touch"
          disabled={disabled}
          aria-describedby={nameId}
          onClick={onPress}
        >
          {COPY.stopWaiting}
          {props.removing ? <MutedAgentSpinner /> : null}
        </Button>
      );
  }
}

function DismissButton(props: {
  readonly nameId: string;
  readonly disabled: boolean;
  readonly onPress: () => void;
}): ReactNode {
  return (
    <Button
      type="button"
      variant="muted"
      size="icon"
      disabled={props.disabled}
      aria-label={CONNECTOR_LIST_COPY.dismiss}
      aria-describedby={props.nameId}
      onClick={props.onPress}
    >
      <X />
    </Button>
  );
}

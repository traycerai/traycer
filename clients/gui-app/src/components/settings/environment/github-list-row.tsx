import { useState, type ReactNode } from "react";
import type { ConfigurationConnectorServer } from "@traycer-clients/shared/environment/configuration-settings";
import {
  GITHUB_ACCOUNT_COPY as COPY,
  GITHUB_CONNECT_COPY as CONNECT_COPY,
  type GithubConnectorAccount,
  type GithubSignIn,
} from "@traycer/protocol/environment/connector-installs";
import {
  CONNECTOR_LIST_COPY as LIST_COPY,
  connectorAddress,
} from "@traycer/protocol/environment/connector-list";
import {
  githubAccountView,
  githubHeadView,
  type GithubAccountView,
  type GithubHeadView,
} from "@traycer/protocol/environment/github-account-view";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import type { GithubOperationScope } from "@/hooks/environment/github-account-operations";
import {
  githubSignInChanged,
  useGithubUnlinkCostMutation,
  useGithubUnlinkMutation,
} from "@/hooks/environment/use-github-accounts";
import type { GithubConnection } from "@/hooks/environment/use-github-connect";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { ConnectorAttempt, ConnectorAttemptFailed } from "./connector-attempt";
import {
  AddConnectorBotButton,
  ConnectorBotList,
  ConnectorBotsButton,
} from "./connector-bots";
import {
  attemptInstalledAccount,
  awaitsBots,
  canToggleConnector,
  type ConnectorBots,
  connectorBots,
  connectorConfigured,
  connectorSwitchedOff,
  githubToolsAlone,
  hasGithubTools,
  listedBots,
  serverWithEnabled,
  usageForRow,
} from "./connector-list-model";
import {
  type ConnectorMenuItem,
  ConnectorMenu,
  ConnectorRowHead,
  ConnectorRowPanel,
  ConnectorStatus,
} from "./connector-list-row";
import { githubConnectLines } from "./connector-selection";
import type { ConnectorRowPage } from "./connector-settled-row";
import { DiffersOnLink } from "./environment-host-controls";
import {
  GithubAccountHeader,
  GithubAccountLine,
  GithubConnectLine,
  GithubLine,
} from "./github-account-line";
import { GithubAgentsDialog } from "./github-agents-dialog";
import { GithubAvatar } from "./github-avatar";
import { OnGithub } from "./github-dialog";
import { UNLINK_MY_ACCOUNT, useNewBotItem } from "./connector-row-actions";
import { GithubUnlinkQuestion } from "./github-questions";
import { RemoveServerDialog } from "./remove-server-dialog";
import { focusConnectorMenu } from "./use-connector-focus";
import { useLastUsage, useRowPanel } from "./use-row-panel";
import { useServerRemoval, useServerSwitch } from "./use-server-writes";

interface GithubRowProps {
  readonly page: ConnectorRowPage;
  readonly connection: GithubConnection;
}

/** A single account needs its own line only when it needs attention. */
function singleAccount(connection: GithubConnection) {
  const { row, connects, disconnecting, attempt } = connection;
  if (
    row === undefined ||
    row.github.accounts.length !== 1 ||
    connects.length > 0 ||
    disconnecting !== null ||
    attempt !== null
  )
    return null;
  const account = row.github.accounts[0];
  const view = githubAccountView(account, row.github, null);
  return account.status === "connected" && view.tone === "done"
    ? { account, view }
    : null;
}

export function GithubListRow(
  props: GithubRowProps & {
    readonly managed: readonly ConfigurationConnectorServer[];
    readonly legacy: readonly ConfigurationConnectorServer[];
  },
): ReactNode {
  const { page, connection, managed, legacy } = props;
  const accounts = connection.row?.github.accounts ?? [];
  const { listed, added } = githubConnectLines(accounts, connection.connects);
  const alone = githubToolsAlone(connection, managed);
  const single = singleAccount(connection);
  const separate = single === null ? accounts : [];
  const lines = separate.length + added.length + alone.length + legacy.length;
  return (
    <>
      <GithubHead
        single={
          single === null
            ? null
            : {
                ...single,
                toolsServer: managed.find(
                  (server) => server.serverId === single.account.toolsServerId,
                ),
              }
        }
        page={page}
        connection={connection}
        connecting={connection.connects.length > 0}
        configured={legacy.some(connectorConfigured)}
      />
      {lines === 0 ? null : (
        <ul className="ml-15 flex min-w-0 flex-col pb-1 @max-[420px]:ml-3">
          {separate.map((account) => (
            <GithubAccountLine
              key={account.linkId}
              page={page}
              connection={connection}
              account={account}
              connect={listed.get(account.linkId) ?? null}
              toolsServer={managed.find(
                (server) => server.serverId === account.toolsServerId,
              )}
            />
          ))}
          {added.map((connect) => (
            <GithubConnectLine
              key={connect.installationId}
              canEdit={page.canEdit}
              connection={connection}
              connect={connect}
            />
          ))}
          {alone.map((server) => (
            <GithubToolsLine
              key={server.serverId}
              page={page}
              server={server}
              busy={connection.busy}
            />
          ))}
          {legacy.map((server) => (
            <HandAddedLine
              key={server.serverId}
              page={page}
              server={server}
              busy={connection.busy}
            />
          ))}
        </ul>
      )}
    </>
  );
}

interface SingleAccount {
  readonly account: GithubConnectorAccount;
  readonly view: GithubAccountView;
  readonly toolsServer: ConfigurationConnectorServer | undefined;
}

interface GithubHeadProps extends GithubRowProps {
  readonly single: SingleAccount | null;
  /** A line below connects without a browser, or says why it couldn't. */
  readonly connecting: boolean;
  /** A server added by hand works. */
  readonly configured: boolean;
}

function GithubHead(props: GithubHeadProps): ReactNode {
  const { attempt, row, listOpen, closeList } = props.connection;
  const accounts = row?.github.accounts ?? [];
  if (attempt?.state.kind === "failed") {
    if (!attemptInstalledAccount(attempt, accounts))
      return (
        <ConnectorAttemptFailed
          view={attempt}
          title="GitHub"
          catalogueId="github"
          bots={null}
        />
      );
  } else if (attempt !== null && attempt.state.kind !== "github-switch")
    return (
      <ConnectorAttempt
        view={attempt}
        title="GitHub"
        catalogueId="github"
        bots={null}
        onCopyRequest={null}
      />
    );
  if (listOpen && accounts.length === 0 && !props.connecting)
    return (
      <ConnectorRowHead
        name="GitHub"
        catalogueId="github"
        wraps={false}
        status={
          <ConnectorStatus name="GitHub" tone="busy" line={COPY.chooseAccount}>
            {null}
          </ConnectorStatus>
        }
        actions={
          <Button
            type="button"
            variant="ghost"
            size="default-touch"
            onClick={closeList}
          >
            {LIST_COPY.cancel}
          </Button>
        }
      />
    );
  return props.single === null ? (
    <GithubSettledHead {...props} accountLine={null} accountItems={[]} />
  ) : (
    <GithubAccountHeader
      key={props.single.account.linkId}
      page={props.page}
      connection={props.connection}
      {...props.single}
    >
      {(line, items) => (
        <GithubSettledHead {...props} accountLine={line} accountItems={items} />
      )}
    </GithubAccountHeader>
  );
}

function GithubSettledHead(
  props: GithubHeadProps & {
    readonly accountLine: ReactNode;
    readonly accountItems: readonly ConnectorMenuItem[];
  },
): ReactNode {
  const { page, connection } = props;
  const { disconnecting } = connection;
  const usage = usageForRow(
    connection.row,
    page.githubUsage,
    useLastUsage(page.githubUsage),
  );
  const usedBy = connectorBots(connection.row, usage);
  const [open, setOpen] = useRowPanel(usedBy);
  const listed = open === "bots" ? listedBots(usedBy) : null;
  const github = connection.row?.github;
  const standing = github ?? { accounts: [] };
  const view: GithubHeadView = props.configured
    ? { tone: "done", line: COPY.connected, signsInFor: null }
    : githubHeadView(standing);
  const moving =
    props.connecting ||
    standing.accounts.some(
      ({ linkId, status }) =>
        linkId === disconnecting && status !== "awaiting_approval",
    );
  return (
    <>
      <ConnectorRowHead
        name="GitHub"
        catalogueId="github"
        wraps={false}
        status={
          github === undefined && connection.isFetching ? (
            <MutedAgentSpinner />
          ) : (
            <ConnectorStatus
              name="GitHub"
              tone={github === undefined ? "plain" : view.tone}
              line={github === undefined ? COPY.unavailable : view.line}
            >
              {props.accountLine}
            </ConnectorStatus>
          )
        }
        actions={
          <>
            {awaitsBots(connection.row, usage) ? (
              <span role="status" aria-label="Loading bots">
                <MutedAgentSpinner />
              </span>
            ) : null}
            <ConnectorBotsButton
              usedBy={usedBy}
              expanded={open === "bots"}
              onToggle={() => setOpen(open === "bots" ? null : "bots")}
            />
            <GithubAddBot
              page={page}
              connection={connection}
              usedBy={usedBy}
              moving={moving}
            />
            {page.canEdit && github !== undefined && !moving ? (
              <GithubHeadActions
                connection={connection}
                view={view}
                accountItems={props.accountItems}
              />
            ) : null}
          </>
        }
      />
      {listed === null ? null : (
        <ConnectorRowPanel>
          <ConnectorBotList
            usedBy={listed}
            catalogueId="github"
            canEdit={page.canEdit}
            adding={null}
          />
        </ConnectorRowPanel>
      )}
    </>
  );
}

/** Use connected accounts even while the separate bot count is loading. */
function GithubAddBot({
  page,
  connection,
  usedBy,
  moving,
}: GithubRowProps & {
  readonly usedBy: ConnectorBots;
  readonly moving: boolean;
}): ReactNode {
  const { scope, row } = connection;
  if (scope === null || row === undefined) return null;
  if (moving && connection.disconnecting !== null) return null;
  const connected = row.github.accounts.filter(
    (account) => account.status === "connected",
  );
  if (connected.length === 0) return null;
  const only = connected.length === 1 ? connected[0] : null;
  return (
    <AddConnectorBotButton
      catalogueId="github"
      canEdit={page.canEdit}
      held={moving || page.held || connection.busy}
      adding={null}
      usedBy={{
        environmentId: scope.environmentId,
        place: only?.accountLogin ?? null,
        installKey: only?.installKey ?? null,
        bots: listedBots(usedBy)?.bots ?? [],
      }}
    />
  );
}

function GithubHeadActions(props: {
  readonly connection: GithubConnection;
  readonly view: GithubHeadView;
  readonly accountItems: readonly ConnectorMenuItem[];
}): ReactNode {
  const { connection, view } = props;
  const { scope } = connection;
  const signsIn = view.signsInFor !== null;
  const connected = view.tone === "done";
  return (
    <>
      {connected ? null : (
        <Button
          type="button"
          variant={view.tone === "failed" ? "default" : "outline"}
          size="default-touch"
          disabled={connection.busy}
          onClick={connection.connect}
        >
          {signsIn ? COPY.signIn : COPY.addAccount}
          {signsIn ? <OnGithub /> : null}
        </Button>
      )}
      {scope === null ? null : (
        <GithubUserMenu
          key={JSON.stringify([scope.environmentId, scope.viewerId])}
          connection={connection}
          scope={scope}
          connected={connected}
          accountItems={props.accountItems}
        />
      )}
    </>
  );
}

function GithubUserMenu(props: {
  readonly accountItems: readonly ConnectorMenuItem[];
  readonly connection: GithubConnection;
  readonly scope: GithubOperationScope;
  readonly connected: boolean;
}): ReactNode {
  const { connection, scope, connected } = props;
  const github = connection.row?.github;
  // A configured hand-added server can connect the row without an App
  // account. It has no trigger picker, so keep New bot in its menu.
  const newBot = useNewBotItem("github", null);
  const hasApp = github?.accounts.some(
    (account) => account.status === "connected",
  );
  const signIn = github?.signIn;
  const linked = signIn?.status === "linked" || signIn?.status === "ended";
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const cost = useGithubUnlinkCostMutation(() => scope);
  const unlink = useGithubUnlinkMutation(() => scope);
  const slot = useWriteSlot<"unlink">();
  const close = (): void => cost.reset();
  const ask = (menu: HTMLElement, version: string): void => {
    setOpener(menu);
    connection.say(null);
    cost.mutate(version, {
      onError: () => connection.say(CONNECT_COPY.unlinkFailed),
    });
  };
  const confirm = (asked: string): void => {
    const release = slot.take("unlink");
    if (release === null) return;
    unlink.mutate(asked, {
      onSuccess: close,
      onError: (error) => {
        close();
        connection.say(
          githubSignInChanged(error)
            ? CONNECT_COPY.changed
            : CONNECT_COPY.unlinkFailed,
        );
      },
      onSettled: release,
    });
  };
  const items = githubMenu({
    newBot: connected && !hasApp ? newBot : null,
    connection,
    connected,
    signIn,
    ask,
    accountItems: props.accountItems,
  });
  return (
    <>
      <ConnectorMenu
        name="GitHub"
        pending={cost.isPending}
        held={connection.busy}
        items={items}
      />
      {!linked || opener === null || cost.data === undefined ? null : (
        <GithubUnlinkQuestion
          loss={cost.data.loss}
          pending={slot.holder !== null}
          returnFocusTo={opener}
          onClose={close}
          onConfirm={() => confirm(cost.data.version)}
        />
      )}
    </>
  );
}

function githubMenu({
  newBot,
  connection,
  connected,
  signIn,
  ask,
  accountItems,
}: {
  readonly accountItems: readonly ConnectorMenuItem[];
  readonly connection: GithubConnection;
  readonly connected: boolean;
  readonly newBot: ConnectorMenuItem | null;
  readonly signIn: GithubSignIn | undefined;
  readonly ask: (menu: HTMLElement, version: string) => void;
}): readonly ConnectorMenuItem[] {
  const items: ConnectorMenuItem[] = [];
  const linked = signIn?.status === "linked" || signIn?.status === "ended";
  if (connected || linked || connection.listNeedsSignIn)
    items.push({
      label: COPY.anotherAccount,
      opensPanel: false,
      destructive: false,
      onSelect: connection.anotherAccount,
    });
  items.push(...accountItems.filter((item) => !item.destructive));
  if (newBot !== null) items.push(newBot);
  if (linked && signIn.login !== null)
    items.push({
      label: UNLINK_MY_ACCOUNT,
      opensPanel: false,
      destructive: true,
      onSelect: (menu) => ask(menu, signIn.version),
    });
  return [...items, ...accountItems.filter((item) => item.destructive)];
}

/** An account's tools while the accounts themselves can't be read. */
function GithubToolsLine(props: {
  readonly page: ConnectorRowPage;
  readonly server: ConfigurationConnectorServer;
  readonly busy: boolean;
}): ReactNode {
  const { page, server } = props;
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  if (opener !== null && !page.canEdit) setOpener(null);
  const login = server.managedGithub?.accountLogin ?? null;
  const name = login ?? server.name;
  return (
    <GithubLine
      id={server.serverId}
      nameId={undefined}
      name={name}
      picture={<GithubAvatar login={login} organization={false} />}
      tone={null}
      line={null}
      wraps={false}
      buttons={
        page.canEdit && hasGithubTools(server) ? (
          <ConnectorMenu
            name={name}
            items={[
              {
                label: COPY.agents,
                opensPanel: false,
                destructive: false,
                onSelect: setOpener,
              },
            ]}
            pending={false}
            held={props.busy}
          />
        ) : null
      }
    >
      {opener === null ? null : (
        <GithubAgentsDialog
          name={name}
          server={server}
          providers={page.providers}
          onIssue={page.onIssue}
          returnFocusTo={opener}
          onClose={() => setOpener(null)}
        />
      )}
    </GithubLine>
  );
}

/** A GitHub server somebody added by hand, before accounts had lines. */
function HandAddedLine(props: {
  readonly page: ConnectorRowPage;
  readonly server: ConfigurationConnectorServer;
  readonly busy: boolean;
}): ReactNode {
  const { page, server, busy } = props;
  const writes = {
    server,
    displayName: server.name,
    fence: null,
    onIssue: page.onIssue,
  };
  const { switching, shown, setServerEnabled } = useServerSwitch(writes);
  const { removing, removeServer } = useServerRemoval(writes);
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  // A right that returns must not bring back a question its loss took away.
  if (opener !== null && !page.canEdit) setOpener(null);
  const effectiveServer = serverWithEnabled(server, shown);
  const off = connectorSwitchedOff(effectiveServer);
  const address = connectorAddress(server);
  const difference = page.differences.get(server.serverId);
  return (
    <GithubLine
      id={server.serverId}
      nameId={undefined}
      name={server.name}
      picture={null}
      tone="plain"
      line={off ? LIST_COPY.off(address) : address}
      wraps={false}
      buttons={
        <>
          {difference === undefined ? null : (
            <DiffersOnLink
              hosts={page.overrideHosts}
              diffingHostIds={[...difference.keys()]}
              filteredProviderTargets={difference}
              tab="providers"
              providerId={null}
              segment="connectors"
              focusKey={server.serverId}
              returnTo={{ section: "mcp-servers", label: LIST_COPY.title }}
              hostFilterLabel={server.name}
              className={undefined}
            />
          )}
          {page.canEdit && off ? (
            <Button
              type="button"
              variant="outline"
              size="default-touch"
              aria-label={`${LIST_COPY.turnOn} ${server.name}`}
              disabled={
                switching ||
                removing ||
                !canToggleConnector(effectiveServer, page.held || busy)
              }
              onClick={(event) => {
                focusConnectorMenu(event.currentTarget);
                setServerEnabled(true);
              }}
            >
              {LIST_COPY.turnOn}
            </Button>
          ) : null}
          {page.canEdit ? (
            <ConnectorMenu
              name={server.name}
              items={[
                {
                  label: COPY.disconnect,
                  opensPanel: false,
                  destructive: true,
                  onSelect: setOpener,
                },
              ]}
              pending={switching || removing}
              held={page.held || busy}
            />
          ) : null}
        </>
      }
    >
      {opener === null ? null : (
        <RemoveServerDialog
          server={server}
          displayName={server.name}
          disconnects
          linear={false}
          bots={null}
          effect={null}
          pending={removing}
          returnFocusTo={opener}
          onOpenChange={() => setOpener(null)}
          onConfirm={() => removeServer(true, () => setOpener(null))}
        />
      )}
    </GithubLine>
  );
}

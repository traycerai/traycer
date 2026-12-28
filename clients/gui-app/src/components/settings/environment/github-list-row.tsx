import { useRef, useState, type ReactNode } from "react";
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
  connectorSwitchedOff,
  githubToolsAlone,
  hasGithubTools,
  listedBots,
  serverWithEnabled,
  usageForRow,
} from "./connector-list-model";
import {
  type ConnectorMenuGroup,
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
import {
  DropdownMenuItem,
  DropdownMenuLabel,
} from "@/components/ui/dropdown-menu";
import { useLastUsage, useRowPanel } from "./use-row-panel";
import {
  useAnyServerWritePending,
  useServerRemoval,
  useServerSwitch,
} from "./use-server-writes";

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
  const lines = separate.length + added.length + alone.length;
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
        legacy={legacy}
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
  readonly legacy: readonly ConfigurationConnectorServer[];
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

function activeServer(server: ConfigurationConnectorServer): boolean {
  return (
    server.item !== null &&
    (server.oauthConnected ||
      server.ownCredential ||
      (!server.oauthPresent && server.credential.kind === "secret"))
  );
}

function serverStanding(
  servers: readonly ConfigurationConnectorServer[],
): GithubHeadView {
  const active = servers.filter(activeServer);
  if (active.length > 1)
    return {
      tone: "done",
      line: LIST_COPY.connected(`${active.length} MCP servers`),
      signsInFor: null,
    };
  if (active.length === 1 && active[0].hasCustomHeaders)
    return { tone: "plain", line: "On", signsInFor: null };
  if (active.length === 1)
    return active[0].oauthConnected
      ? {
          tone: "done",
          line: LIST_COPY.connected("MCP server"),
          signsInFor: null,
        }
      : { tone: "plain", line: "On · API key", signsInFor: null };
  const ended = servers.find(
    (server) => server.item !== null && server.authType === "OAUTH",
  );
  return ended
    ? {
        tone: "waiting",
        line: LIST_COPY.notLoggedIn(connectorAddress(ended)),
        signsInFor: null,
      }
    : { tone: "plain", line: LIST_COPY.off(null), signsInFor: null };
}

function headView(
  standing: Parameters<typeof githubHeadView>[0],
  legacy: readonly ConfigurationConnectorServer[],
) {
  const account = githubHeadView(standing);
  if (!legacy.length || account.tone === "done") return account;
  if (!standing.accounts.length || legacy.some(activeServer))
    return serverStanding(legacy);
  return account;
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
  const hasServers = props.legacy.length > 0;
  const view = headView(standing, props.legacy);
  const unavailable = github === undefined && !hasServers;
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
          unavailable && connection.isFetching ? (
            <MutedAgentSpinner />
          ) : (
            <ConnectorStatus
              name="GitHub"
              tone={unavailable ? "plain" : view.tone}
              line={unavailable ? COPY.unavailable : view.line}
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
            {page.canEdit && !unavailable && !moving ? (
              <GithubHeadActions
                page={page}
                servers={props.legacy}
                connection={connection}
                view={githubHeadView(standing)}
                accountItems={props.accountItems}
              />
            ) : (
              <GithubViewerMenu page={page} servers={props.legacy} />
            )}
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

interface ServerQuestion {
  readonly name: string;
  readonly id: string;
  readonly opener: HTMLButtonElement;
}

function lastActiveServer(
  selected: ConfigurationConnectorServer,
  servers: readonly ConfigurationConnectorServer[],
  connection: GithubConnection,
): boolean {
  return (
    activeServer(selected) &&
    !connection.row?.github.accounts.some(
      (account) => account.status === "connected",
    ) &&
    !servers.some((server) => server !== selected && activeServer(server))
  );
}

/** Reserve saved names before assigning numbers to duplicate names. */
function serverLabels(servers: readonly { readonly name: string }[]): string[] {
  const reserved = new Set(servers.map((server) => server.name));
  return servers.map((server) => {
    const { name } = server;
    if (!servers.some((other) => other !== server && other.name === name))
      return name;
    let number = 1;
    while (reserved.has(`${name} ${number}`)) number += 1;
    const label = `${name} ${number}`;
    reserved.add(label);
    return label;
  });
}

function useServerMenu(
  servers: readonly ConfigurationConnectorServer[],
  page: ConnectorRowPage,
  connection: GithubConnection,
) {
  const [question, ask] = useState<ServerQuestion | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const selected = servers.find((server) => server.serverId === question?.id);
  if (question && !selected) ask(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const names = serverLabels(servers);
  const extraItems: ConnectorMenuGroup | undefined =
    servers.length === 0
      ? undefined
      : {
          triggerRef,
          items: (
            <>
              {servers.length > 1 ? (
                <DropdownMenuLabel>MCP servers</DropdownMenuLabel>
              ) : null}
              {servers.map((server, index) => {
                return (
                  <ServerMenuItems
                    key={server.serverId}
                    page={page}
                    server={server}
                    name={servers.length === 1 ? null : names[index]}
                    triggerRef={triggerRef}
                    ask={ask}
                  />
                );
              })}
            </>
          ),
        };
  const dialogs = (
    <>
      {failure && servers.some((server) => server.serverId === failure) ? (
        <span role="alert" className="text-ui-xs text-destructive">
          Couldn't remove this server.
        </span>
      ) : null}
      {question && selected ? (
        <ServerQuestionDialog
          key={selected.serverId}
          server={selected}
          name={question.name}
          stopsBots={lastActiveServer(selected, servers, connection)}
          setFailure={setFailure}
          page={page}
          opener={question.opener}
          close={() => ask(null)}
        />
      ) : null}
    </>
  );
  return { extraItems, dialogs };
}

function GithubHeadActions(props: {
  readonly page: ConnectorRowPage;
  readonly servers: readonly ConfigurationConnectorServer[];
  readonly connection: GithubConnection;
  readonly view: GithubHeadView;
  readonly accountItems: readonly ConnectorMenuItem[];
}): ReactNode {
  const { connection, view } = props;
  const { scope } = connection;
  const signsIn = view.signsInFor !== null;
  const { servers, page } = props;
  const hasServers = servers.length > 0;
  const choose = hasServers && connection.row?.github.accounts.length === 0;
  const showButton = hasServers ? choose || signsIn : view.tone !== "done";
  const pending = useAnyServerWritePending(servers);
  const { extraItems, dialogs } = useServerMenu(servers, page, connection);
  const accountAction = signsIn ? COPY.signIn : COPY.addAccount;
  return (
    <>
      {!connection.row || !showButton ? null : (
        <Button
          type="button"
          variant={view.tone === "failed" ? "default" : "outline"}
          size="default-touch"
          disabled={connection.busy}
          onClick={connection.connect}
        >
          {choose ? COPY.chooseAccount : accountAction}
          {signsIn ? <OnGithub /> : null}
        </Button>
      )}
      {scope === null ? (
        <ConnectorMenu
          name="GitHub"
          pending={pending}
          held={connection.busy || page.held}
          items={[]}
          extraItems={extraItems}
        />
      ) : (
        <GithubUserMenu
          pending={pending}
          extraItems={extraItems}
          key={JSON.stringify([scope.environmentId, scope.viewerId])}
          connection={connection}
          scope={scope}
          servers={servers}
          accountItems={props.accountItems}
        />
      )}
      {dialogs}
    </>
  );
}

function GithubUserMenu(props: {
  readonly pending: boolean;
  readonly extraItems: ConnectorMenuGroup | undefined;
  readonly accountItems: readonly ConnectorMenuItem[];
  readonly connection: GithubConnection;
  readonly scope: GithubOperationScope;
  readonly servers: readonly ConfigurationConnectorServer[];
}): ReactNode {
  const { connection, scope, servers } = props;
  const github = connection.row?.github;
  const newBot = useNewBotItem("github", null);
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
    newBot,
    connection,
    servers,
    signIn,
    ask,
    accountItems: props.accountItems,
  });
  return (
    <>
      <ConnectorMenu
        name="GitHub"
        pending={cost.isPending || props.pending}
        extraItems={props.extraItems}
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
  servers,
  signIn,
  ask,
  accountItems,
}: {
  readonly accountItems: readonly ConnectorMenuItem[];
  readonly connection: GithubConnection;
  readonly servers: readonly ConfigurationConnectorServer[];
  readonly newBot: ConnectorMenuItem;
  readonly signIn: GithubSignIn | undefined;
  readonly ask: (menu: HTMLElement, version: string) => void;
}): readonly ConnectorMenuItem[] {
  const items: ConnectorMenuItem[] = [];
  const linked = signIn?.status === "linked" || signIn?.status === "ended";
  const accounts = connection.row?.github.accounts ?? [];
  const hasApp = accounts.some((account) => account.status === "connected");
  const anotherAccount =
    servers.length > 0
      ? accounts.length > 0 || linked
      : hasApp || linked || connection.listNeedsSignIn;
  if (anotherAccount)
    items.push({
      label: COPY.anotherAccount,
      opensPanel: false,
      destructive: false,
      onSelect: connection.anotherAccount,
    });
  items.push(...accountItems.filter((item) => !item.destructive));
  // A hand-added server has no trigger picker, even beside a pending account.
  if (!hasApp && servers.some(activeServer)) items.push(newBot);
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

function ServerDifference({
  page,
  server,
}: {
  readonly page: ConnectorRowPage;
  readonly server: ConfigurationConnectorServer;
}): ReactNode {
  const difference = page.differences.get(server.serverId);
  if (!difference) return null;
  return (
    <DiffersOnLink
      inMenu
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
  );
}

/** A viewer can inspect the host overrides without changing the connector. */
function GithubViewerMenu({
  page,
  servers,
}: {
  readonly page: ConnectorRowPage;
  readonly servers: readonly ConfigurationConnectorServer[];
}): ReactNode {
  const triggerRef = useRef<HTMLButtonElement>(null);
  if (page.canEdit) return null;
  const different = servers.filter((server) =>
    page.differences.has(server.serverId),
  );
  if (!different.length) return null;
  const items = different.map((server) => (
    <ServerDifference key={server.serverId} page={page} server={server} />
  ));
  return (
    <ConnectorMenu
      name="GitHub"
      items={[]}
      pending={false}
      held={false}
      extraItems={{ triggerRef, items }}
    />
  );
}

function ServerMenuItems(props: {
  readonly page: ConnectorRowPage;
  readonly server: ConfigurationConnectorServer;
  readonly name: string | null;
  readonly triggerRef: ConnectorMenuGroup["triggerRef"];
  readonly ask: (question: ServerQuestion) => void;
}): ReactNode {
  const { server, page } = props;
  const { switching, shown, setServerEnabled } = useServerSwitch({
    server,
    displayName: server.name,
    fence: null,
    onIssue: page.onIssue,
  });
  const effectiveServer = serverWithEnabled(server, shown);
  const name = props.name ?? "MCP server";
  return (
    <>
      <ServerDifference page={page} server={server} />

      {connectorSwitchedOff(effectiveServer) ? (
        <DropdownMenuItem
          disabled={
            !canToggleConnector(effectiveServer, switching || page.held)
          }
          onSelect={() => setServerEnabled(true)}
        >
          <span className="min-w-0 wrap-anywhere">
            {props.name === null
              ? LIST_COPY.turnOn
              : `${LIST_COPY.turnOn} ${name}`}
          </span>
        </DropdownMenuItem>
      ) : null}
      <DropdownMenuItem
        variant="destructive"
        disabled={switching || page.held}
        onSelect={() => {
          const opener = props.triggerRef.current;
          if (opener) props.ask({ id: server.serverId, name, opener });
        }}
      >
        <span className="min-w-0 wrap-anywhere">{`${LIST_COPY.remove} ${name}`}</span>
      </DropdownMenuItem>
    </>
  );
}

function ServerQuestionDialog(props: {
  readonly name: string;
  readonly stopsBots: boolean;
  readonly setFailure: (id: string | null) => void;
  readonly page: ConnectorRowPage;
  readonly server: ConfigurationConnectorServer;
  readonly opener: HTMLButtonElement;
  readonly close: () => void;
}): ReactNode {
  const { server, page, opener, close } = props;
  const { removing, removeServer } = useServerRemoval({
    server,
    displayName: server.name,
    fence: null,
    onIssue: (issue) => {
      props.setFailure(issue ? server.serverId : null);
      if (issue?.kind !== "refused") page.onIssue(issue);
    },
    onRemoveError: () => props.setFailure(server.serverId),
  });
  return (
    <RemoveServerDialog
      server={server}
      displayName={props.name}
      githubServer={{ stopsBots: props.stopsBots }}
      disconnects={false}
      linear={false}
      bots={null}
      effect={null}
      pending={removing}
      returnFocusTo={opener}
      onOpenChange={close}
      onConfirm={() => {
        props.setFailure(null);
        removeServer(false, close);
      }}
    />
  );
}

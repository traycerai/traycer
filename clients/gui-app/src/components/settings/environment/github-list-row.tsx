import { useId, useState, type ReactNode } from "react";
import type { ConfigurationConnectorServer } from "@traycer-clients/shared/environment/configuration-settings";
import {
  GITHUB_ACCOUNT_COPY as COPY,
  githubAccountActions,
  githubAccountStart,
  type GithubConnectorAccount,
} from "@traycer/protocol/environment/connector-installs";
import {
  CONNECTOR_LIST_COPY as LIST_COPY,
  connectorAddress,
  githubFinishMessage,
  githubOwnerMessage,
} from "@traycer/protocol/environment/connector-list";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import type { GithubConnection } from "@/hooks/environment/use-github-connect";
import { useOpenLink } from "@/lib/links/open-link";
import { useConfigurationIsPersonal } from "./configuration-source";
import {
  ConnectorAttempt,
  ConnectorAttemptFailed,
  CopyMessageButton,
} from "./connector-attempt";
import {
  ConnectorBotList,
  ConnectorBotsButton,
  StoppingBots,
} from "./connector-bots";
import { ConnectorCountButton } from "./connector-count-button";
import {
  botsStopping,
  canToggleConnector,
  connectorBots,
  connectorConfigured,
  connectorSwitchedOff,
  hasGithubTools,
  listedBots,
  repositoriesOn,
  serverWithEnabled,
} from "./connector-list-model";
import {
  ConnectorActions,
  ConnectorLine,
  ConnectorMenu,
  ConnectorRowHead,
  ConnectorRowPanel,
  ConnectorStatus,
  type ConnectorMenuItem,
} from "./connector-list-row";
import { RemoveServerDialog } from "./remove-server-dialog";
import type { ConnectorRowPage } from "./connector-settled-row";
import { GithubToolsPanel } from "./connector-tools-panel";
import { DiffersOnLink } from "./environment-host-controls";
import { dropSecondPress } from "./drop-second-press";
import { useConfigurationName } from "./mcp-servers-model";
import { focusConnectorMenu } from "./use-connector-focus";
import { disconnectReach, disconnectTitle } from "./mcp-skills-copy";
import { useLastUsage, useRowPanel } from "./use-row-panel";
import { useServerRemoval, useServerSwitch } from "./use-server-writes";

interface GithubRowProps {
  readonly page: ConnectorRowPage;
  readonly connection: GithubConnection;
}

/** GitHub's row, with a line under it for every account it holds. */
export function GithubListRow(
  props: GithubRowProps & {
    readonly managed: readonly ConfigurationConnectorServer[];
    readonly legacy: readonly ConfigurationConnectorServer[];
  },
): ReactNode {
  const { page, connection, managed, legacy } = props;
  const { canEdit } = page;
  const [disconnecting, setDisconnecting] = useState<string | null>(null);
  const { asking, setAsking } = useDisconnectQuestion(canEdit);
  const accounts = connection.row?.github.accounts ?? [];
  const removing =
    connection.busy && !connection.waiting ? disconnecting : null;
  const disconnect = (account: GithubConnectorAccount): void => {
    if (connection.busy) return;
    setDisconnecting(account.linkId);
    connection.disconnect(account);
  };
  // Tools stay reachable while the accounts themselves can't be read.
  const unmatched = managed.filter(
    (server) =>
      !accounts.some((account) => account.toolsServerId === server.serverId),
  );
  return (
    <>
      <GithubHead page={page} connection={connection} legacy={legacy} />
      {accounts.length + unmatched.length + legacy.length === 0 ? null : (
        <ul className="ml-15 flex min-w-0 flex-col pb-1 @max-[420px]:ml-3">
          {accounts.map((account) => (
            <AccountLine
              key={account.linkId}
              page={page}
              connection={connection}
              account={account}
              toolsServer={managed.find(
                (server) => server.serverId === account.toolsServerId,
              )}
              removing={removing === account.linkId}
              onCancelRequest={() => disconnect(account)}
              onDisconnect={(button) => {
                if (connection.busy) return;
                // The read doesn't say which of several accounts a bot uses.
                const bots =
                  accounts.length === 1
                    ? botsStopping(connection.row, page.usage)
                    : null;
                setAsking({ account, bots, button });
              }}
            />
          ))}
          {unmatched.map((server) => (
            <GithubLine
              key={server.serverId}
              id={server.serverId}
              nameId={null}
              name={server.managedGithub?.accountLogin ?? server.name}
              status={null}
              actions={null}
              items={[]}
              pending={false}
              held={false}
              toolsServer={server}
              page={page}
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
      <DisconnectAccountQuestion
        asking={asking}
        onClose={() => setAsking(null)}
        onConfirm={disconnect}
      />
    </>
  );
}

function GithubHead(
  props: GithubRowProps & {
    readonly legacy: readonly ConfigurationConnectorServer[];
  },
): ReactNode {
  const { attempt } = props.connection;
  if (attempt === null) return <GithubSettledHead {...props} />;
  return attempt.state.kind === "failed" ? (
    <ConnectorAttemptFailed
      view={attempt}
      title="GitHub"
      catalogueId="github"
      bots={null}
    />
  ) : (
    <ConnectorAttempt
      view={attempt}
      title="GitHub"
      catalogueId="github"
      bots={null}
      onCopyRequest={null}
    />
  );
}

function GithubSettledHead(
  props: GithubRowProps & {
    readonly legacy: readonly ConfigurationConnectorServer[];
  },
): ReactNode {
  const { page, connection, legacy } = props;
  const usedBy = connectorBots(connection.row, useLastUsage(page.usage));
  const [open, setOpen] = useRowPanel(usedBy);
  const listed = open === "bots" ? listedBots(usedBy) : null;
  const github = connection.row?.github;
  const connected = (github?.accounts ?? []).filter(
    (account) => account.status === "connected",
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
            <GithubStatus
              unread={github === undefined}
              logins={connected.map(
                (account) => account.accountLogin ?? COPY.account,
              )}
              configured={legacy.some(connectorConfigured)}
            />
          )
        }
        actions={
          <>
            <ConnectorBotsButton
              usedBy={usedBy}
              whenNone={null}
              expanded={open === "bots"}
              onToggle={() => setOpen(open === "bots" ? null : "bots")}
            />
            <ConnectorMenu
              name="GitHub"
              items={
                page.canEdit && github !== undefined
                  ? [
                      {
                        label: COPY.add,
                        opensPanel: false,
                        destructive: false,
                        onSelect: () => connection.connect(null),
                      },
                    ]
                  : []
              }
              pending={false}
              held={connection.busy}
            />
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

function GithubStatus(props: {
  readonly unread: boolean;
  readonly logins: readonly string[];
  readonly configured: boolean;
}): ReactNode {
  const { unread, logins, configured } = props;
  if (unread)
    return (
      <ConnectorStatus name="GitHub" tone="plain" line={COPY.unavailable}>
        {null}
      </ConnectorStatus>
    );
  const connected = logins.length > 0 || configured;
  return (
    <ConnectorStatus
      name="GitHub"
      tone={connected ? "done" : "plain"}
      line={
        connected
          ? LIST_COPY.connected(logins.length > 0 ? logins.join(", ") : null)
          : LIST_COPY.notConnected
      }
    >
      {null}
    </ConnectorStatus>
  );
}

function accountStatus(account: GithubConnectorAccount): ReactNode {
  if (account.status === "connected") {
    const repositories =
      account.manageUrl === null ? repositoriesOn(account) : null;
    return (
      <ConnectorLine tone="done">
        {LIST_COPY.connected(repositories)}
      </ConnectorLine>
    );
  }
  if (account.status === "disconnected")
    return <ConnectorLine tone="failed">{COPY.disconnected}</ConnectorLine>;
  if (account.statusReason !== "github_install_approved")
    return <ConnectorLine tone="waiting">{COPY.requested}</ConnectorLine>;
  return account.viewerCanFinish === false ? (
    <ConnectorLine tone="waiting">
      {LIST_COPY.ownerMustFinish(account.accountLogin)}
    </ConnectorLine>
  ) : (
    <ConnectorLine tone="done">{LIST_COPY.ownerApproved}</ConnectorLine>
  );
}

/** What to send to the owner a request waits for. Null when it waits for none. */
function ownerMessage(account: GithubConnectorAccount): string | null {
  if (account.status !== "awaiting_approval") return null;
  if (account.statusReason !== "github_install_approved")
    return githubOwnerMessage(account.accountLogin);
  return account.viewerCanFinish === false
    ? githubFinishMessage(account.accountLogin)
    : null;
}

interface AccountLineProps extends GithubRowProps {
  readonly account: GithubConnectorAccount;
  /** Its request to an owner is being cancelled, or it is being disconnected. */
  readonly removing: boolean;
  readonly onCancelRequest: () => void;
}

function AccountLine(
  props: AccountLineProps & {
    readonly toolsServer: ConfigurationConnectorServer | undefined;
    readonly onDisconnect: (menu: HTMLButtonElement) => void;
  },
): ReactNode {
  const { page, connection, account } = props;
  const nameId = useId();
  const actions = githubAccountActions(account.status, account.statusReason);
  const disconnecting = props.removing && !actions.cancel;
  return (
    <GithubLine
      id={account.linkId}
      nameId={nameId}
      name={account.accountLogin ?? COPY.account}
      status={accountStatus(account)}
      page={page}
      busy={connection.busy}
      toolsServer={props.toolsServer}
      pending={disconnecting}
      held={connection.busy}
      items={
        page.canEdit && actions.disconnect
          ? [
              {
                label: COPY.disconnect,
                opensPanel: false,
                destructive: true,
                onSelect: props.onDisconnect,
              },
            ]
          : []
      }
      actions={
        <>
          <RepositoriesButton account={account} nameId={nameId} />
          {page.canEdit ? <AccountActions {...props} nameId={nameId} /> : null}
        </>
      }
    />
  );
}

/** A connected account's repositories, which are changed on GitHub. */
function RepositoriesButton(props: {
  readonly account: GithubConnectorAccount;
  readonly nameId: string;
}): ReactNode {
  const open = useOpenLink();
  const { status, manageUrl } = props.account;
  if (status !== "connected" || manageUrl === null) return null;
  return (
    <ConnectorCountButton
      label={repositoriesOn(props.account) ?? COPY.manage}
      onPress={() => void open(manageUrl, "account", null)}
      disabled={false}
      describedBy={props.nameId}
    />
  );
}

/** What an account that isn't connected yet, or no longer, asks of the person. */
function AccountActions(
  props: AccountLineProps & { readonly nameId: string },
): ReactNode {
  const { connection, account, nameId } = props;
  const open = useOpenLink();
  const { cancel } = githubAccountActions(account.status, account.statusReason);
  const start = githubAccountStart(account);
  const message = ownerMessage(account);
  return (
    <>
      {message === null ? null : (
        <CopyMessageButton
          look="row"
          message={message}
          shown={false}
          label={LIST_COPY.copyMessage}
          describedBy={nameId}
        />
      )}
      {start === null ? null : (
        <Button
          type="button"
          // Opening the account's page on GitHub takes no write slot.
          disabled={start.kind === "start" && connection.busy}
          aria-describedby={nameId}
          onClick={
            start.kind === "start"
              ? () => connection.connect(account)
              : () => void open(start.url, "account", null)
          }
        >
          {cancel ? COPY.connect : COPY.reconnect}
        </Button>
      )}
      {cancel ? (
        <Button
          type="button"
          variant="ghost"
          disabled={connection.busy}
          aria-describedby={nameId}
          onClick={props.onCancelRequest}
        >
          {COPY.cancelRequest}
          {props.removing ? <MutedAgentSpinner /> : null}
        </Button>
      ) : null}
    </>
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
      nameId={null}
      name={server.name}
      status={
        <ConnectorLine tone="plain">
          {off ? LIST_COPY.off(address) : address}
        </ConnectorLine>
      }
      page={page}
      busy={busy}
      toolsServer={undefined}
      pending={switching || removing}
      held={page.held || busy}
      items={
        page.canEdit
          ? [
              {
                label: COPY.disconnect,
                opensPanel: false,
                destructive: true,
                onSelect: setOpener,
              },
            ]
          : []
      }
      actions={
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
          {opener !== null ? (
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
          ) : null}
        </>
      }
    />
  );
}

/** One account's line under GitHub's row, and the tools that open below it. */
function GithubLine(props: {
  readonly id: string;
  /** Names its buttons, which read the same on every line. */
  readonly nameId: string | null;
  readonly name: string;
  readonly status: ReactNode;
  readonly actions: ReactNode;
  readonly items: readonly ConnectorMenuItem[];
  readonly pending: boolean;
  readonly held: boolean;
  readonly toolsServer: ConfigurationConnectorServer | undefined;
  readonly page: ConnectorRowPage;
  /** A connection or a disconnect of GitHub's is under way. */
  readonly busy: boolean;
}): ReactNode {
  const { page, name, toolsServer } = props;
  const [toolsOpen, setToolsOpen] = useState(false);
  const hasTools = toolsServer !== undefined && hasGithubTools(toolsServer);
  return (
    <li
      data-connector={`github/${props.id}`}
      tabIndex={-1}
      className="min-w-0 border-t border-border/60 py-1.5 pr-3 outline-none"
    >
      <div className="relative flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 @max-[560px]:has-data-[connector-corner=menu]:**:data-connector-name:pr-8.5 @max-[560px]:**:data-connector-corner:absolute @max-[560px]:**:data-connector-corner:-top-1.25 @max-[560px]:**:data-[connector-corner=menu]:not-only:top-[clamp(--spacing(-1.25),(--spacing(13)-100%)*99,50%-(--spacing(3.5)))] @max-[560px]:**:data-connector-corner:size-7 @max-[560px]:**:data-connector-corner:after:absolute @max-[560px]:**:data-connector-corner:after:-inset-1 @max-[560px]:**:data-connector-corner:focus-visible:ring-inset @max-[560px]:**:data-connector-corner:right-0">
        <span className="flex max-w-full min-w-0 grow flex-col">
          <span
            id={props.nameId ?? undefined}
            data-connector-name=""
            className="text-ui-sm font-medium wrap-anywhere"
          >
            {name}
          </span>
          {props.status}
        </span>
        <ConnectorActions wraps>
          {props.actions}
          <ConnectorMenu
            name={name}
            items={
              hasTools
                ? [
                    {
                      label: LIST_COPY.tools,
                      opensPanel: true,
                      destructive: false,
                      onSelect: () => setToolsOpen(true),
                    },
                    ...props.items,
                  ]
                : props.items
            }
            pending={props.pending}
            held={props.held}
          />
        </ConnectorActions>
      </div>
      {toolsOpen && hasTools ? (
        <div className="pt-2">
          <GithubToolsPanel
            server={toolsServer}
            providers={page.providers}
            canEdit={page.canEdit ? !props.busy : false}
            onIssue={page.onIssue}
            onClose={() => setToolsOpen(false)}
          />
        </div>
      ) : null}
    </li>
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
  /** The bots it stops. Null where the read can't tell. */
  readonly bots: readonly ConnectorUsageBot[] | null;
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
  readonly onConfirm: (account: GithubConnectorAccount) => void;
}) {
  const { asking } = props;
  const personal = useConfigurationIsPersonal();
  const name = useConfigurationName();
  if (asking === null) return null;
  const entry = accountEntry(asking.account);
  const { bots } = asking;
  return (
    <ConfirmDestructiveDialog
      open
      onOpenChange={props.onClose}
      title={disconnectTitle(entry)}
      description={
        // Bots already don't work with an account that is off.
        asking.account.status === "connected"
          ? disconnectReach(
              { personal, name },
              entry,
              "github",
              bots?.length ?? null,
            )
          : null
      }
      cascadeSummary={null}
      actionLabel={COPY.disconnect}
      isPending={false}
      blockedReason={null}
      returnFocusTo={asking.button}
      onConfirm={() => {
        props.onClose();
        props.onConfirm(asking.account);
      }}
    >
      {bots?.length ? <StoppingBots bots={bots} /> : null}
    </ConfirmDestructiveDialog>
  );
}

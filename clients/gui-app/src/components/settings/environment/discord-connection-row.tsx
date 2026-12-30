import { withServiceActivity } from "./bot-activity";
import { useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { CONNECTOR_LIST_COPY as COPY } from "@traycer/protocol/environment/connector-list";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import type {
  DiscordServer,
  DiscordWaitingBot,
} from "@traycer/protocol/environment/connector-discord-bots";
import { useOpenLink } from "@/lib/links/open-link";
import { BotCountButton, ConnectorBotList } from "./connector-bots";
import { useDisconnectLabel, UNLINK_MY_ACCOUNT } from "./connector-row-actions";
import { AttemptWaysOn, ReturnCodeEntry } from "./connector-attempt";
import { attemptPhase, attemptStatus } from "./connector-attempt-status";
import { attemptFailure } from "./connector-list-model";
import {
  ConnectorLine,
  ConnectorMenu,
  ConnectorRowHead,
  ConnectorRowPanel,
  ConnectorStatus,
  type ConnectorTone,
  type ConnectorMenuItem,
} from "./connector-list-row";
import { returnNotice } from "./connector-return-broker";
import type { ConnectorListPage } from "./connector-settled-row";
import {
  DISCORD,
  discordLeaving,
  discordStanding,
  discordStandsConnected,
  type DiscordListing,
} from "./discord-connection-model";
import { CopyDiscordAdminMessage } from "./discord-admin-message";
import { useKnownConfigurationName } from "./mcp-servers-model";
import { useUsageBotLinks } from "./use-usage-bot-links";

const NAME = "Discord";

/** Tells Discord's rows apart, which the list otherwise knows by one name. */
export function DiscordRowPart(props: {
  readonly id: string;
  readonly children: ReactNode;
}): ReactNode {
  return <div data-connector={`${DISCORD}:${props.id}`}>{props.children}</div>;
}

function DiscordRowHead(props: {
  readonly tone: ConnectorTone;
  readonly line: string;
  readonly next: ReactNode;
  readonly menu: ReactNode;
}): ReactNode {
  return (
    <ConnectorRowHead
      name={NAME}
      catalogueId={DISCORD}
      wraps={false}
      status={
        <ConnectorStatus name={NAME} tone={props.tone} line={props.line}>
          {null}
        </ConnectorStatus>
      }
      next={props.next}
      actions={props.menu}
    />
  );
}

/** A new server's row until Discord's page opens. */
export function DiscordComing(): ReactNode {
  return (
    <DiscordRowHead
      tone="busy"
      line={COPY.connecting(NAME)}
      next={null}
      menu={null}
    />
  );
}

function CancelButton(props: {
  readonly disabled: boolean;
  readonly onCancel: () => void;
}): ReactNode {
  return (
    <Button
      type="button"
      variant="muted"
      size="icon"
      aria-label={COPY.cancel}
      disabled={props.disabled}
      onClick={props.onCancel}
    >
      <X aria-hidden />
    </Button>
  );
}

/** A row after an add or a trip to Discord's page that didn't go through. */
export function DiscordFailed(props: {
  readonly line: string;
  /** Null where another try can't help. */
  readonly tryAgain: (() => void) | null;
  readonly dismiss: () => void;
  /** The window holds every control. */
  readonly held: boolean;
}): ReactNode {
  return (
    <DiscordRowHead
      tone="failed"
      line={props.line}
      menu={null}
      next={
        <>
          {props.tryAgain === null ? null : (
            <Button
              type="button"
              disabled={props.held}
              onClick={props.tryAgain}
            >
              {COPY.tryAgain}
            </Button>
          )}
          <Button
            type="button"
            variant="muted"
            size="icon"
            aria-label={COPY.dismiss}
            disabled={props.held}
            onClick={props.dismiss}
          >
            <X aria-hidden />
          </Button>
        </>
      }
    />
  );
}

/** A row while Discord's page is open in the browser. */
export function DiscordTrip(props: {
  readonly trip: NonNullable<DiscordListing["trip"]>;
  /** The window holds every control. */
  readonly held: boolean;
}): ReactNode {
  const { view, tryAgain, leave } = props.trip;
  /** The approval whose code is being typed. The next one starts without. */
  const [typing, setTyping] = useState<number | null>(null);
  const environment = useKnownConfigurationName();
  const phase = attemptPhase(view);
  if (phase === "failed") {
    const { retry, line } = attemptFailure(view, {
      catalogueId: DISCORD,
      name: NAME,
      environment,
      connectorsUrl: null,
    });
    return (
      <DiscordFailed
        line={line}
        tryAgain={retry ? tryAgain : null}
        dismiss={leave}
        held={props.held}
      />
    );
  }
  const entering = phase === "waiting" && typing === view.phase;
  const notice = returnNotice(view);
  const cancels =
    phase === "opening" ||
    phase === "waiting" ||
    phase === "browser-failed" ||
    phase === "codes-spent" ||
    phase === "cancelling";
  return (
    <>
      <DiscordRowHead
        {...attemptStatus(view, phase, NAME, COPY.waiting(NAME))}
        menu={null}
        next={
          entering ? null : (
            <>
              <AttemptWaysOn
                locked={props.held}
                cancelLocked={props.held}
                look="row"
                view={view}
                onEnterCode={() => setTyping(view.phase)}
                onCopyRequest={null}
                onCancel={leave}
              />
              {cancels ? (
                <CancelButton
                  disabled={phase === "cancelling" || props.held}
                  onCancel={leave}
                />
              ) : null}
            </>
          )
        }
      />
      {entering ? (
        <ConnectorRowPanel>
          <ReturnCodeEntry
            locked={props.held}
            look="row"
            view={view}
            name={NAME}
            onBack={() => setTyping(null)}
          />
        </ConnectorRowPanel>
      ) : null}
      {entering || notice === null ? null : (
        <ConnectorRowPanel>
          <span role="alert">
            <ConnectorLine tone="failed">{notice}</ConnectorLine>
          </span>
        </ConnectorRowPanel>
      )}
    </>
  );
}

/** Nobody knows which servers there are. */
export function DiscordUnread(props: {
  readonly fetching: boolean;
  readonly retry: () => void;
}): ReactNode {
  return (
    <DiscordRowHead
      tone="failed"
      line="Couldn't load Discord."
      menu={null}
      next={
        <Button
          type="button"
          variant="outline"
          disabled={props.fetching}
          onClick={props.retry}
        >
          Retry
          {props.fetching ? (
            <AgentSpinningDots
              className={undefined}
              testId="discord-retry-reading"
              variant={undefined}
              tone="muted"
            />
          ) : null}
        </Button>
      }
    />
  );
}

export function DiscordWaitRow(props: {
  readonly wait: DiscordWaitingBot;
  readonly discord: DiscordListing;
  readonly page: ConnectorListPage;
}): ReactNode {
  const { wait, discord, page } = props;
  const { environmentId } = page;
  return (
    <DiscordRowHead
      // The bot first, which is all that tells two waiting rows apart.
      {...(discord.cancelFailed === wait.id
        ? {
            tone: "failed",
            line: `${wait.title} · Couldn't cancel. Try again.`,
          }
        : {
            tone: "busy",
            line: `${wait.title} · Waiting for a server admin`,
          })}
      menu={null}
      next={
        wait.canEdit && environmentId !== null ? (
          <>
            <CopyDiscordAdminMessage
              waiting={{
                environmentId,
                waitingId: wait.id,
                botName: wait.title,
              }}
            />
            <CancelButton
              disabled={page.held || discord.busy}
              onCancel={() => discord.cancelWait(wait)}
            />
          </>
        ) : null
      }
    />
  );
}

interface DiscordServerProps {
  readonly server: DiscordServer;
  readonly discord: DiscordListing;
  readonly page: ConnectorListPage;
}

/** Why Discord did not take the bot that was just added to this server. */
function refusedIn(
  { joined }: DiscordListing,
  { serverId }: DiscordServer,
): string | null {
  return joined?.serverId === serverId ? joined.refused : null;
}

/** A Discord server with Traycer in it, and the bots that answer there. */
export function DiscordServerRow(props: DiscordServerProps): ReactNode {
  const { server, discord } = props;
  const refused = refusedIn(discord, server);
  const [open, setOpen] = useState(false);
  if (discord.leaving.has(server.install.installKey))
    return (
      <DiscordRowHead
        tone="busy"
        line={`Leaving ${server.name}`}
        next={null}
        menu={null}
      />
    );
  const { page } = props;
  const connected = discordStandsConnected(server);
  const repair = server.state === "removed" || server.answersAsTraycer;
  const { environmentId } = page;
  return (
    <>
      <DiscordRowHead
        {...(refused === null
          ? discordStanding(server)
          : { tone: "failed", line: refused })}
        next={
          repair && page.canEdit ? (
            <Button
              type="button"
              disabled={page.held || discord.busy}
              onClick={() => discord.allowAgain(server)}
            >
              {server.state === "removed" ? "Add again" : "Fix in Discord"}
            </Button>
          ) : null
        }
        menu={
          <>
            {connected && environmentId !== null ? (
              <BotCountButton
                count={server.botCount}
                expanded={open}
                onToggle={() => setOpen(!open)}
              />
            ) : null}
            {connected && page.canEdit ? (
              <DiscordAddBotButton {...props} />
            ) : null}
            <DiscordServerMenu {...props} />
          </>
        }
      />
      {open && connected && environmentId !== null ? (
        <ConnectorRowPanel>
          <ConnectorBotList
            usedBy={{
              environmentId,
              installKey: server.install.installKey,
              connectedBy: null,
              connected: true,
              bots: withServiceActivity(
                server.bots,
                "discord",
                page.usage,
                environmentId,
              ),
              more: Math.max(0, server.botCount - server.bots.length),
            }}
            catalogueId={DISCORD}
            canEdit={page.canEdit}
            adding={null}
          />
        </ConnectorRowPanel>
      ) : null}
    </>
  );
}

function DiscordAddBotButton(props: DiscordServerProps): ReactNode {
  const { server, discord, page } = props;
  return (
    <Button
      data-connector-add=""
      type="button"
      variant="outline"
      disabled={page.held}
      // The picker can return focus before Discord answers.
      aria-disabled={discord.busy || undefined}
      aria-busy={discord.adding?.serverId === server.serverId || undefined}
      className="aria-disabled:opacity-50"
      onClick={(event) => {
        if (discord.busy) return;
        discord.addBot(server.serverId, event.currentTarget);
      }}
    >
      {COPY.addBot}
    </Button>
  );
}

interface DiscordQuestion {
  readonly title: string;
  readonly costs: string | null;
  readonly answer: string;
  readonly confirmed: () => Promise<void>;
  /** The "⋯" it was asked from. */
  readonly opener: HTMLElement;
}

function DiscordServerMenu(props: DiscordServerProps): ReactNode {
  const { server, discord, page } = props;
  const { account } = discord;
  const disconnect = useDisconnectLabel();
  const openLink = useOpenLink();
  const links = useUsageBotLinks();
  const joined =
    discord.joined?.serverId === server.serverId ? discord.joined : null;
  const open: ConnectorMenuItem[] = [];
  if (discordStandsConnected(server)) {
    if (joined !== null)
      open.push({
        label: `Open ${joined.bot.title}`,
        destructive: false,
        opensPanel: false,
        onSelect: (menu) => {
          if (joined.refused === null)
            links.openChat(joined.bot.taskId, joined.bot.botChatId);
          else links.edit(joined.bot, "channels", menu, null);
        },
      });
    open.push({
      label: "Open in Discord",
      external: true,
      destructive: false,
      opensPanel: false,
      onSelect: () => void openLink(server.openUrl, "service", null),
    });
  }
  /** Stays as it was asked while its dialog closes. */
  const [question, setQuestion] = useState<DiscordQuestion | null>(null);
  const [asking, setAsking] = useState(false);
  const ask = (asked: DiscordQuestion): void => {
    setQuestion(asked);
    setAsking(true);
  };
  return (
    <>
      <ConnectorMenu
        name={NAME}
        pending={discord.adding?.serverId === server.serverId}
        held={page.held || discord.busy}
        items={[
          ...open,
          ...(account === null
            ? []
            : [
                {
                  label: UNLINK_MY_ACCOUNT,
                  opensPanel: false,
                  destructive: false,
                  onSelect: (opener: HTMLElement) =>
                    ask({
                      title: `Unlink ${account} from Discord?`,
                      costs:
                        "You can’t allow or deny in Discord until you connect it again.",
                      answer: "Unlink",
                      confirmed: discord.unlink,
                      opener,
                    }),
                },
              ]),
          ...(page.canEdit
            ? [
                {
                  label: disconnect,
                  opensPanel: false,
                  destructive: true,
                  apart: true,
                  onSelect: (opener: HTMLElement) =>
                    ask({
                      title: "Disconnect Discord?",
                      costs: discordLeaving(server),
                      answer: COPY.disconnect,
                      confirmed: () => discord.disconnect(server),
                      opener,
                    }),
                },
              ]
            : []),
        ]}
      />
      {question === null ? null : (
        <ConfirmDestructiveDialog
          open={asking}
          onOpenChange={setAsking}
          returnFocusTo={question.opener}
          title={question.title}
          description={question.costs}
          cascadeSummary={null}
          blockedReason={page.held ? "" : null}
          actionLabel={question.answer}
          isPending={discord.busy}
          onConfirm={() =>
            void question.confirmed().then(() => setAsking(false))
          }
        />
      )}
    </>
  );
}

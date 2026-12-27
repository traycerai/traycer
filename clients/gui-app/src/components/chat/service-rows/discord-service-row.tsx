import type { ReactNode } from "react";
import type { DiscordServer } from "@traycer/protocol/environment/connector-discord-bots";
import {
  AttemptWaysOn,
  ReturnCodeEntry,
} from "@/components/settings/environment/connector-attempt";
import type { DiscordRow } from "@/components/task-bots/bot-channels/discord/discord-row";
import { useDiscordRows } from "@/components/task-bots/bot-channels/discord/use-discord-rows";
import {
  ServiceRowButton,
  ServiceStatusLine,
  type ServiceRowStatus,
} from "@/components/task-bots/bot-channels/service-row";
import { useCodeEntry } from "@/components/task-bots/bot-channels/use-slack-row";
import { openBotTab } from "@/components/task-bots/bot-settings-dialog-store";
import { useBotDiscordQuery } from "@/hooks/bot-connectors/use-bot-discord";
import { cn } from "@/lib/utils";
import type {
  ServiceRowProps,
  ServiceRowServer,
  ServiceRowView,
} from "./service-row-view";

/** The tones of a row that somebody has to do something about. */
const NEEDS_A_LOOK: ReadonlySet<ServiceRowStatus["tone"]> = new Set([
  "blocked",
  "failed",
]);

/** One of a bot's Discord rows, those of its Channels, in the bot's chat. */
export function DiscordRowInChat({
  bot,
  canEdit,
  locked,
  look,
  server,
  children,
}: ServiceRowProps): ReactNode {
  const { key, name } = bot;
  const servers = useBotDiscordQuery(key).data?.servers ?? [];
  const discord = useDiscordRows({ bot: key, botName: name, canEdit });
  const openChannels = (): void =>
    openBotTab(key.taskId, key.botChatId, "channels");
  const added = addedIn(servers, server);
  if (discord.read.kind === "loading")
    return children({ added, standing: null, add: null, leave: null });
  const row =
    look === "line"
      ? lineOf(discord.rows)
      : discord.rows.find(
          (shown) => shown.hears === null && isFor(shown, server),
        );
  if (row === undefined) {
    // The card's server goes along, listed or not. Without one, the person
    // picks it on Discord's page.
    const target =
      server === null ? null : { serverId: server.id, name: server.name };
    const add =
      discord.read.kind === "answered"
        ? () => discord.picker.onPick(target)
        : openChannels;
    return children({
      added,
      standing: null,
      add: locked || discord.tile.busy ? null : add,
      leave: null,
    });
  }
  return children({
    added,
    standing: (
      <DiscordStanding
        row={row}
        locked={locked}
        look={look}
        onName={openChannels}
      />
    ),
    add: null,
    leave: row.state.leaves
      ? {
          label: "Cancel",
          disabled: row.busy,
          run: row.leave,
        }
      : null,
  });
}

/**
 * The row under the bot's messages: one with something to do, or one on its way
 * back. An admin who is still to approve has nothing to do with either.
 */
function lineOf(rows: readonly DiscordRow[]): DiscordRow | undefined {
  return (
    // One that kept its old name answers; its channels say the rest.
    rows.find(
      ({ state }) => !state.renames && NEEDS_A_LOOK.has(state.status.tone),
    ) ??
    rows.find(({ hears, state }) => hears === null && !state.asksAdmin)
  );
}

/** A row without a server is one whose server is picked on Discord's page. */
function isFor(row: DiscordRow, asked: ServiceRowServer | null): boolean {
  return asked === null || row.serverId === null || row.serverId === asked.id;
}

/** Where the bot answers: in the server asked about, or in any without one. */
function addedIn(
  servers: readonly DiscordServer[],
  asked: ServiceRowServer | null,
): ServiceRowView["added"] {
  for (const { bots, openUrl, serverId } of servers) {
    if (asked !== null && asked.id !== serverId) continue;
    const live = bots.find(({ state }) => state === "live");
    if (live !== undefined) return { name: live.name, url: openUrl };
  }
  return null;
}

function DiscordStanding(props: {
  readonly row: DiscordRow;
  readonly locked: boolean;
  readonly look: ServiceRowProps["look"];
  /** Where a bot gets another name for a server. */
  readonly onName: () => void;
}): ReactNode {
  const { row, locked, onName } = props;
  const { attempt, button, status, suggestedName } = row.state;
  const line = props.look === "line";
  // A line has its own warning sign in front.
  const shown: ServiceRowStatus =
    line && status.tone === "blocked" ? { ...status, tone: "plain" } : status;
  const code = useCodeEntry(attempt);
  if (code.view !== null)
    return (
      <div className="min-w-0 flex-1">
        <ReturnCodeEntry
          look="row"
          view={code.view}
          name="Discord"
          onBack={code.close}
          locked={locked}
        />
      </div>
    );
  return (
    <>
      <ServiceStatusLine
        id={undefined}
        status={shown}
        className={cn("flex-auto", line && "text-ui-sm text-foreground")}
      />
      {attempt === null ? null : (
        <AttemptWaysOn
          look="row"
          view={attempt}
          onEnterCode={code.open}
          onCopyRequest={null}
          onCancel={() => void row.leave()}
          locked={locked}
          cancelLocked={locked}
        />
      )}
      {suggestedName === null ? null : (
        <ServiceRowButton
          quiet={false}
          disabled={locked || row.busy}
          onClick={onName}
        >
          Name in Discord
        </ServiceRowButton>
      )}
      {button === null ? null : (
        <ServiceRowButton
          quiet={!line && !button.next}
          disabled={locked || row.busy}
          onClick={() => row.press(button.press)}
        >
          {button.label}
        </ServiceRowButton>
      )}
    </>
  );
}

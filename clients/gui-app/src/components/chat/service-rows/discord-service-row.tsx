import type { ReactNode } from "react";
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
import {
  discordMemberships,
  useBotDiscordQuery,
} from "@/hooks/bot-connectors/use-bot-discord";
import { cn } from "@/lib/utils";
import {
  serviceStanding,
  type ServiceRowProps,
  type ServiceRowServer,
} from "./service-row-view";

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
  const read = useBotDiscordQuery(key);
  const discord = useDiscordRows({ bot: key, botName: name, canEdit });
  const openChannels = (): void =>
    openBotTab(key.taskId, key.botChatId, "channels");
  const added =
    discordMemberships(read.data).find(
      ({ serverId }) => server === null || serverId === server.id,
    ) ?? null;
  const row =
    look === "line"
      ? lineOf(discord.rows)
      : discord.rows.find(
          (shown) => shown.hears === null && isFor(shown, server),
        );
  const code = useCodeEntry(row === undefined ? null : row.state.attempt);
  if (discord.read.kind === "loading")
    return children({ added, standing: null, add: null, leave: null });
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
  const entry =
    code.view === null ? null : (
      <ReturnCodeEntry
        look="row"
        view={code.view}
        name="Discord"
        onBack={code.close}
        locked={locked}
      />
    );
  return children({
    added,
    ...serviceStanding(
      code,
      <DiscordStanding
        row={row}
        locked={locked}
        look={look}
        onEnterCode={code.open}
        onName={openChannels}
      />,
      entry,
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
  let pending: DiscordRow | undefined;
  for (const row of rows) {
    if (row.skipChatLine) continue;
    const { state, hears } = row;
    const { tone } = state.status;
    if (!state.renames && (tone === "blocked" || tone === "failed")) return row;
    if (hears === null && !state.asksAdmin) pending ??= row;
  }
  return pending;
}

/** A row without a server is one whose server is picked on Discord's page. */
function isFor(row: DiscordRow, asked: ServiceRowServer | null): boolean {
  return asked === null || row.serverId === null || row.serverId === asked.id;
}

function DiscordStanding(props: {
  readonly onEnterCode: (() => void) | null;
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
          onEnterCode={props.onEnterCode}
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

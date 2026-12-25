import type { ReactNode } from "react";
import type { ConnectorUnnamedBotResponse } from "@traycer/protocol/environment/connector-bot-settings";
import { CONNECTOR_LIST_COPY as COPY } from "@traycer/protocol/environment/connector-list";
import {
  connectorUsageBots,
  usageBotKey,
  type ConnectorUsageBot,
} from "@traycer/protocol/environment/connector-usage";
import { useLinearUnnamedBotQuery } from "@/hooks/bot-connectors/use-linear-unnamed-bot-query";
import {
  UNNAMED_BOT_FAILED,
  useLinearUnnamedBotSave,
} from "@/hooks/environment/use-linear-connector-writes";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { useCanEditConfigurationNow } from "./configuration-source";
import { UsageBotMascot } from "./connector-bots";
import type { ConnectorListing } from "./connector-list-model";
import {
  ConnectorMenu,
  type ConnectorMenuItem,
  type ConnectorMenuSetting,
} from "./connector-list-row";
import type { ConnectorListPage } from "./connector-settled-row";

/** The setting ahead of what ends the connection. */
function withSetting(
  items: readonly ConnectorMenuItem[],
  setting: ConnectorMenuSetting | null,
): readonly (ConnectorMenuItem | ConnectorMenuSetting)[] {
  if (setting === null) return items;
  return [
    ...items.filter(({ destructive }) => !destructive),
    setting,
    ...items.filter(({ destructive }) => destructive),
  ];
}

function unnamedBotSetting(input: {
  readonly read: ConnectorUnnamedBotResponse | undefined;
  readonly bots: readonly ConnectorUsageBot[] | null;
  readonly mayChange: boolean;
  readonly saving: boolean;
  readonly onChoose: (bot: ConnectorUsageBot) => void;
}): ConnectorMenuSetting | null {
  const { read, bots, saving } = input;
  if (read === undefined || read.kind === "none") return null;
  const setting = { label: COPY.unnamedBot, saving };
  if (read.kind === "nobody")
    return { ...setting, value: COPY.nobody, choices: null };
  return {
    ...setting,
    value: read.name,
    choices:
      input.mayChange && read.canChange && bots !== null
        ? {
            chosen: usageBotKey(read.bot),
            options: bots.map((bot) => ({
              id: usageBotKey(bot),
              name: bot.title,
              mark: <UsageBotMascot bot={bot} />,
            })),
            onChoose: (id) => {
              const bot = bots.find((item) => usageBotKey(item) === id);
              if (bot !== undefined) input.onChoose(bot);
            },
          }
        : null,
  };
}

/** Linear's "⋯", with the bot that gets a message naming none. */
export function LinearMenu(props: {
  readonly listing: ConnectorListing;
  readonly page: ConnectorListPage;
  readonly items: readonly ConnectorMenuItem[];
  readonly pending: boolean;
  readonly held: boolean;
}): ReactNode {
  const { listing, page } = props;
  const { service } = listing;
  const { environmentId, usage } = page;
  const connected = listing.standing === "connected";
  const read = useLinearUnnamedBotQuery(connected ? environmentId : null);
  const save = useLinearUnnamedBotSave();
  const slot = useWriteSlot<"save">();
  const mayEdit = useCanEditConfigurationNow();
  const setting =
    connected && service !== undefined && environmentId !== null
      ? unnamedBotSetting({
          read: read.data,
          bots: usage === "loading" ? null : connectorUsageBots(service, usage),
          mayChange: page.canEdit && !page.held,
          saving: slot.holder !== null,
          onChoose: (bot) => {
            const release = slot.take("save");
            if (release === null) return;
            page.onIssue(null);
            void save
              .mutateAsync({
                environmentId,
                actionSnapshot: service.actionSnapshot,
                read: page.rows.read,
                viewCurrent: mayEdit,
                bot,
              })
              .catch(() =>
                page.onIssue({ kind: "refused", line: UNNAMED_BOT_FAILED }),
              )
              .finally(release);
          },
        })
      : null;
  return (
    <ConnectorMenu
      name={listing.name}
      items={withSetting(props.items, setting)}
      pending={props.pending}
      held={props.held}
    />
  );
}

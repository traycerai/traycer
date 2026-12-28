import type { ReactNode } from "react";
import type { ConnectorUnnamedBot } from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import { CONNECTOR_LIST_COPY as COPY } from "@traycer/protocol/environment/connector-list";
import { usageBotKey } from "@traycer/protocol/environment/connector-usage";
import { useLinearUnnamedBotQuery } from "@/hooks/bot-connectors/use-linear-unnamed-bot-query";
import {
  UNNAMED_BOT_FAILED,
  useLinearUnnamedBotSave,
} from "@/hooks/environment/use-linear-connector-writes";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { useCanEditConfigurationNow } from "./configuration-source";
import type { ConnectorListing } from "./connector-list-model";
import {
  ConnectorMenu,
  type ConnectorMenuEntry,
  type ConnectorMenuSetting,
} from "./connector-list-row";
import type { ConnectorListPage } from "./connector-settled-row";
import { connectorShownAccount } from "./connector-selection";
import { useNewBotItem } from "./connector-row-actions";
import { UsageBotMascot } from "./usage-bot-mascot";

/** The setting ahead of what ends the connection. */
function withSetting(
  items: readonly ConnectorMenuEntry[],
  setting: ConnectorMenuSetting | null,
): readonly ConnectorMenuEntry[] {
  if (setting === null) return items;
  const ends = (item: ConnectorMenuEntry): boolean =>
    "destructive" in item && item.destructive;
  return [
    ...items.filter((item) => !ends(item)),
    setting,
    ...items.filter(ends),
  ];
}

function unnamedBotSetting(input: {
  readonly read: ConnectorUnnamedBot | undefined;
  readonly mayChange: boolean;
  readonly saving: boolean;
  readonly onChoose: (bot: ConnectorBotKey) => void;
}): ConnectorMenuSetting | null {
  const { read, saving } = input;
  if (read === undefined || read.kind === "none") return null;
  const setting = { label: COPY.unnamedBot, saving };
  if (read.kind === "nobody")
    return { ...setting, value: COPY.nobody, choices: null };
  const { choices } = read;
  return {
    ...setting,
    value: read.name,
    choices:
      input.mayChange && read.canChange
        ? {
            chosen: usageBotKey(read.bot),
            options: choices.map(({ bot, name, appearance }) => ({
              id: usageBotKey(bot),
              name,
              mark: <UsageBotMascot bot={{ ...bot, appearance }} />,
            })),
            onChoose: (id) => {
              const choice = choices.find(({ bot }) => usageBotKey(bot) === id);
              if (choice !== undefined) input.onChoose(choice.bot);
            },
          }
        : null,
  };
}

/** Linear's "⋯", with the bot that gets a message naming none. */
export function LinearMenu(props: {
  readonly listing: ConnectorListing;
  readonly page: ConnectorListPage;
  readonly items: readonly ConnectorMenuEntry[];
  readonly pending: boolean;
  readonly held: boolean;
}): ReactNode {
  const { listing, page } = props;
  const { service } = listing;
  const { environmentId } = page;
  const connected = listing.standing === "connected";
  const newBot = useNewBotItem(
    "linear",
    service === undefined ? null : connectorShownAccount(service),
  );
  const read = useLinearUnnamedBotQuery(connected ? environmentId : null);
  const save = useLinearUnnamedBotSave();
  const slot = useWriteSlot<"save">();
  const mayEdit = useCanEditConfigurationNow();
  const setting =
    connected && service !== undefined && environmentId !== null
      ? unnamedBotSetting({
          read: read.data,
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
      items={withSetting(
        connected && page.canEdit && listing.need === null
          ? [newBot, ...props.items]
          : props.items,
        setting,
      )}
      pending={props.pending}
      held={props.held}
    />
  );
}

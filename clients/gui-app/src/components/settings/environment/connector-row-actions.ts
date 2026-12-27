import { useNavigate } from "@tanstack/react-router";
import { CONNECTOR_LIST_COPY as COPY } from "@traycer/protocol/environment/connector-list";
import { openNewBot } from "@/lib/open-new-bot";
import { useConfigurationIsPersonal } from "./configuration-source";
import type { ConnectorMenuItem } from "./connector-list-row";
import { useConfigurationName } from "./mcp-servers-model";

export const UNLINK_MY_ACCOUNT = "Unlink my account";

export function useDisconnectLabel(): string {
  const personal = useConfigurationIsPersonal();
  const team = useConfigurationName();
  return personal ? COPY.disconnect : COPY.disconnectFor(team);
}

/** GitHub and Linear already answer to a bot's name. */
export function useNewBotItem(): ConnectorMenuItem {
  const navigate = useNavigate();
  return {
    label: COPY.newBot,
    opensPanel: false,
    destructive: false,
    onSelect: () => openNewBot(navigate),
  };
}

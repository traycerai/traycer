import type { ComponentType, ReactElement } from "react";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";

/** What a connector's row gives the picker of an environment's bots. */
export interface AddToBotProps {
  readonly environmentId: string;
  /** The service the bot is picked for. */
  readonly catalogueId: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onPick: (bot: ConnectorUsageBot, opener: HTMLElement) => void;
  /** What it opens from. */
  readonly trigger: ReactElement;
}

/** Null while this app has no picker: a row then offers no bot to add. */
export const AddToBot: ComponentType<AddToBotProps> | null = null;

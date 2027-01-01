import type { ReactNode } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { SavedBotLook } from "@/hooks/bot-connectors/bot-picture-upload";
import type { CodeEntry } from "@/components/task-bots/bot-channels/use-slack-row";

/** A bot as its row in a chat service takes it. */
export interface ServiceRowBot {
  readonly key: ConnectorBotKey;
  readonly name: string;
  /** The bot's own computer, whose environment the service is connected in. */
  readonly hostId: string;
  readonly saved: SavedBotLook;
}

/** The server a bot asks to join, in a service where it can be in several. */
export interface ServiceRowServer {
  readonly id: string;
  readonly name: string;
}

/** How a bot stands with a chat service, for a card or a line in its chat. */
export interface ServiceRowView {
  /** The person has already answered. Show progress without asking again. */
  readonly readOnly?: boolean;
  /**
   * The bot is in the service: the name people see there, and its page, null
   * where the service gave none.
   */
  readonly added: { readonly name: string; readonly url: string | null } | null;
  /** The row's status line and its buttons. Null while nothing waits there. */
  readonly standing: ReactNode;
  /** A form that follows the row's actions, including Cancel. */
  readonly below?: ReactNode;
  /**
   * Adds the bot, or tells whom to ask for that. Null while something stands,
   * while the service still loads, and where a press would lead nowhere.
   */
  readonly add: (() => void) | null;
  /** What ✕ ends or clears there. Null where there is nothing of the kind. */
  readonly leave: {
    readonly label: "Cancel" | "Dismiss";
    /** While the service can't take it. */
    readonly disabled: boolean;
    readonly run: () => Promise<boolean>;
  } | null;
}

export interface ServiceRequestReaderProps {
  readonly bot: ConnectorBotKey;
  /** Takes who can connect the service, with the request to send them. */
  readonly children: (standing: ReactNode) => ReactNode;
}

export interface ServiceRowProps {
  readonly bot: ServiceRowBot;
  /** False for somebody who only looks: the line, and nothing that writes. */
  readonly canEdit: boolean;
  /** Holds the row's actions, while a close runs or after the sandbox ended. */
  readonly locked: boolean;
  /**
   * What `standing` is for: the foot of a card, or one of the lines under the
   * bot's messages, which all have the same text and outlined buttons.
   */
  readonly look: "card" | "line";
  /** Null for a line, and for a card that names no server. */
  readonly server: ServiceRowServer | null;
  readonly children: (row: ServiceRowView) => ReactNode;
}

/** A requested field takes the controls' place. The website field follows Cancel. */
export function serviceStanding(
  code: CodeEntry,
  controls: ReactNode,
  below: ReactNode,
): Pick<ServiceRowView, "standing" | "below"> {
  if (code.asked)
    return { standing: <div className="min-w-0 flex-1">{below}</div> };
  // A notice belongs with the controls.
  if (code.view === null)
    return {
      standing: (
        <>
          {controls}
          {below}
        </>
      ),
    };
  return { standing: controls, below };
}

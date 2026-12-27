import {
  parseConnectorAppLink,
  type ConnectorAppLink,
} from "@traycer/protocol/environment/connector-app-links";
import { parseAddToBotLink, type AddToBotLink } from "./add-to-bot-link";
import { parseChatLink, type ChatLink } from "./chat-link";

/** A link that a window opens as it opens a pressed notification. */
export type WindowLink = ChatLink | AddToBotLink;

/** A place in this app that one of its own addresses names. */
export type AppLink = WindowLink | ConnectorAppLink;

/** `scheme` is the one this app registered; null while it has none. */
export function parseAppLink(
  url: string,
  scheme: string | null,
): AppLink | null {
  if (scheme === null) return null;
  return (
    parseChatLink(url, scheme) ??
    parseAddToBotLink(url, scheme) ??
    parseConnectorAppLink(url, scheme)
  );
}

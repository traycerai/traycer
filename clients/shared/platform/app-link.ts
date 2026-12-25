import {
  parseConnectorAppLink,
  type ConnectorAppLink,
} from "@traycer/protocol/environment/connector-app-links";
import { parseChatLink, type ChatLink } from "./chat-link";

/** A place in this app that one of its own addresses names. */
export type AppLink = ChatLink | ConnectorAppLink;

/** `scheme` is the one this app registered; null while it has none. */
export function parseAppLink(
  url: string,
  scheme: string | null,
): AppLink | null {
  if (scheme === null) return null;
  return parseChatLink(url, scheme) ?? parseConnectorAppLink(url, scheme);
}

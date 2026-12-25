import { telegramTicketSchema } from "./connector-telegram";

/** A place in the app that the website can open. */
export type ConnectorAppLink =
  | { readonly kind: "telegram-ticket"; readonly ticket: string }
  | { readonly kind: "telegram-settings" };

const TELEGRAM_TICKET_PATH = "connect/telegram/";
const TELEGRAM_SETTINGS_PATH = "settings/connectors/telegram";

/** The same path follows the website's origin and the app's own scheme. */
export function connectorAppLinkPath(link: ConnectorAppLink): string {
  switch (link.kind) {
    case "telegram-ticket":
      return `${TELEGRAM_TICKET_PATH}${link.ticket}`;
    case "telegram-settings":
      return TELEGRAM_SETTINGS_PATH;
  }
}

/** `scheme` is the one this app registered; null while it has none. */
export function parseConnectorAppLink(
  url: string,
  scheme: string | null,
): ConnectorAppLink | null {
  if (scheme === null || !url.startsWith(`${scheme}://`)) return null;
  const path = url.slice(scheme.length + "://".length);
  if (path === TELEGRAM_SETTINGS_PATH) return { kind: "telegram-settings" };
  if (!path.startsWith(TELEGRAM_TICKET_PATH)) return null;
  const ticket = telegramTicketSchema.safeParse(
    path.slice(TELEGRAM_TICKET_PATH.length),
  );
  return ticket.success
    ? { kind: "telegram-ticket", ticket: ticket.data }
    : null;
}

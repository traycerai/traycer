import { telegramTicketSchema } from "./connector-telegram";

/** A place in the app that the website can open. */
export type ConnectorAppLink =
  | { readonly kind: "discord-new-bot"; readonly server: string | null }
  | { readonly kind: "telegram-ticket"; readonly ticket: string }
  | { readonly kind: "telegram-settings" };

// Earlier desktops already bring the app forward for this address.
const DISCORD_BOT_PATH = "auth/callback?newBot=discord";
const TELEGRAM_TICKET_PATH = "connect/telegram/";
const TELEGRAM_SETTINGS_PATH = "settings/connectors/telegram";

/** The same path follows the website's origin and the app's own scheme. */
export function connectorAppLinkPath(link: ConnectorAppLink): string {
  switch (link.kind) {
    case "discord-new-bot":
      return link.server === null
        ? DISCORD_BOT_PATH
        : `${DISCORD_BOT_PATH}&${new URLSearchParams({ server: link.server }).toString()}`;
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
  if (path === DISCORD_BOT_PATH)
    return { kind: "discord-new-bot", server: null };
  if (path.startsWith(`${DISCORD_BOT_PATH}&server=`) && !path.includes("#")) {
    const params = new URLSearchParams(path.slice(DISCORD_BOT_PATH.length + 1));
    const server = params.get("server");
    if (
      params.size !== 1 ||
      server === null ||
      server.trim() === "" ||
      server.length > 200
    )
      return null;
    return { kind: "discord-new-bot", server };
  }
  if (path === TELEGRAM_SETTINGS_PATH) return { kind: "telegram-settings" };
  if (!path.startsWith(TELEGRAM_TICKET_PATH)) return null;
  const ticket = telegramTicketSchema.safeParse(
    path.slice(TELEGRAM_TICKET_PATH.length),
  );
  return ticket.success
    ? { kind: "telegram-ticket", ticket: ticket.data }
    : null;
}

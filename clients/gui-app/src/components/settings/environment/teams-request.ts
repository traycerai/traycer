import type { TeamsRequest } from "@traycer/protocol/environment/connector-teams-app";

/** What a copied request is about, beyond the link the server made for it. */
export interface TeamsRequestSubject {
  /** The bot whose row it is copied from. Null in Settings. */
  readonly bot: {
    readonly name: string;
    readonly description: string | null;
  } | null;
  /** The person's approval is in, and only the sign-in after it is missing. */
  readonly approved: boolean;
  /** Whose account can't add apps to Teams, where that is why somebody is asked. */
  readonly cannotAdd: string | null;
}

/** Whom to ask in Traycer itself, for someone who can't change connectors. */
export function teamsConnectRequestText(
  environment: string,
  bot: string,
  /** The person who asks may add the bot once Teams is connected. */
  mayAdd: boolean,
): string {
  const then = mayAdd ? `I can add ${bot}` : `${bot} can be added`;
  return `Please connect Teams to ${environment} in Traycer, so that ${then}: Settings, Connectors, Teams.`;
}

/** The message a person sends to whoever has to act in Microsoft's pages. */
export function teamsRequestText(
  request: TeamsRequest,
  { bot, approved, cannotAdd }: TeamsRequestSubject,
): string {
  const { ask, link } = request;
  const name = bot?.name ?? "our bot";
  const does = bot === null ? null : shortDescription(bot.description);
  const whatItIs = does === null ? "It's our bot." : `It's our bot: ${does}.`;
  switch (ask) {
    case "full":
      if (cannotAdd !== null)
        return `Can a Global administrator approve Traycer for Teams? ${firstName(cannotAdd)}'s account can't add apps: ${link}`;
      return `Can you approve Traycer for Microsoft Teams? Our bots can then join the teams we pick${bot === null ? "" : `, starting with ${bot.name}`}${does === null ? "" : ` (${does})`}. It needs a Global administrator: ${link}`;
    case "submit":
      return `Can you let me send our bots to you for approval in Teams? Traycer can then submit bots, nothing else: ${link}`;
    case "publish":
      return `Can you approve ${name} in Teams? ${whatItIs} It can read every message in the teams it is added to, except private and shared channels. Open it here and press Publish: ${link}`;
    case "sign_in":
      return approved
        ? `Can you sign in to Traycer for Teams? You approved it, but it still needs your sign-in to add bots: ${link}`
        : `Can you sign in to Traycer for Teams again? Your sign-in ended, so new bots can't be added: ${link}`;
    case "custom_apps":
      return `Can you turn on custom apps in the Teams admin center? ${bot === null ? "Our bots need it." : `Our bot ${bot.name} needs it.`}`;
    case "add":
      return `Can you add ${name} to your team in Teams? ${whatItIs} It can read every message there: ${link}`;
  }
}

/**
 * A one-line description, to stand inside a sentence. A longer one was written
 * for the bot to read and stays out of a message to somebody else.
 */
function shortDescription(description: string | null): string | null {
  const line = description?.trim().replace(/\.$/, "") ?? "";
  if (line.length === 0 || line.length > 100 || /[\n.]/.test(line)) return null;
  return /^[A-Z][a-z]/.test(line)
    ? line.charAt(0).toLowerCase() + line.slice(1)
    : line;
}

function firstName(name: string): string {
  return name.split(" ")[0];
}

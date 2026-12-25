import type {
  DiscordPage,
  DiscordPageStart,
} from "@/hooks/bot-connectors/use-discord-page";
import type { ReturnView } from "@/components/settings/environment/connector-return-broker";

/**
 * Discord's own page, held open: the test reads how a row opened it and
 * ends them. A test file puts it in place with
 * `vi.mock("@/hooks/bot-connectors/use-discord-page", ...)`.
 */
export const discordPage: {
  readonly starts: DiscordPageStart[];
  attempt: ReturnView | null;
} = { starts: [], attempt: null };

export function resetDiscordPage(): void {
  discordPage.starts.length = 0;
  discordPage.attempt = null;
}

export function useDiscordPage(): DiscordPage {
  return {
    attempt: discordPage.attempt,
    open: (start) => {
      discordPage.starts.push(start);
      return Promise.resolve();
    },
  };
}

import type {
  DiscordPage,
  DiscordPageTrip,
} from "@/hooks/bot-connectors/use-discord-page";
import type { ReturnView } from "@/components/settings/environment/connector-return-broker";

/**
 * Discord's own page, held open: the test reads the trips a row asked for and
 * ends them. A test file puts it in place with
 * `vi.mock("@/hooks/bot-connectors/use-discord-page", ...)`.
 */
export const discordPage: {
  readonly trips: DiscordPageTrip[];
  attempt: ReturnView | null;
} = { trips: [], attempt: null };

export function resetDiscordPage(): void {
  discordPage.trips.length = 0;
  discordPage.attempt = null;
}

export function useDiscordPage(): DiscordPage {
  return {
    attempt: discordPage.attempt,
    open: (trip) => {
      discordPage.trips.push(trip);
      return Promise.resolve();
    },
  };
}

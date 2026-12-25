import type { SlackPage } from "@/hooks/bot-connectors/use-slack-page";
import type { ReturnView } from "@/components/settings/environment/connector-return-broker";

type Trip = Parameters<SlackPage["open"]>[0];

/**
 * Slack's own page, held open: the test reads the trips a row asked for and
 * ends them. A test file puts it in place with
 * `vi.mock("@/hooks/bot-connectors/use-slack-page", ...)`.
 */
export const slackPage: {
  readonly trips: Trip[];
  attempt: ReturnView | null;
} = { trips: [], attempt: null };

export function resetSlackPage(): void {
  slackPage.trips.length = 0;
  slackPage.attempt = null;
}

export function useSlackPage(): SlackPage {
  return {
    attempt: slackPage.attempt,
    open: (trip) => {
      slackPage.trips.push(trip);
    },
  };
}

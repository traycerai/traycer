import type {
  SlackPage,
  SlackPageTrip,
} from "@/hooks/bot-connectors/use-slack-page";
import type { ReturnView } from "@/components/settings/environment/connector-return-broker";

/**
 * Slack's own page, held open: the test reads the trips a row asked for and
 * ends them. A test file puts it in place with
 * `vi.mock("@/hooks/bot-connectors/use-slack-page", ...)`.
 */
export const slackPage: {
  readonly trips: SlackPageTrip[];
  attempt: ReturnView | null;
  onCancel: (() => boolean | Promise<boolean>) | null;
} = { trips: [], attempt: null, onCancel: null };

export function resetSlackPage(): void {
  slackPage.trips.length = 0;
  slackPage.attempt = null;
  slackPage.onCancel = null;
}

export function useSlackPage(): SlackPage {
  return {
    attempt: slackPage.attempt,
    open: (trip) => {
      slackPage.trips.push(trip);
    },
    cancel: async () => {
      if (slackPage.onCancel !== null) return slackPage.onCancel();
      slackPage.attempt = null;
      return true;
    },
  };
}

import type {
  EnvironmentCloud,
  EnvironmentCloudSource,
  EnvironmentTransportAnswer,
  EnvironmentTransportRequest,
} from "@traycer-clients/shared/environment/environment-cloud";

import { TEAMS_PAGE_CONNECTION } from "@/__tests__/browser/bot-teams-app-states";

export const PERSON_LINK = "https://t.me/triage_bot?start=me";

/**
 * The cloud that makes a person's own link into the bot's Telegram chat. A
 * test file puts it in place with
 * `vi.mock("@/hooks/environment/use-environment-cloud", ...)`.
 */
export const personLinkCloud: {
  readonly requests: EnvironmentTransportRequest[];
  answer: EnvironmentTransportAnswer;
  /** Holds each answer until it settles. */
  gate: Promise<void> | null;
} = { requests: [], answer: personLinkAnswer(), gate: null };

function personLinkAnswer(): EnvironmentTransportAnswer {
  return { status: 200, text: JSON.stringify({ url: PERSON_LINK }) };
}

export function resetPersonLinkCloud(): void {
  personLinkCloud.requests.length = 0;
  personLinkCloud.answer = personLinkAnswer();
  personLinkCloud.gate = null;
}

function source(): EnvironmentCloud {
  return {
    authnBaseUrl: "https://authn.example.test",
    bearer: { kind: "cloud", getBearerToken: () => "token" },
    transport: async (request) => {
      if (request.method === "GET" && request.url.endsWith("/teams/connection"))
        return {
          status: 200,
          text: JSON.stringify({ teams: TEAMS_PAGE_CONNECTION }),
        };
      personLinkCloud.requests.push(request);
      if (personLinkCloud.gate !== null) await personLinkCloud.gate;
      return personLinkCloud.answer;
    },
    onOriginSignIn: () => true,
  };
}

export function useEnvironmentCloud(): EnvironmentCloudSource {
  return source;
}

import { act, render, waitFor } from "@testing-library/react";
import { expect, vi } from "vitest";
import { EnvironmentProviderSource } from "@/components/settings/environment/environment-provider-source";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  admitCurrentUserToTeamWindow,
  mountTeamPageThroughBoundary,
  teamAwaitLoginSignInRequestAnswer,
  teamLoginStartedAnswer,
  teamProfileRecordHttpBoundary,
  teamProfileRecordsBody,
  type TeamAwaitLoginWireAnswer,
  type TeamStartLoginWireAnswer,
  type TeamBoundaryPageHarness,
  type TeamProfileRecordWireRow,
} from "./team-configuration-test-support";
import { negotiateMethods, reachableHost } from "./mcp-skills-test-support";
import {
  claudeLoginProviderRow,
  handlers,
} from "./team-providers-test-support";

export const POLL_MS = 5_000;
export const REASK_MS = 2_000;

export function colourWrites() {
  return teamProfileRecordHttpBoundary.calls.filter(
    (call) =>
      call.url.endsWith("/api/v3/environments/env-a/items/managed_profile") &&
      call.method === "PUT",
  );
}

/** The team Providers page, with the sign-in's second answer chosen by the test. */
export async function mountTeamProviders(options: {
  readonly records: readonly TeamProfileRecordWireRow[];
  readonly revision: () => string;
  readonly answerAfterRequest: () => TeamAwaitLoginWireAnswer;
  readonly startAnswer?: TeamStartLoginWireAnswer;
  readonly startAnswerAt?: (startIndex: number) => TeamStartLoginWireAnswer;
  readonly answerAfterStart?: (
    startIndex: number,
  ) => TeamAwaitLoginWireAnswer | Promise<TeamAwaitLoginWireAnswer>;
}): Promise<TeamBoundaryPageHarness> {
  teamProfileRecordHttpBoundary.list = {
    status: 200,
    body: teamProfileRecordsBody([...options.records]),
  };
  let awaits = 0;
  let starts = 0;
  const harness = mountTeamPageThroughBoundary(
    "admin",
    {
      ...handlers(() => []),
      "environment.host.list": () => ({ hosts: [reachableHost] }),
      "environment.configuration.revision": () => ({
        revision: options.revision(),
      }),
      "providers.list": () => ({
        providers: [claudeLoginProviderRow()],
        native: null,
        offersSignIns: true,
      }),
      "providers.startLogin": () => {
        starts += 1;
        awaits = 0;
        return (
          options.startAnswerAt?.(starts) ??
          options.startAnswer ??
          teamLoginStartedAnswer()
        );
      },
      "providers.awaitLogin": () => {
        awaits += 1;
        return awaits === 1
          ? ((starts > 1 ? options.answerAfterStart?.(starts) : undefined) ??
              teamAwaitLoginSignInRequestAnswer())
          : options.answerAfterRequest();
      },
    },
    "providers",
  );
  negotiateMethods({
    "providers.startLogin": { major: 1, minor: 8 },
    "providers.awaitLogin": { major: 2, minor: 7 },
  });
  await waitFor(() => {
    expect(useAuthStore.getState().contextMetadata?.userId).toBe(
      "team-test-user",
    );
  });
  admitCurrentUserToTeamWindow();
  render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
  return harness;
}

export async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

// First: its module mocks must be registered before the hook is imported.
import {
  authnAnswer,
  mountTeamPage,
  personalPoolSource,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import "@/components/settings/secrets/__tests__/secrets-page-environment-test-support";
import { renderHook, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { useEnvironmentSecretsReachComputers } from "@/hooks/environment/team/use-environment-secret-access";

const BASE = { environmentSecretsWrite: true, networkPolicy: null };
const KEY = "GET /api/v3/environments/env-named/secrets/capabilities";

it.each([
  {
    server: "gives computers the secrets",
    answer: authnAnswer(200, {
      ...BASE,
      environmentSecretsReachComputers: true,
    }),
    reach: true,
  },
  {
    server: "gives computers none",
    answer: authnAnswer(200, {
      ...BASE,
      environmentSecretsReachComputers: false,
    }),
    reach: false,
  },
  { server: "doesn't say", answer: authnAnswer(200, BASE), reach: false },
  {
    server: "has no such answer",
    answer: authnAnswer(404, { code: "not_found", error: "Not found" }),
    reach: false,
  },
  {
    server: "fails",
    answer: authnAnswer(500, { code: "unavailable", error: "Unavailable" }),
    reach: false,
  },
])(
  "asks the environment it is given, not the page's, when the server $server",
  async ({ answer, reach }) => {
    const harness = mountTeamPage(personalPoolSource(), {});
    harness.cloudResponses.set(KEY, () => answer);
    const { result } = renderHook(
      () => useEnvironmentSecretsReachComputers("env-named"),
      { wrapper: harness.Wrapper },
    );
    await waitFor(() => {
      expect(
        harness.queryClient.getQueryCache().getAll()[0]?.state.fetchStatus,
      ).toBe("idle");
    });
    expect(result.current).toBe(reach);
    const asked = harness.cloudRequests.map(
      ({ method, url }) => `${method} ${new URL(url).pathname}`,
    );
    expect(new Set(asked)).toEqual(new Set([KEY]));
  },
);

it("asks nothing and says no while there is no environment to ask about", async () => {
  const harness = mountTeamPage(personalPoolSource(), {});
  const { result } = renderHook(
    () => useEnvironmentSecretsReachComputers(null),
    { wrapper: harness.Wrapper },
  );
  await Promise.resolve();
  expect(result.current).toBe(false);
  expect(harness.queryClient.isFetching()).toBe(0);
  expect(harness.cloudRequests).toEqual([]);
});

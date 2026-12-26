// First: its module mocks must be registered before the hook is imported.
import {
  makeSecret,
  SECRET_1_ID,
  toListRow,
  TYPED_SECRET,
  VERSION_1_ID,
} from "@/components/settings/secrets/__tests__/secrets-page-environment-test-support";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import {
  authnAnswer,
  mountTeamPage,
  personalPoolSource,
  requireTeamHostClient,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { ConfigurationSourceContext } from "@/components/settings/environment/configuration-source";
import {
  useEnvironmentSecretsWriter,
  useEnvironmentSecretValueCreateMutation,
} from "@/hooks/environment/team/use-environment-secret-access";
import { useSecretHoldingsQuery } from "@/hooks/environment/team/use-secret-holdings-query";
import { useEnvironmentSecretsQuery } from "@/hooks/environment/team/use-secrets-query";

/** The Settings source around every hook names this one. */
const SETTINGS_ENV = personalPoolSource();
const SETTINGS_ENV_ID = "env-personal";
/** The environment the create hook is handed. */
const NAMED_ENV_ID = "env-named";

const secretsPath = (environmentId: string): string =>
  `/api/v3/environments/${environmentId}/secrets`;

const BODY = { name: "API_KEY", destinationPatterns: ["api.stripe.com"] };
const INPUT = { ...BODY, valueId: Symbol("draft") };

function mountBothEnvironments(): TeamPageHarness {
  const harness = mountTeamPage(SETTINGS_ENV, {});
  for (const environmentId of [SETTINGS_ENV_ID, NAMED_ENV_ID]) {
    harness.cloudResponses.set(
      `POST ${secretsPath(environmentId)}/values`,
      () =>
        authnAnswer(201, {
          secretId: SECRET_1_ID,
          delivery: { sandboxes: 0, failed: 0 },
        }),
    );
  }
  return harness;
}

function renderCreate(harness: TeamPageHarness) {
  return renderHook(
    () =>
      useEnvironmentSecretValueCreateMutation(NAMED_ENV_ID, () => TYPED_SECRET),
    { wrapper: harness.Wrapper },
  );
}

/** The Settings page's own capabilities read, as it stands for one environment. */
function renderWriter(harness: TeamPageHarness, environmentId: string) {
  if (SETTINGS_ENV.kind !== "pool") throw new Error("Expected a pool source");
  const source = { ...SETTINGS_ENV, environmentId };
  return renderHook(
    () => useEnvironmentSecretsWriter(requireTeamHostClient(), true),
    {
      wrapper: (props: { readonly children: ReactNode }) => (
        <harness.Wrapper>
          <ConfigurationSourceContext.Provider value={source}>
            {props.children}
          </ConfigurationSourceContext.Provider>
        </harness.Wrapper>
      ),
    },
  );
}

/** A Settings page's list read, as it stands for one environment. */
function renderList(harness: TeamPageHarness, environmentId: string) {
  if (SETTINGS_ENV.kind !== "pool") throw new Error("Expected a pool source");
  const source = { ...SETTINGS_ENV, environmentId };
  return renderHook(() => useEnvironmentSecretsQuery(requireTeamHostClient()), {
    wrapper: (props: { readonly children: ReactNode }) => (
      <harness.Wrapper>
        <ConfigurationSourceContext.Provider value={source}>
          {props.children}
        </ConfigurationSourceContext.Provider>
      </harness.Wrapper>
    ),
  });
}

/** What a chat's secret request card reads of the named environment. */
function renderHoldings(harness: TeamPageHarness) {
  return renderHook(() => useSecretHoldingsQuery(NAMED_ENV_ID, true), {
    wrapper: harness.Wrapper,
  });
}

/** The named environment, which has the key once `landed`; creates get no answer. */
function mountUnanswered(): { harness: TeamPageHarness; landed: boolean } {
  const cloud = { harness: mountBothEnvironments(), landed: false };
  cloud.harness.cloudResponses.set(
    `GET ${secretsPath(NAMED_ENV_ID)}`,
    ({ url }) =>
      authnAnswer(200, {
        secrets: cloud.landed
          ? [
              toListRow(
                makeSecret({ name: INPUT.name }),
                new URL(url).searchParams.has("include"),
              ),
            ]
          : [],
        removed: [],
      }),
  );
  cloud.harness.cloudResponses.set(
    `POST ${secretsPath(NAMED_ENV_ID)}/values`,
    () => {
      throw new Error("The transport did not answer.");
    },
  );
  return cloud;
}

/**
 * Both lists read and empty, and a create to the named environment that gets
 * no answer while the key appears in `landedIn`.
 */
async function loseTheAnswer(landedIn: string): Promise<TeamPageHarness> {
  const harness = mountBothEnvironments();
  let landed = false;
  for (const environmentId of [SETTINGS_ENV_ID, NAMED_ENV_ID]) {
    harness.cloudResponses.set(`GET ${secretsPath(environmentId)}`, () =>
      authnAnswer(200, {
        secrets:
          landed && environmentId === landedIn
            ? [toListRow(makeSecret({ name: INPUT.name }), false)]
            : [],
        removed: [],
      }),
    );
    const list = renderList(harness, environmentId);
    await waitFor(() => expect(list.result.current.data?.secrets).toEqual([]));
  }
  harness.cloudResponses.set(`POST ${secretsPath(NAMED_ENV_ID)}/values`, () => {
    landed = true;
    throw new Error("The transport did not answer.");
  });
  return harness;
}

function requestsOf(harness: TeamPageHarness, method: string): string[] {
  return harness.cloudRequests
    .filter((request) => request.method === method)
    .map((request) => new URL(request.url).pathname);
}

describe("useEnvironmentSecretValueCreateMutation", () => {
  it("sends the typed value to the environment it is given, not the Settings one", async () => {
    const harness = mountBothEnvironments();
    const { result } = renderCreate(harness);

    await act(() => result.current.mutateAsync(INPUT));

    expect(requestsOf(harness, "POST")).toEqual([
      `${secretsPath(NAMED_ENV_ID)}/values`,
    ]);
    expect(
      harness.cloudRequests.find((request) => request.method === "POST")?.body,
    ).toEqual({ ...BODY, value: TYPED_SECRET });
  });

  it("names the given environment's key when the name is already taken there", async () => {
    const harness = mountBothEnvironments();
    harness.cloudResponses.set(`POST ${secretsPath(NAMED_ENV_ID)}/values`, () =>
      authnAnswer(409, {
        code: "secret_name_taken",
        message: `${INPUT.name} is already in use.`,
        accessMode: "environment",
        secretId: SECRET_1_ID,
        versionId: VERSION_1_ID,
      }),
    );
    harness.cloudResponses.set(`GET ${secretsPath(NAMED_ENV_ID)}`, () =>
      authnAnswer(200, {
        secrets: [toListRow(makeSecret({ name: INPUT.name }), false)],
        removed: [],
      }),
    );
    const { result } = renderCreate(harness);

    const outcome = await act(() => result.current.mutateAsync(INPUT));

    expect(requestsOf(harness, "GET")).toEqual([secretsPath(NAMED_ENV_ID)]);
    expect(outcome).toEqual({
      kind: "taken",
      environmentKey: { secretId: SECRET_1_ID, versionId: VERSION_1_ID },
    });
  });

  it("sends nothing once the server has refused this person for the given environment", async () => {
    const harness = mountBothEnvironments();
    for (const [environmentId, mayWrite] of [
      [SETTINGS_ENV_ID, true],
      [NAMED_ENV_ID, false],
    ] as const) {
      harness.cloudResponses.set(
        `GET ${secretsPath(environmentId)}/capabilities`,
        () =>
          authnAnswer(200, {
            environmentSecretsWrite: mayWrite,
            environmentSecretsEnabled: true,
            networkPolicy: { mode: "enforce", allow: [] },
          }),
      );
    }
    const allowed = renderWriter(harness, SETTINGS_ENV_ID);
    const refused = renderWriter(harness, NAMED_ENV_ID);
    await waitFor(() => {
      expect(allowed.result.current.form).toBe("environment");
      expect(refused.result.current.enabled).toBe(false);
    });
    expect(allowed.result.current.enabled).toBe(true);
    const { result } = renderCreate(harness);

    await act(() =>
      expect(result.current.mutateAsync(INPUT)).rejects.toThrow(
        "Couldn't save this secret.",
      ),
    );

    expect(requestsOf(harness, "POST")).toEqual([]);
  });

  it("settles a lost answer from the given environment's list", async () => {
    const harness = await loseTheAnswer(NAMED_ENV_ID);
    const { result } = renderCreate(harness);

    const outcome = await act(() => result.current.mutateAsync(INPUT));

    expect(outcome).toEqual({
      kind: "created",
      secretId: SECRET_1_ID,
      delivery: null,
    });
  });

  it("does not settle a lost answer from the Settings environment's list", async () => {
    const harness = await loseTheAnswer(SETTINGS_ENV_ID);
    const { result } = renderCreate(harness);

    await act(() =>
      expect(result.current.mutateAsync(INPUT)).rejects.toThrow(
        "Couldn't confirm this change. Try again.",
      ),
    );
  });

  it.each([
    { first: "card", then: "page" },
    { first: "page", then: "card" },
  ])(
    "does not settle a lost answer by a key only the $then had read by the press",
    async ({ first }) => {
      const cloud = mountUnanswered();
      const readCard = async (keys: number): Promise<void> => {
        const { result } = renderHoldings(cloud.harness);
        await waitFor(() => expect(result.current.data).toHaveLength(keys));
      };
      const readPage = async (keys: number): Promise<void> => {
        const { result } = renderList(cloud.harness, NAMED_ENV_ID);
        await waitFor(() =>
          expect(result.current.data?.secrets).toHaveLength(keys),
        );
      };
      const reads =
        first === "card" ? [readCard, readPage] : [readPage, readCard];
      await reads[0](0);
      cloud.landed = true;
      await reads[1](1);
      const { result } = renderCreate(cloud.harness);

      await act(() =>
        expect(result.current.mutateAsync(INPUT)).rejects.toThrow(
          "Couldn't confirm this change. Try again.",
        ),
      );
    },
  );

  it("keeps a card's unanswered create in doubt once the Secrets page is open", async () => {
    const cloud = mountUnanswered();
    const holdings = renderHoldings(cloud.harness);
    await waitFor(() => expect(holdings.result.current.data).toEqual([]));
    const card = renderCreate(cloud.harness);
    await act(() =>
      expect(card.result.current.mutateAsync(INPUT)).rejects.toThrow(),
    );
    const list = renderList(cloud.harness, NAMED_ENV_ID);
    await waitFor(() => expect(list.result.current.data?.secrets).toEqual([]));
    const page = renderCreate(cloud.harness);
    cloud.landed = true;

    await act(() =>
      expect(
        page.result.current.mutateAsync({ ...INPUT, valueId: Symbol("other") }),
      ).rejects.toThrow("Couldn't confirm this change. Try again."),
    );
  });
});

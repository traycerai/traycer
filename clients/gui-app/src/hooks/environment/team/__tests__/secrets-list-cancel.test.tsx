// Which requests a refresh or a closed page stops: the list read it replaces,
// and never a secret write or the read that write makes afterwards.

// First: its module mocks must be registered before the hook is imported.
import {
  makeSecret,
  TYPED_SECRET,
  toListRow,
} from "@/components/settings/secrets/__tests__/secrets-page-environment-test-support";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import type {
  EnvironmentTransportAnswer,
  EnvironmentTransportRequest,
} from "@traycer-clients/shared/environment/environment-cloud";
import {
  authnAnswer,
  mountTeamPage,
  personalPoolSource,
  requireTeamHostClient,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { useEnvironmentSecretValueCreateMutation } from "@/hooks/environment/team/use-environment-secret-access";
import { useEnvironmentSecretsQuery } from "@/hooks/environment/team/use-secrets-query";

const SECRETS_PATH = "/api/v3/environments/env-personal/secrets";
const INPUT = {
  name: "API_KEY",
  destinationPatterns: ["api.stripe.com"],
  valueId: Symbol("draft"),
};

const listed = (): EnvironmentTransportAnswer =>
  authnAnswer(200, {
    secrets: [toListRow(makeSecret({ name: INPUT.name }), false)],
    removed: [],
  });

/** Requests authn holds until a case answers or fails them. */
function held(harness: TeamPageHarness, route: string) {
  const waiting: PromiseWithResolvers<EnvironmentTransportAnswer>[] = [];
  const requests: EnvironmentTransportRequest[] = [];
  harness.cloudResponses.set(route, (request) => {
    const pending = Promise.withResolvers<EnvironmentTransportAnswer>();
    waiting.push(pending);
    requests.push(request);
    return pending.promise;
  });
  return { requests, waiting };
}

function renderList(harness: TeamPageHarness) {
  return renderHook(() => useEnvironmentSecretsQuery(requireTeamHostClient()), {
    wrapper: (props: { readonly children: ReactNode }) => (
      <harness.Wrapper>{props.children}</harness.Wrapper>
    ),
  });
}

function refreshEverything(harness: TeamPageHarness): void {
  act(() => {
    void harness.queryClient.invalidateQueries();
  });
}

describe("a secrets list read", () => {
  it("is stopped by the refresh that replaces it, without a retry or an error", async () => {
    const harness = mountTeamPage(personalPoolSource(), {});
    harness.queryClient.setDefaultOptions({
      queries: {
        ...harness.queryClient.getDefaultOptions().queries,
        retry: 3,
        retryDelay: 0,
      },
    });
    harness.cloudResponses.set(`GET ${SECRETS_PATH}`, () =>
      authnAnswer(200, { secrets: [], removed: [] }),
    );
    const list = renderList(harness);
    await waitFor(() => expect(list.result.current.data?.secrets).toEqual([]));
    const reads = held(harness, `GET ${SECRETS_PATH}`);
    refreshEverything(harness);
    await waitFor(() => expect(reads.requests).toHaveLength(1));

    refreshEverything(harness);
    await waitFor(() => expect(reads.requests).toHaveLength(2));

    expect(reads.requests.map((request) => request.signal.aborted)).toEqual([
      true,
      false,
    ]);
    expect(list.result.current.isError).toBe(false);

    reads.waiting[1]?.resolve(listed());
    await waitFor(() =>
      expect(list.result.current.data?.secrets).toHaveLength(1),
    );
    expect(list.result.current.isError).toBe(false);
    expect(reads.requests).toHaveLength(2);
  });
});

describe("a secret write and the read after it", () => {
  it("are not stopped by a refresh or by leaving the page, and still finish", async () => {
    const harness = mountTeamPage(personalPoolSource(), {});
    harness.cloudResponses.set(`GET ${SECRETS_PATH}`, () =>
      authnAnswer(200, { secrets: [], removed: [] }),
    );
    const list = renderList(harness);
    await waitFor(() => expect(list.result.current.data?.secrets).toEqual([]));
    const writes = held(harness, `POST ${SECRETS_PATH}/values`);
    const create = renderHook(
      () =>
        useEnvironmentSecretValueCreateMutation(
          "env-personal",
          () => TYPED_SECRET,
        ),
      { wrapper: harness.Wrapper },
    );
    let finished = false;
    const saved = create.result.current.mutateAsync(INPUT).finally(() => {
      finished = true;
    });
    // The list read after the lost answer says the key was saved.
    const created = expect(saved).resolves.toMatchObject({ kind: "created" });
    await waitFor(() => expect(writes.requests).toHaveLength(1));

    refreshEverything(harness);
    expect(writes.requests[0]?.signal.aborted).toBe(false);

    // Its answer is lost, so it reads the list to say what landed.
    const reads = held(harness, `GET ${SECRETS_PATH}`);
    writes.waiting[0]?.reject(new Error("The transport did not answer."));
    await waitFor(() => expect(reads.requests).toHaveLength(1));
    refreshEverything(harness);
    list.unmount();
    create.unmount();

    expect(writes.requests[0]?.signal.aborted).toBe(false);
    expect(reads.requests[0]?.signal.aborted).toBe(false);
    expect(finished).toBe(false);
    for (const pending of reads.waiting) pending.resolve(listed());
    await act(() => created);
    expect(finished).toBe(true);
  });
});

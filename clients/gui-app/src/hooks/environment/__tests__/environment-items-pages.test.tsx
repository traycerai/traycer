import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { notifyManager, type UseQueryResult } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConfigurationItemRouteKind } from "@traycer-clients/shared/environment/configuration-settings";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  askedKinds,
  COMPUTER_PAGE_KINDS,
  itemReadsCloud,
  PROVIDERS_PAGE_KINDS,
  rowsOfEveryKind,
  type ItemReadsCloud,
} from "@/components/settings/environment/__tests__/every-kind-items-test-support";
import {
  createFakeEnvironmentAuthn,
  type FakeEnvironmentAuthn,
} from "@/components/settings/environment/__tests__/environment-authn-test-support";
import {
  mountTeamPage,
  personalPoolSource,
  resetTeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { useEnvironmentBrowserAccessQuery } from "@/hooks/environment/team/use-browser-access-query";
import { useConfigurationModelRoutingQuery } from "@/hooks/environment/team/use-model-routing-query";
import { useConfigurationPolicyQuery } from "@/hooks/environment/team/use-policy-query";
import { useConfigurationProviderItemsQuery } from "@/hooks/environment/team/use-provider-items-query";
import { useConfigurationVariablesQuery } from "@/hooks/environment/team/use-variables-query";
import { useEnvironmentItemsByIdQuery } from "@/hooks/environment/use-provider-environment-items";
import { useConfigurationStoragePolicy } from "@/hooks/environment/use-storage-policy";

vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => "user-me",
}));

interface Page {
  readonly page: string;
  readonly kinds: readonly ConfigurationItemRouteKind[];
  readonly useRead: () => UseQueryResult<unknown, HostRpcError>;
}

/* Each page that reads for itself; the sign-in banner's read is in its suite. */
const PAGES: readonly Page[] = [
  {
    page: "the approval policy",
    kinds: ["auto_policy"],
    useRead: useConfigurationPolicyQuery,
  },
  {
    page: "variables and shells",
    kinds: ["variable", "shell"],
    useRead: useConfigurationVariablesQuery,
  },
  {
    page: "browser access",
    kinds: ["browser_agent_access"],
    useRead: () => useEnvironmentBrowserAccessQuery(false),
  },
  {
    page: "model routing",
    kinds: ["fallback_policy", "managed_profile"],
    useRead: useConfigurationModelRoutingQuery,
  },
  {
    page: "storage",
    kinds: ["storage_policy", "snapshot_policy"],
    useRead: () => useConfigurationStoragePolicy({ kind: "personal" }).read,
  },
  {
    page: "providers",
    kinds: PROVIDERS_PAGE_KINDS,
    useRead: useConfigurationProviderItemsQuery,
  },
  {
    page: "a computer's page",
    kinds: COMPUTER_PAGE_KINDS,
    useRead: () =>
      useEnvironmentItemsByIdQuery({
        environmentId: "env-personal",
        enabled: true,
      }),
  },
];

/* The providers page's projection is compared as drawn, in its own suite, and
 * a computer's page projects nothing. */
const PROJECTING_PAGES = PAGES.filter(
  (entry) =>
    entry.kinds !== PROVIDERS_PAGE_KINDS && entry.kinds !== COMPUTER_PAGE_KINDS,
);

let authn: FakeEnvironmentAuthn;
/** Reads of these kinds are refused. */
let failing: ReadonlySet<string>;
/** Items reads wait for this. */
let held: Promise<void>;

beforeEach(() => {
  failing = new Set();
  held = Promise.resolve();
  authn = createFakeEnvironmentAuthn({
    "environment.configuration.items": () => ({ items: rowsOfEveryKind() }),
  });
  notifyManager.setScheduler((notify) => notify());
});

afterEach(() => {
  cleanup();
  resetTeamPageHarness();
  authn.restore();
  notifyManager.setScheduler((notify) => setTimeout(notify, 0));
});

/** A window on Personal whose items come from the fake authn. */
function openWindow(widened: boolean) {
  const harness = mountTeamPage(personalPoolSource(), {
    "environment.list": () => ({
      environments: [
        {
          environmentId: "env-personal",
          ownerKind: "user" as const,
          ownerId: "user-me",
          roomId: "room-personal",
          label: "Personal",
          effectiveRole: "owner" as const,
          kind: "personal" as const,
          hostCount: 1,
          providerHandle: null,
        },
      ],
    }),
  });
  const service: ItemReadsCloud = itemReadsCloud(
    {
      ...authn.cloud,
      transport: async (request) => {
        const kind = new URL(request.url).searchParams.get("kind");
        await held;
        if (kind !== null && failing.has(kind)) {
          return { status: 500, text: "{}" };
        }
        return authn.cloud.transport(request);
      },
    },
    widened ? rowsOfEveryKind() : null,
  );
  harness.auth.environmentCloud = () => service.cloud;
  return { harness, service };
}

async function readPage(entry: Page, widened: boolean) {
  const { harness, service } = openWindow(widened);
  const view = renderHook(entry.useRead, { wrapper: harness.Wrapper });
  await waitFor(() =>
    expect(view.result.current.isSuccess || view.result.current.isError).toBe(
      true,
    ),
  );
  return { view, service };
}

describe("the kinds a settings page reads", () => {
  it.each(PAGES)(
    "$page asks for its own kinds, one request a kind",
    async (entry) => {
      const { view, service } = await readPage(entry, false);

      expect(view.result.current.isSuccess).toBe(true);
      expect(askedKinds(service.reads())).toEqual([...entry.kinds].sort());
    },
  );

  it.each(PROJECTING_PAGES)(
    "$page makes of its own kinds what it makes of every kind",
    async (entry) => {
      const own = await readPage(entry, false);
      const ownData = own.view.result.current.data;
      cleanup();
      resetTeamPageHarness();

      const every = await readPage(entry, true);

      expect(ownData).toBeDefined();
      expect(every.view.result.current.data).toEqual(ownData);
    },
  );

  it.each(PAGES)(
    "$page is drawn while every kind it does not draw from fails",
    async (entry) => {
      const own: ReadonlySet<string> = new Set(entry.kinds);
      failing = new Set(
        rowsOfEveryKind()
          .map((row) => row.kind)
          .filter((kind) => !own.has(kind)),
      );

      const { view } = await readPage(entry, false);

      expect(view.result.current.isSuccess).toBe(true);
    },
  );

  it.each(PAGES)("$page fails when one of its kinds does", async (entry) => {
    failing = new Set(entry.kinds.slice(-1));

    const { view } = await readPage(entry, false);

    expect(view.result.current.isError).toBe(true);
    expect(view.result.current.data).toBeUndefined();
  });

  it("keeps one page's cache entry apart from another's", async () => {
    const { harness, service } = openWindow(false);
    const defaults = harness.queryClient.getDefaultOptions();
    harness.queryClient.setDefaultOptions({
      ...defaults,
      queries: { ...defaults.queries, staleTime: 60_000 },
    });
    const policy = renderHook(useConfigurationPolicyQuery, {
      wrapper: harness.Wrapper,
    });
    await waitFor(() => expect(policy.result.current.isSuccess).toBe(true));

    const variables = renderHook(useConfigurationVariablesQuery, {
      wrapper: harness.Wrapper,
    });
    await waitFor(() => expect(variables.result.current.isSuccess).toBe(true));

    expect(askedKinds(service.reads())).toEqual([
      "auto_policy",
      "shell",
      "variable",
    ]);
    expect(
      variables.result.current.data?.map((row) => row.kind).sort(),
    ).toEqual(["shell", "variable"]);
  });

  it("leaves its requests running when the page is left during the read", async () => {
    const gate = Promise.withResolvers<void>();
    held = gate.promise;
    const { harness, service } = openWindow(false);
    const view = renderHook(useConfigurationVariablesQuery, {
      wrapper: harness.Wrapper,
    });
    await waitFor(() => expect(service.reads()).toHaveLength(2));

    view.unmount();

    expect(service.reads().map((read) => read.signal.aborted)).toEqual([
      false,
      false,
    ]);
    await act(async () => {
      gate.resolve();
      await gate.promise;
    });
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
  });
});

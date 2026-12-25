import type { ReactNode } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import {
  QueryClient,
  QueryClientProvider,
  QueryObserver,
  type QueryKey,
} from "@tanstack/react-query";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SettingsEnvironment } from "@traycer-clients/shared/environment/environment-list";
import { connectorServicesScopeKey } from "@/hooks/environment/use-connector-services";
import { useApplyRequestedConnectorsPage } from "@/hooks/settings/use-apply-requested-connectors-page";
import { botConnectorQueryKeys } from "@/lib/query-keys";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
import {
  requestConnectorsPage,
  useConnectorsPageStore,
} from "@/stores/settings/connectors-page-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";

type EnvironmentListRead =
  | {
      readonly data: { readonly environments: readonly SettingsEnvironment[] };
      readonly isPending: false;
      readonly isError: false;
    }
  | {
      readonly data: undefined;
      readonly isPending: true;
      readonly isError: false;
    }
  | {
      readonly data: undefined;
      readonly isPending: false;
      readonly isError: true;
    };

const { READY_LIST, PENDING_LIST, FAILED_LIST, reads } = vi.hoisted(() => {
  const personal: SettingsEnvironment = {
    environmentId: "env-me",
    ownerKind: "user",
    ownerId: "user-me",
    roomId: "room-me",
    label: "Personal",
    effectiveRole: "owner",
    kind: "personal",
    hostCount: 1,
    providerHandle: null,
  };
  const team: SettingsEnvironment = {
    environmentId: "env-team",
    ownerKind: "organization",
    ownerId: "team-acme",
    roomId: "room-team",
    label: "Acme",
    effectiveRole: "admin",
    kind: "team",
    hostCount: 1,
    providerHandle: "acme",
  };
  const ready: EnvironmentListRead = {
    data: { environments: [personal, team] },
    isPending: false,
    isError: false,
  };
  const pending: EnvironmentListRead = {
    data: undefined,
    isPending: true,
    isError: false,
  };
  const failed: EnvironmentListRead = {
    data: undefined,
    isPending: false,
    isError: true,
  };
  const state: { list: EnvironmentListRead } = { list: ready };
  return {
    READY_LIST: ready,
    PENDING_LIST: pending,
    FAILED_LIST: failed,
    reads: state,
  };
});

vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: (enabled: boolean) =>
    enabled ? reads.list : PENDING_LIST,
}));

vi.mock("sonner", () => ({ toast: vi.fn() }));

const UNAVAILABLE =
  "This environment is unavailable to you. Open an environment you can access and try again.";

const SERVICES_KEY = connectorServicesScopeKey("env-me", "user-me");
const USAGE_KEY = [...botConnectorQueryKeys.usagePrefix, "user-me", "env-me"];
const OTHER_SERVICES_KEY = connectorServicesScopeKey("env-team", "user-me");

let queries: QueryClient;

beforeEach(() => {
  vi.mocked(toast).mockClear();
  queries = new QueryClient();
});

function Wrapper(props: { readonly children: ReactNode }): ReactNode {
  return (
    <QueryClientProvider client={queries}>{props.children}</QueryClientProvider>
  );
}

function renderApply() {
  return renderHook(() => useApplyRequestedConnectorsPage(), {
    wrapper: Wrapper,
  });
}

function seed(...keys: readonly QueryKey[]): void {
  for (const key of keys) queries.setQueryData(key, []);
}

function marked(key: QueryKey): boolean | undefined {
  return queries.getQueryState(key)?.isInvalidated;
}

/**
 * A mounted read of `key` whose next fetch stays open until `end` is called,
 * as the page's own is while it reads again.
 */
function heldRead(key: QueryKey) {
  const held = Promise.withResolvers<readonly string[]>();
  seed(key);
  queries.setQueryDefaults(key, { queryFn: () => held.promise });
  const observer = new QueryObserver(queries, {
    queryKey: key,
    staleTime: Infinity,
  });
  const stop = observer.subscribe(() => undefined);
  return { end: () => held.resolve([]), stop };
}

/** The services whose choice of a bot was asked for, and the next such ask. */
function botChoices() {
  const services: string[] = [];
  const next = Promise.withResolvers<void>();
  const stop = useConnectorsPageStore.subscribe((state, previous) => {
    if (state.botChoice === null || state.botChoice === previous.botChoice)
      return;
    services.push(state.botChoice.request.catalogueId);
    next.resolve();
  });
  return { services, next: next.promise, stop };
}

afterEach(() => {
  cleanup();
  reads.list = READY_LIST;
  useConnectorsPageStore.setState({ requested: null, botChoice: null });
  useSettingsSearchStore.setState({ pendingReveal: null });
  useSettingsEnvironmentPickStore.setState({ pick: null, acts: 0 });
});

describe("useApplyRequestedConnectorsPage", () => {
  it.each([
    {
      where: "Personal",
      environmentId: "env-me",
      catalogueId: "sentry",
      pick: PERSONAL_PICK,
      anchor: "connector-sentry",
    },
    {
      where: "a team",
      environmentId: "env-team",
      catalogueId: "linear",
      pick: { kind: "team" as const, environmentId: "env-team" },
      anchor: "connector-linear",
    },
  ])(
    "moves the pick to $where, asks for $anchor and clears the request",
    ({ environmentId, catalogueId, pick, anchor }) => {
      renderApply();

      act(() => {
        requestConnectorsPage({ environmentId, catalogueId });
      });

      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(pick);
      expect(useSettingsSearchStore.getState().pendingReveal).toMatchObject({
        section: "mcp-servers",
        anchor,
      });
      expect(useConnectorsPageStore.getState().requested).toBeNull();
      expect(toast).not.toHaveBeenCalled();
    },
  );

  it("waits until environment.list settles before choosing", () => {
    reads.list = PENDING_LIST;
    const view = renderApply();

    act(() => {
      requestConnectorsPage({ environmentId: "env-me", catalogueId: "sentry" });
    });

    expect(useConnectorsPageStore.getState().requested).not.toBeNull();
    expect(useSettingsEnvironmentPickStore.getState().pick).toBeNull();
    expect(useSettingsSearchStore.getState().pendingReveal).toBeNull();

    reads.list = READY_LIST;
    view.rerender();

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
      PERSONAL_PICK,
    );
    expect(useSettingsSearchStore.getState().pendingReveal).toMatchObject({
      section: "mcp-servers",
      anchor: "connector-sentry",
    });
    expect(useConnectorsPageStore.getState().requested).toBeNull();
  });

  it.each([
    { asked: "theirs", environmentId: "env-me" },
    { asked: "unavailable to them", environmentId: "env-left" },
  ])(
    "keeps a pick the person makes meanwhile, without revealing or a toast, when the one asked for is $asked",
    ({ environmentId }) => {
      reads.list = PENDING_LIST;
      const view = renderApply();
      const chosen = { kind: "team" as const, environmentId: "env-chosen" };

      seed(SERVICES_KEY, USAGE_KEY);

      act(() => {
        requestConnectorsPage({
          environmentId,
          catalogueId: "sentry",
          addToBot: true,
        });
      });
      act(() => {
        useSettingsEnvironmentPickStore.getState().setPick(chosen);
      });

      reads.list = READY_LIST;
      view.rerender();

      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(chosen);
      expect(useSettingsSearchStore.getState().pendingReveal).toBeNull();
      expect(useConnectorsPageStore.getState().requested).toBeNull();
      expect(marked(SERVICES_KEY)).toBe(false);
      expect(marked(USAGE_KEY)).toBe(false);
      expect(toast).not.toHaveBeenCalled();
    },
  );

  it.each([
    {
      why: "environment.list errors",
      list: FAILED_LIST,
      environmentId: "env-me",
      toasts: [],
    },
    {
      why: "the requested environment is not in environment.list",
      list: READY_LIST,
      environmentId: "env-left",
      toasts: [[UNAVAILABLE]],
    },
  ])(
    "clears the request without changing the pick or revealing when $why",
    ({ list, environmentId, toasts }) => {
      reads.list = list;
      const existing = { kind: "team" as const, environmentId: "env-team" };
      useSettingsEnvironmentPickStore.getState().setPick(existing);
      renderApply();
      const ofRequested = connectorServicesScopeKey(environmentId, "user-me");
      seed(ofRequested, USAGE_KEY);

      act(() => {
        requestConnectorsPage({
          environmentId,
          catalogueId: "sentry",
          addToBot: true,
        });
      });

      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(existing);
      expect(useSettingsSearchStore.getState().pendingReveal).toBeNull();
      expect(useConnectorsPageStore.getState().requested).toBeNull();
      expect(marked(ofRequested)).toBe(false);
      expect(marked(USAGE_KEY)).toBe(false);
      expect(vi.mocked(toast).mock.calls).toEqual(toasts);
    },
  );

  it.each([
    { asking: "with", addToBot: true as const },
    { asking: "without", addToBot: undefined },
  ])(
    "marks the environment's connectors and the bots' usage for a reread, $asking a bot asked for",
    ({ addToBot }) => {
      renderApply();
      seed(SERVICES_KEY, USAGE_KEY, OTHER_SERVICES_KEY);

      act(() => {
        requestConnectorsPage({
          environmentId: "env-me",
          catalogueId: "sentry",
          addToBot,
        });
      });

      expect(marked(SERVICES_KEY)).toBe(true);
      expect(marked(USAGE_KEY)).toBe(true);
      expect(marked(OTHER_SERVICES_KEY)).toBe(false);
    },
  );

  it("asks for the choice of a bot only once the reread has ended", async () => {
    const read = heldRead(SERVICES_KEY);
    const choices = botChoices();
    renderApply();

    act(() => {
      requestConnectorsPage({
        environmentId: "env-me",
        catalogueId: "sentry",
        addToBot: true,
      });
    });
    expect(queries.isFetching({ queryKey: SERVICES_KEY })).toBe(1);
    expect(choices.services).toEqual([]);

    read.end();
    await choices.next;

    expect(queries.isFetching({ queryKey: SERVICES_KEY })).toBe(0);
    expect(choices.services).toEqual(["sentry"]);
    choices.stop();
    read.stop();
  });

  it("asks for no choice of a bot where the request did not", async () => {
    const choices = botChoices();
    renderApply();

    act(() => {
      requestConnectorsPage({ environmentId: "env-me", catalogueId: "slack" });
    });
    // Its reread ends first, so a choice it asked for would be listed first.
    act(() => {
      requestConnectorsPage({
        environmentId: "env-me",
        catalogueId: "sentry",
        addToBot: true,
      });
    });
    await choices.next;

    expect(choices.services).toEqual(["sentry"]);
    choices.stop();
  });
});

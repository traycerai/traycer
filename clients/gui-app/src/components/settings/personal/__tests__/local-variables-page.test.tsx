// A Local row's Variables page as the app mounts it: the real
// `PersonalPageFrame` (its polled status read and the rereads it drives) over
// the real Variables page, talking to a reachable host's config RPC. Only the
// host is stood in, as a client over an in-memory messenger.
const scopeOverrides = vi.hoisted((): { current: Record<string, unknown> } => ({
  current: {},
}));
vi.mock(
  "@/components/settings/host-scope/use-host-scope",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/settings/host-scope/use-host-scope")
      >();
    const { hostScopeFixture } =
      await import("@/components/settings/host-scope/host-scope-fixture");
    const useHostScope = () => hostScopeFixture(scopeOverrides.current);
    return {
      ...actual,
      useHostScope,
      usePersonalHostScope: useHostScope,
      useHostScopeFor: useHostScope,
    };
  },
);
const windowHost = vi.hoisted(
  (): { client: HostClient<HostRpcRegistry> | null } => ({ client: null }),
);
vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useHostClient: () => {
      if (windowHost.client === null) throw new Error("no window host");
      return windowHost.client;
    },
    useHostBinding: () => ({ hostClient: windowHost.client, auth: null }),
  };
});
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => "user-me",
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => windowHost.client,
}));

// `use-host-scope` and `use-hosts-running-configuration` import each other.
// Loaded first, the latter binds the mocked `useHostScopeFor` above.
import "@/components/settings/environment/use-hosts-running-configuration";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { EnvironmentStatusResponseV14 } from "@traycer/protocol/host/environment-schemas";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import {
  CONFIG_SHELL_METHODS,
  buildConfigHostFixture,
  type ConfigHostFixture,
} from "@/components/settings/panels/__tests__/host-config-rpc-test-support";
import { ShellSettingsPanel } from "@/components/settings/panels/shell-settings-panel";
import { PersonalPageFrame } from "@/components/settings/personal/personal-page-frame";
import { useEnvironmentMoveStopMutation } from "@/hooks/environment/use-environment-move-stop-mutation";
import {
  environmentStatusFixture,
  itemStatusFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import type { HostRpcRegistry } from "@/lib/host";
import { hostQueryKeys } from "@/lib/query-keys";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";

const HOST_ID = "host-a";

afterEach(() => {
  cleanup();
  resetNegotiatedManifests();
  scopeOverrides.current = {};
  windowHost.client = null;
  useSettingsEnvironmentPickStore.setState({ pick: null });
});

interface LocalPage {
  readonly fixture: ConfigHostFixture;
  readonly queryClient: QueryClient;
  /** How many `config.env.list` reads the host has answered. */
  readonly listReads: () => number;
  /** The status poll's next tick: the page reads status again. */
  readonly pollStatus: () => Promise<void>;
}

function mountLocalVariablesPage(options: {
  readonly variables: { readonly key: string; readonly value: string }[];
  readonly status: () => EnvironmentStatusResponseV14;
  readonly stop: () => void;
  readonly children: (fixture: ConfigHostFixture) => ReactNode;
}): LocalPage {
  let listReads = 0;
  const fixture = buildConfigHostFixture({
    hostId: HOST_ID,
    isLocalMachine: true,
    overrideHandlers: {
      "environment.status": () => options.status(),
      "environment.review": () => ({
        shownAt: null,
        acknowledgedAt: null,
        evidence: { version: null, at: null },
        entries: [],
      }),
      "config.env.list": async () => {
        listReads += 1;
        return { entries: [...(await fixture.cli.envOverrideList())] };
      },
      "environment.move.stop": () => {
        options.stop();
        return { outcome: "stopped" as const };
      },
    },
  });
  fixture.cli.envOverrides = options.variables;
  windowHost.client = fixture.client;
  recordNegotiatedHostManifest(
    HOST_ID,
    Object.fromEntries(
      [
        ...CONFIG_SHELL_METHODS,
        "environment.status",
        "environment.review",
        "environment.move.stop",
      ].map((method) => [
        method,
        { major: 1, minor: method === "environment.status" ? 3 : 0 },
      ]),
    ),
  );
  scopeOverrides.current = {
    host: hostScopeOptionFixture({ hostId: HOST_ID, name: "dev-box" }),
    hostId: HOST_ID,
    status: "ready",
    client: fixture.client,
  };
  useSettingsEnvironmentPickStore.setState({
    pick: { kind: "local", hostId: HOST_ID, hostName: "dev-box" },
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://example.invalid/signin",
    authnBaseUrl: "https://example.invalid",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <PersonalPageFrame section="shell">
          <ShellSettingsPanel />
        </PersonalPageFrame>
        {options.children(fixture)}
      </RunnerHostProvider>
    </QueryClientProvider>,
  );
  return {
    fixture,
    queryClient,
    listReads: () => listReads,
    pollStatus: () =>
      act(() =>
        queryClient.refetchQueries({
          queryKey: hostQueryKeys.methodScope(HOST_ID, "environment.status"),
        }),
      ),
  };
}

function StopButton(props: {
  readonly client: ConfigHostFixture["client"];
}): ReactNode {
  const stop = useEnvironmentMoveStopMutation(props.client);
  return (
    <button
      type="button"
      onClick={() =>
        stop.mutate({
          profileMode: null,
          profileSignIns: [],
          choices: [
            {
              kind: "variable",
              key: "LOG_LEVEL",
              choice: "remove_from_this_computer",
            },
          ],
        })
      }
    >
      Stop
    </button>
  );
}

describe("a Local row's Variables page after Stop", () => {
  it("drops a variable whose removal finishes after Stop's own re-read", async () => {
    let status = environmentStatusFixture({
      planes: { records: "local", broker: "moved", room: "moved" },
    });
    let stopped = false;
    const page = mountLocalVariablesPage({
      variables: [{ key: "LOG_LEVEL", value: "debug" }],
      status: () => status,
      // The host answers Stop with the removal still owed and the variable
      // still on disk; neither revision moves.
      stop: () => {
        stopped = true;
        status = {
          ...status,
          stoppedAt: 1,
          items: [
            itemStatusFixture({
              kind: "variable",
              key: "LOG_LEVEL",
              status: "pending",
            }),
          ],
        };
      },
      children: (fixture) => <StopButton client={fixture.client} />,
    });
    expect(await screen.findByLabelText("Value for LOG_LEVEL")).toBeTruthy();
    const readsBeforeStop = page.listReads();

    fireEvent.click(screen.getByRole("button", { name: "Stop" }));

    // Stop's own re-read has answered, still with the variable.
    await waitFor(() => {
      expect(stopped).toBe(true);
      expect(page.listReads()).toBeGreaterThan(readsBeforeStop);
    });
    await waitFor(() =>
      expect(
        page.queryClient.isFetching({
          queryKey: hostQueryKeys.methodScope(HOST_ID, "config.env.list"),
        }),
      ).toBe(0),
    );
    expect(screen.getByLabelText("Value for LOG_LEVEL")).toBeTruthy();

    // The removal finishes: it leaves the variable list and the owed items.
    page.fixture.cli.envOverrides = [];
    status = { ...status, items: [] };
    await page.pollStatus();

    await waitFor(() =>
      expect(screen.queryByLabelText("Value for LOG_LEVEL")).toBeNull(),
    );
  });
});

describe("a Local row's Variables page on a computer whose Move stopped", () => {
  it.each([["failed"], ["stalled"]])(
    "lists a variable added with Apply while the move is %s",
    async (state) => {
      const page = mountLocalVariablesPage({
        variables: [],
        status: () =>
          environmentStatusFixture({
            planes: { records: "local", broker: "moved", room: "local" },
            consent: { acceptedAt: 1, planHash: "plan-1" },
            setup: { stage: "moving_settings", state },
          }),
        stop: () => undefined,
        children: () => null,
      });
      const add = await screen.findByRole("button", {
        name: "Add a variable",
      });
      await waitFor(() => expect(add).toHaveProperty("disabled", false));
      fireEvent.click(add);
      fireEvent.change(screen.getByLabelText("New variable name"), {
        target: { value: "NODE_ENV" },
      });
      fireEvent.change(screen.getByLabelText("New variable value"), {
        target: { value: "production" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Apply variable" }));

      expect(await screen.findByLabelText("Value for NODE_ENV")).toHaveProperty(
        "value",
        "production",
      );
      expect(page.fixture.cli.envOverrides).toEqual([
        { key: "NODE_ENV", value: "production" },
      ]);
    },
  );
});

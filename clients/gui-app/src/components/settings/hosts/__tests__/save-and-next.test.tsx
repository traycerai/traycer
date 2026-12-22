import "../../../../../__tests__/test-browser-apis";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useMemo, type ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { EnvironmentConfigurationItem } from "@traycer/protocol/host/environment/configuration-contracts";
import type { HostOs } from "@traycer/protocol/host/environment/host-os";
import type { HostOverrideRow } from "@traycer-clients/shared/environment/host-overrides";
import {
  hostOptionsFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import {
  HostsListNavigationContext,
  type HostsListNavigation,
} from "@/components/settings/hosts/hosts-list-navigation";
import { HostsPage } from "@/components/settings/hosts/hosts-page";
import {
  SaveAndNextButton,
  SaveAndNextQueueProvider,
} from "@/components/settings/hosts/save-and-next";
import { holdingNotifications } from "@/components/settings/secrets/__tests__/secret-row-test-support";
import { reachableHost } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import {
  admitCurrentUserToTeamWindow,
  configurationItem,
  mountSignedInTeamPage,
  poolSource,
  requireTeamEnvironmentAuthnBinding,
  requireTeamHostClient,
  resetTeamPageHarness,
  TEAM_TEST_VIEWER,
  teamPageSignedIn,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { handlers as providerHandlers } from "@/components/settings/environment/__tests__/team-providers-test-support";
import {
  readNotedDetailHostId,
  useHostsPageStore,
} from "@/stores/settings/hosts-page-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import { jsonEnvironmentAnswer } from "../../../../../__tests__/create-fake-runner-host";
import { installListLayout } from "./hosts-list-layout";

const hostScopeMocks = vi.hoisted((): { hosts: HostScopeOption[] } => ({
  hosts: [],
}));

vi.mock("@/components/settings/host-scope/use-host-options", () => ({
  useHostOptions: () =>
    hostOptionsFixture({
      hosts: hostScopeMocks.hosts,
      listsFailed: false,
    }),
}));
vi.mock("@/hooks/host/use-host-client-for", () => ({
  useHostClientFor: () => null,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => requireTeamHostClient(),
  useHostBinding: () => requireTeamEnvironmentAuthnBinding(),
}));
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostClient: () => requireTeamHostClient(),
  useHostBinding: () => requireTeamEnvironmentAuthnBinding(),
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => TEAM_TEST_VIEWER,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));

function renderButton(node: ReactNode): void {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

function Harness(props: {
  readonly save: () => Promise<boolean>;
  readonly selectHost: (hostId: string) => void;
}): ReactNode {
  const navigation = useMemo<HostsListNavigation>(
    () => ({
      currentHostId: "host-a",
      readCurrentHostId: readNotedDetailHostId,
      readNextHostId: () => "host-b",
      hostLabel: (hostId) => hostId,
      selectHost: props.selectHost,
      registerAdvance: () => () => undefined,
    }),
    [props.selectHost],
  );
  return (
    <HostsListNavigationContext.Provider value={navigation}>
      <SaveAndNextButton
        hasField={() => true}
        disabled={false}
        save={props.save}
      />
    </HostsListNavigationContext.Provider>
  );
}

function ClaudeEnvFieldHarness(props: {
  readonly envItems: readonly EnvironmentConfigurationItem[];
  readonly varNames: readonly string[];
}): ReactNode {
  const navigation: HostsListNavigation = {
    currentHostId: "host-a",
    readCurrentHostId: () => "host-a",
    readNextHostId: () => "host-b",
    hostLabel: (hostId) => hostId,
    selectHost: () => undefined,
    registerAdvance: () => () => undefined,
  };
  return (
    <HostsListNavigationContext.Provider value={navigation}>
      <SaveAndNextQueueProvider
        enabled
        environmentId="env-a"
        editableHostIds={["host-a", "host-b"]}
        detailContainer={null}
        envItems={props.envItems}
        hostOsById={new Map<string, HostOs | null>([["host-b", "linux"]])}
        summaryByHostId={null}
        readNavigationGeneration={() => 0}
        prepareArrival={() => undefined}
      >
        {() =>
          props.varNames.map((varName) => (
            <SaveAndNextButton
              key={varName}
              field={{
                providerId: "claude-code",
                kind: "env_override",
                key: varName,
              }}
              disabled={false}
              save={() => Promise.resolve(true)}
            />
          ))
        }
      </SaveAndNextQueueProvider>
    </HostsListNavigationContext.Provider>
  );
}

function makeOverrideRow(
  hostId: string,
  key: string,
  value: string,
  revision: string,
): HostOverrideRow {
  return {
    hostId,
    kind: "variable",
    key,
    value: { value },
    revision,
    updatedAt: "2026-12-19T00:00:00.000Z",
  };
}

async function mountFilteredHostsPage(options: {
  readonly onPutHostA: ((body: unknown) => Promise<HostOverrideRow>) | null;
}): Promise<TeamPageHarness> {
  hostScopeMocks.hosts = [
    hostScopeOptionFixture({
      hostId: "host-a",
      name: "runner-alpha",
      platform: "linux-x64",
      isLocalMachine: false,
      isActive: false,
    }),
    hostScopeOptionFixture({
      hostId: "host-b",
      name: "runner-beta",
      platform: "linux-x64",
      isLocalMachine: false,
      isActive: false,
    }),
  ];
  const items: EnvironmentConfigurationItem[] = [
    configurationItem({
      kind: "variable",
      key: "DB_HOST",
      os: "any",
      value: { value: "db.internal" },
      revision: 1,
    }),
    configurationItem({
      kind: "variable",
      key: "NODE_ENV",
      os: "any",
      value: { value: "production" },
      revision: 1,
    }),
  ];
  const overridesByHost = new Map<string, HostOverrideRow[]>([
    ["host-a", []],
    [
      "host-b",
      [
        makeOverrideRow("host-b", "DB_HOST", "db.staging", "1"),
        {
          hostId: "host-b",
          kind: "shell",
          key: "shell",
          value: { path: "/bin/zsh", args: [] },
          revision: "1",
          updatedAt: "2026-12-19T00:00:00.000Z",
        },
      ],
    ],
  ]);

  const harness = mountSignedInTeamPage(poolSource("editor"), {
    ...providerHandlers(() => items),
    "environment.host.list": () => ({
      hosts: [
        {
          ...reachableHost,
          hostId: "host-a",
          hostLabel: "runner-alpha",
          hostPlatform: "linux",
        },
        {
          ...reachableHost,
          hostId: "host-b",
          hostLabel: "runner-beta",
          hostPlatform: "linux",
        },
      ],
    }),
  });
  await teamPageSignedIn();
  admitCurrentUserToTeamWindow();

  useSettingsEnvironmentPickStore.setState({
    pick: {
      kind: "team",
      environmentId: "env-a",
    },
  });
  useSettingsHostScopeStore.setState({
    hostByEnvironment: {
      "team:env-a": { hostId: "host-a", name: "runner-alpha" },
    },
  });
  useHostsPageStore.setState({
    tab: "variables",
    query: "runner-",
  });

  harness.cloudResponses.set(
    "GET /api/v3/environments/env-a/host-overrides/summary",
    () =>
      jsonEnvironmentAnswer({
        hosts: Array.from(overridesByHost.entries())
          .filter(([, rows]) => rows.length > 0)
          .map(([hostId, rows]) => ({
            hostId,
            overrideRevision: "1",
            entries: rows.map((row) => ({
              kind: row.kind,
              key: row.key,
              effectiveEnvOs: "any",
            })),
          })),
      }),
  );
  harness.cloudResponses.set(
    "GET /api/v3/environments/env-a/host-overrides",
    (request) => {
      const url = new URL(request.url);
      const hostId = url.searchParams.get("hostId") ?? "";
      return jsonEnvironmentAnswer({
        overrides: overridesByHost.get(hostId) ?? [],
      });
    },
  );
  harness.cloudResponses.set(
    "PUT /api/v3/environments/env-a/host-overrides/host-a/variable",
    async (request) => {
      const parsed: unknown =
        typeof request.body === "string"
          ? JSON.parse(request.body)
          : request.body;
      if (options.onPutHostA !== null) {
        const saved = await options.onPutHostA(parsed);
        overridesByHost.set("host-a", [saved]);
        return jsonEnvironmentAnswer({ override: saved });
      }
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        !("key" in parsed) ||
        typeof parsed.key !== "string" ||
        !("value" in parsed) ||
        typeof parsed.value !== "object" ||
        parsed.value === null ||
        !("value" in parsed.value) ||
        typeof parsed.value.value !== "string"
      ) {
        throw new Error("unexpected variable put payload");
      }
      const saved = makeOverrideRow(
        "host-a",
        parsed.key,
        parsed.value.value,
        "2",
      );
      overridesByHost.set("host-a", [saved]);
      return jsonEnvironmentAnswer({ override: saved });
    },
  );
  harness.cloudResponses.set(
    "PUT /api/v3/environments/env-a/host-overrides/host-a/shell",
    (request) => {
      const parsed: unknown =
        typeof request.body === "string"
          ? JSON.parse(request.body)
          : request.body;
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        !("value" in parsed) ||
        typeof parsed.value !== "object" ||
        parsed.value === null ||
        !("path" in parsed.value) ||
        typeof parsed.value.path !== "string"
      ) {
        throw new Error("unexpected shell put payload");
      }
      const saved: HostOverrideRow = {
        hostId: "host-a",
        kind: "shell",
        key: "shell",
        value: { path: parsed.value.path, args: [] },
        revision: "2",
        updatedAt: "2026-12-19T00:00:00.000Z",
      };
      overridesByHost.set("host-a", [saved]);
      return jsonEnvironmentAnswer({ override: saved });
    },
  );

  render(<HostsPage />, { wrapper: harness.Wrapper });
  return harness;
}

async function pressBlockedShortcut(
  repeat: boolean,
  ...targets: (Element | null)[]
): Promise<void> {
  vi.useFakeTimers();
  try {
    await act(async () => {
      for (const target of targets) {
        if (target !== null)
          fireEvent.keyDown(target, { key: "ArrowDown", altKey: true, repeat });
      }
      await vi.advanceTimersByTimeAsync(500);
    });
  } finally {
    vi.useRealTimers();
  }
}

describe("Save and next", () => {
  let restoreLayout: (() => void) | null = null;

  afterEach(() => {
    cleanup();
    restoreLayout?.();
    restoreLayout = null;
    hostScopeMocks.hosts = [];
    useHostsPageStore.getState().reset();
    useSettingsHostScopeStore.getState().reset();
    resetTeamPageHarness();
  });

  it("offers Save and next for a Claude Code variable the next host stores under the old claude-code key", () => {
    renderButton(
      <ClaudeEnvFieldHarness
        envItems={[
          configurationItem({
            kind: "env_override",
            key: "claude-code:ANTHROPIC_BASE_URL",
            os: "any",
            value: { value: "https://proxy.example" },
          }),
        ]}
        varNames={["ANTHROPIC_BASE_URL", "ANTHROPIC_MODEL"]}
      />,
    );
    expect(screen.getAllByTestId("hosts-save-and-next")).toHaveLength(1);
  });

  it("sends one save when pressed twice before the first settles", async () => {
    useHostsPageStore.getState().noteDetailHost("host-a");
    let resolveSave: (saved: boolean) => void = () => undefined;
    const save = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveSave = resolve;
        }),
    );
    const selectHost = vi.fn((hostId: string) => {
      useHostsPageStore.getState().noteDetailHost(hostId);
    });
    renderButton(<Harness save={save} selectHost={selectHost} />);
    const button = screen.getByTestId("hosts-save-and-next");
    await holdingNotifications(async () => {
      await act(async () => {
        fireEvent.click(button);
        fireEvent.click(button);
        await Promise.resolve();
      });
      await act(async () => {
        resolveSave(true);
        await Promise.resolve();
      });
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(selectHost).toHaveBeenCalledTimes(1);
    expect(selectHost).toHaveBeenCalledWith("host-b");
  });

  it("does not advance when another host was chosen while the save ran", async () => {
    useHostsPageStore.getState().noteDetailHost("host-a");
    let resolveSave: (saved: boolean) => void = () => undefined;
    const save = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveSave = resolve;
        }),
    );
    const selectHost = vi.fn();
    renderButton(<Harness save={save} selectHost={selectHost} />);
    await holdingNotifications(async () => {
      await act(async () => {
        fireEvent.click(screen.getByTestId("hosts-save-and-next"));
        await Promise.resolve();
      });
      useHostsPageStore.getState().noteDetailHost("host-c");
      await act(async () => {
        resolveSave(true);
        await Promise.resolve();
      });
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(selectHost).not.toHaveBeenCalled();
  });

  it("saves the focused first dirty field on Alt+ArrowDown when two fields are dirty", async () => {
    restoreLayout = installListLayout();
    const user = userEvent.setup();
    const harness = await mountFilteredHostsPage({ onPutHostA: null });

    const dbInput = await screen.findByLabelText(
      "Value for DB_HOST on runner-alpha",
    );
    const nodeEnvInput = await screen.findByLabelText(
      "Value for NODE_ENV on runner-alpha",
    );
    await user.clear(dbInput);
    await user.type(dbInput, "db.override");
    await user.clear(nodeEnvInput);
    await user.type(nodeEnvInput, "staging");

    expect(screen.getAllByTestId("hosts-save-and-next")).toHaveLength(2);

    dbInput.focus();
    fireEvent.keyDown(dbInput, { key: "ArrowDown", altKey: true });

    const nextDbInput = await screen.findByLabelText(
      "Value for DB_HOST on runner-beta",
    );
    await waitFor(() => {
      expect(document.activeElement).toBe(nextDbInput);
    });
    if (!(nextDbInput instanceof HTMLInputElement)) {
      throw new Error("expected HTMLInputElement");
    }
    expect(nextDbInput.value).toBe("db.staging");
    expect(nextDbInput.selectionStart).toBe(0);
    expect(nextDbInput.selectionEnd).toBe("db.staging".length);

    const puts = harness.cloudRequests.filter(
      (req) =>
        req.method === "PUT" &&
        req.url.includes("/host-overrides/host-a/variable"),
    );
    expect(puts).toHaveLength(1);
    expect(puts[0]?.body).toEqual({
      key: "DB_HOST",
      value: { value: "db.override" },
      revision: null,
    });
  });

  it("ignores Alt+ArrowDown from a visited hidden tab, an open menu, and rapid repeats", async () => {
    restoreLayout = installListLayout();
    const user = userEvent.setup();
    const pendingPut = Promise.withResolvers<HostOverrideRow>();
    let putAttempts = 0;
    const harness = await mountFilteredHostsPage({
      onPutHostA: () => {
        putAttempts += 1;
        return pendingPut.promise;
      },
    });

    const dbInput = await screen.findByLabelText(
      "Value for DB_HOST on runner-alpha",
    );
    await user.clear(dbInput);
    await user.type(dbInput, "db.override");
    await screen.findByTestId("hosts-save-and-next");

    // Switch to Overview so Variables & shell stays force-mounted but inactive.
    await user.click(screen.getByTestId("host-overview-tab-overview"));
    const inactivePanel = screen.getByTestId(
      "host-overview-tab-panel-variables",
    );
    expect(inactivePanel.getAttribute("data-state")).toBe("inactive");
    await pressBlockedShortcut(
      false,
      screen.getByTestId("host-overview-tab-panel-overview"),
      dbInput,
    );
    expect(putAttempts).toBe(0);

    // Return to Variables & shell and open the Shell dropdown menu.
    await user.click(screen.getByTestId("host-settings-link-variables"));
    await user.click(screen.getByTestId("host-shell-picker"));
    expect(screen.getByRole("menu")).toBeTruthy();
    await pressBlockedShortcut(false, dbInput);
    expect(putAttempts).toBe(0);

    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });

    dbInput.focus();
    await pressBlockedShortcut(true, dbInput);
    expect(putAttempts).toBe(0);

    await holdingNotifications(async () => {
      act(() => {
        fireEvent.keyDown(dbInput, {
          key: "ArrowDown",
          altKey: true,
          repeat: false,
        });
        fireEvent.keyDown(dbInput, {
          key: "ArrowDown",
          altKey: true,
          repeat: true,
        });
        fireEvent.keyDown(dbInput, {
          key: "ArrowDown",
          altKey: true,
          repeat: false,
        });
      });
      await waitFor(() => {
        expect(putAttempts).toBe(1);
      });
      await act(async () => {
        pendingPut.resolve(
          makeOverrideRow("host-a", "DB_HOST", "db.override", "2"),
        );
        await pendingPut.promise;
      });
    });

    await screen.findByLabelText("Value for DB_HOST on runner-beta");
    const puts = harness.cloudRequests.filter(
      (req) =>
        req.method === "PUT" &&
        req.url.includes("/host-overrides/host-a/variable"),
    );
    expect(puts).toHaveLength(1);
  });

  it("ignores Alt+ArrowDown on the closed shell preset picker trigger, then saves from the shell input", async () => {
    restoreLayout = installListLayout();
    const user = userEvent.setup();
    const harness = await mountFilteredHostsPage({ onPutHostA: null });

    const shellInput = await screen.findByLabelText(
      "Shell path on runner-alpha",
    );
    await user.type(shellInput, "/bin/fish");
    await screen.findByTestId("hosts-save-and-next");

    const shellPicker = screen.getByTestId("host-shell-picker");
    expect(shellPicker.getAttribute("aria-haspopup")).toBe("menu");
    shellPicker.focus();
    await pressBlockedShortcut(
      false,
      shellPicker,
      shellPicker.querySelector("span"),
    );

    const shellPutsBefore = harness.cloudRequests.filter(
      (req) =>
        req.method === "PUT" &&
        req.url.includes("/host-overrides/host-a/shell"),
    );
    expect(shellPutsBefore).toHaveLength(0);
    expect(screen.getByLabelText("Shell path on runner-alpha")).toBeTruthy();

    if (screen.queryByRole("menu") !== null) {
      await user.keyboard("{Escape}");
      await waitFor(() => {
        expect(screen.queryByRole("menu")).toBeNull();
      });
    }

    shellInput.focus();
    fireEvent.keyDown(shellInput, { key: "ArrowDown", altKey: true });

    const nextShellInput = await screen.findByLabelText(
      "Shell path on runner-beta",
    );
    await waitFor(() => {
      expect(document.activeElement).toBe(nextShellInput);
    });
    if (!(nextShellInput instanceof HTMLInputElement)) {
      throw new Error("expected HTMLInputElement for beta shell");
    }
    expect(nextShellInput.value).toBe("/bin/zsh");
    expect(nextShellInput.selectionStart).toBe(0);
    expect(nextShellInput.selectionEnd).toBe("/bin/zsh".length);

    const shellPutsAfter = harness.cloudRequests.filter(
      (req) =>
        req.method === "PUT" &&
        req.url.includes("/host-overrides/host-a/shell"),
    );
    expect(shellPutsAfter).toHaveLength(1);
    expect(shellPutsAfter[0]?.body).toEqual({
      key: "shell",
      value: { path: "/bin/fish", args: [] },
      revision: null,
    });
  });
});

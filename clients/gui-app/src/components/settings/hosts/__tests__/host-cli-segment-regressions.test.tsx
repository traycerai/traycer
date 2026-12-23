import "../../../../../__tests__/test-browser-apis";
import { useState, type ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { Toaster, toast } from "sonner";
import { z } from "zod";
import type { HostOverrideRow } from "@traycer-clients/shared/environment/host-overrides";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import { environmentCloudQuery } from "@/hooks/environment/use-environment-cloud";
import type {
  ProvidersDetectVersionResponse,
  ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  hostOptionsFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { HostsPage } from "@/components/settings/hosts/hosts-page";
import {
  HostCliSegment,
  HostProviderFocusKeyProvider,
} from "@/components/settings/hosts/tabs/providers/host-cli-segment";
import { HostProvidersTab } from "@/components/settings/hosts/tabs/host-providers-tab";
import { useHostsPageStore } from "@/stores/settings/hosts-page-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import { HostSaveFeedbackProvider } from "@/components/settings/hosts/tabs/providers/host-env-segment";
import type { HostLiveReadiness } from "@/components/settings/hosts/tabs/providers/use-host-live-readiness";
import {
  HostsListNavigationContext,
  type HostsListNavigation,
} from "@/components/settings/hosts/hosts-list-navigation";
import {
  SaveAndNextQueueProvider,
  type SaveAndNextArrival,
  type SaveAndNextField,
} from "@/components/settings/hosts/save-and-next";
import {
  negotiateMethodsOn,
  providerState,
  reachableHost,
} from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import {
  admitCurrentUserToTeamWindow,
  configurationItem,
  hostIdsOf,
  mountSignedInTeamPage,
  personalPoolSource,
  poolSource,
  registerBorrowableRemoteSession,
  requireTeamEnvironmentAuthnBinding,
  requireTeamHostClient,
  resetTeamPageHarness,
  TEAM_TEST_VIEWER,
  teamPageSignedIn,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { handlers as providerHandlers } from "@/components/settings/environment/__tests__/team-providers-test-support";
import { jsonEnvironmentAnswer } from "../../../../../__tests__/create-fake-runner-host";

const HOST_ID = mockLocalHostEntry.hostId;
const ALPHA_HOST_ID = "host-alpha";
const PUT_PATH = `PUT /api/v3/environments/env-a/host-overrides/${HOST_ID}/cli_path`;
const ENVIRONMENT_ID = "env-a";
const PERSONAL_ENVIRONMENT_ID = "env-personal";
const NEXT_HOST_ID = "host-offline";

const queueHostMocks = vi.hoisted((): { hosts: HostScopeOption[] } => ({
  hosts: [],
}));

vi.mock("@/components/settings/host-scope/use-host-options", () => ({
  useHostOptions: () =>
    hostOptionsFixture({ hosts: queueHostMocks.hosts, listsFailed: false }),
}));
vi.mock("@/hooks/host/use-host-client-for", () => ({
  useHostClientFor: () => null,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));

const OFFLINE_READINESS: HostLiveReadiness = {
  liveReadable: false,
  client: null,
  isSandbox: false,
  sandboxState: null,
  offlineNote: "Host is offline. Live host settings load when online.",
};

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

function cliOverride(
  path: string,
  customPaths: readonly string[],
  revision: string,
): HostOverrideRow {
  return {
    hostId: HOST_ID,
    kind: "cli_path",
    key: "claude",
    value: { selection: "custom", path, customPaths: [...customPaths] },
    revision,
    updatedAt: "2026-12-18T00:00:00.000Z",
  };
}

async function mountCli(
  extra: MockHandlerMap<HostRpcRegistry>,
): Promise<TeamPageHarness> {
  const harness = mountSignedInTeamPage(poolSource("editor"), {
    ...providerHandlers(() => []),
    ...extra,
  });
  await teamPageSignedIn();
  admitCurrentUserToTeamWindow();
  harness.cloudResponses.set(
    "GET /api/v3/environments/env-a/host-overrides",
    () => jsonEnvironmentAnswer({ overrides: [] }),
  );
  return harness;
}

async function mountPersonalProviders(
  grokSignedIn: boolean,
): Promise<TeamPageHarness> {
  queueHostMocks.hosts = [
    hostScopeOptionFixture({
      hostId: HOST_ID,
      name: "Alpha",
      isLocalMachine: false,
      isActive: false,
    }),
    hostScopeOptionFixture({
      hostId: NEXT_HOST_ID,
      name: "Beta",
      isLocalMachine: false,
      isActive: false,
    }),
  ];
  negotiateMethodsOn(HOST_ID, {
    "providers.list": { major: 10, minor: 20 },
  });
  const harness = mountSignedInTeamPage(personalPoolSource(), {
    ...providerHandlers(() => []),
    "environment.list": () => ({
      environments: [
        {
          environmentId: PERSONAL_ENVIRONMENT_ID,
          ownerKind: "user" as const,
          ownerId: TEAM_TEST_VIEWER,
          roomId: "room-personal",
          label: "Personal",
          effectiveRole: "owner" as const,
          kind: "personal" as const,
          hostCount: 2,
          providerHandle: null,
        },
      ],
    }),
    "environment.host.list": () => ({
      hosts: [
        { ...reachableHost, hostId: HOST_ID, hostLabel: "Alpha" },
        {
          ...reachableHost,
          hostId: NEXT_HOST_ID,
          hostLabel: "Beta",
          reachable: false,
        },
      ],
    }),
    "providers.list": (): ProvidersListResponse => ({
      providers: grokSignedIn
        ? [
            {
              ...providerState("grok", null),
              localSignIn: { status: "signed-in", needsSignIn: false },
            },
          ]
        : [],
      native: null,
    }),
  });
  await teamPageSignedIn();
  admitCurrentUserToTeamWindow();
  harness.cloudResponses.set(
    `GET /api/v3/environments/${PERSONAL_ENVIRONMENT_ID}/host-overrides`,
    () => jsonEnvironmentAnswer({ overrides: [] }),
  );
  return harness;
}

async function mountHostsPageProviderFallback(): Promise<TeamPageHarness> {
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(
    function (this: HTMLElement) {
      return this.dataset.testid === "hosts-virtual-scroll" ? 640 : 36;
    },
  );
  queueHostMocks.hosts = [
    hostScopeOptionFixture({
      hostId: ALPHA_HOST_ID,
      name: "Alpha",
      isLocalMachine: false,
      isActive: false,
    }),
    hostScopeOptionFixture({
      hostId: HOST_ID,
      name: "Beta",
      isLocalMachine: false,
      isActive: false,
    }),
  ];
  negotiateMethodsOn(HOST_ID, {
    "providers.list": { major: 10, minor: 20 },
  });
  const items = [
    configurationItem({
      kind: "provider_enabled",
      key: "claude",
      value: { enabled: false },
      revision: 1,
    }),
  ];
  const harness = mountSignedInTeamPage(poolSource("editor"), {
    ...providerHandlers(() => items),
    "environment.host.list": () => ({
      hosts: queueHostMocks.hosts.map(({ hostId, name }) => ({
        ...reachableHost,
        hostId,
        hostLabel: name,
        hostPlatform:
          hostId === ALPHA_HOST_ID ? "linux" : reachableHost.hostPlatform,
        reachable: hostId === HOST_ID,
      })),
    }),
    "providers.list": (): ProvidersListResponse => ({
      providers: [
        {
          ...providerState("grok", null),
          localSignIn: { status: "signed-in", needsSignIn: false },
        },
      ],
      native: null,
    }),
  });
  await teamPageSignedIn();
  admitCurrentUserToTeamWindow();
  harness.cloudResponses.set(
    "GET /api/v3/environments/env-a/host-overrides/summary",
    () => jsonEnvironmentAnswer({ hosts: [] }),
  );
  harness.cloudResponses.set(
    "GET /api/v3/environments/env-a/host-overrides",
    () => jsonEnvironmentAnswer({ overrides: [] }),
  );
  harness.cloudResponses.set(
    `PUT /api/v3/environments/env-a/host-overrides/${ALPHA_HOST_ID}/cli_path`,
    () =>
      jsonEnvironmentAnswer({
        override: {
          ...cliOverride("/opt/codex", ["/opt/codex"], "1"),
          hostId: ALPHA_HOST_ID,
          key: "codex",
        },
      }),
  );
  useSettingsEnvironmentPickStore.setState({
    pick: { kind: "team", environmentId: "env-a" },
  });
  useSettingsHostScopeStore.setState({
    hostByEnvironment: {
      "team:env-a": { hostId: HOST_ID, name: "Beta" },
    },
  });
  useHostsPageStore.getState().reset();
  useHostsPageStore.setState({
    tab: "providers",
    providerId: null,
    segment: "cli",
    query: "a",
  });
  return harness;
}

const cliProps = {
  environmentId: ENVIRONMENT_ID,
  hostId: HOST_ID,
  hostDisplayName: "Alpha",
  environmentName: "Acme",
  providerId: "claude-code",
  canEdit: true,
  envItems: [],
  overrides: [],
  readiness: OFFLINE_READINESS,
  liveState: null,
} as const;

function holdCliPut(
  harness: TeamPageHarness,
  route: string,
): PromiseWithResolvers<EnvironmentTransportAnswer> {
  const pending = Promise.withResolvers<EnvironmentTransportAnswer>();
  onTestFinished(() => pending.resolve({ status: 403, text: "{}" }));
  harness.cloudResponses.set(route, () => pending.promise);
  return pending;
}

function pathWrites(harness: TeamPageHarness): unknown[] {
  return harness.cloudRequests
    .filter(
      (request) =>
        request.method === "PUT" && request.url.endsWith("/cli_path"),
    )
    .map((request) => request.body);
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetNegotiatedManifests();
  queueHostMocks.hosts = [];
  useHostsPageStore.getState().reset();
  useSettingsHostScopeStore.getState().reset();
  useSettingsEnvironmentPickStore.setState({ pick: null });
  resetTeamPageHarness();
});

describe("HostCliSegment regressions", () => {
  it("locks the custom path and Cancel until its save settles", async () => {
    const harness = await mountCli({});
    const pending = holdCliPut(harness, PUT_PATH);
    const user = userEvent.setup();
    render(<HostCliSegment {...cliProps} />, { wrapper: harness.Wrapper });
    await user.click(screen.getByRole("button", { name: "Add custom path" }));
    const input = screen.getByLabelText("Custom path");
    await user.type(input, "/opt/claude");
    await user.click(screen.getByRole("button", { name: /^Save for / }));
    await waitFor(() => {
      expect(pathWrites(harness)).toHaveLength(1);
    });
    expect(input).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveProperty(
      "disabled",
      true,
    );
    await act(async () => {
      pending.resolve(
        jsonEnvironmentAnswer({
          override: cliOverride("/opt/claude", ["/opt/claude"], "2"),
        }),
      );
      await pending.promise;
    });
    await waitFor(() =>
      expect(screen.queryByLabelText("Custom path")).toBeNull(),
    );
  });

  it("keeps the first edit's CLI revision and retries only against the conflict row", async () => {
    const harness = await mountCli({});
    const initial = cliOverride("/old", ["/old"], "1");
    const refreshed = cliOverride("/other", ["/other"], "2");
    const current = cliOverride("/new", ["/other", "/new"], "3");
    harness.cloudResponses.set(PUT_PATH, () => ({
      status: 409,
      text: JSON.stringify({ code: "revision_conflict", current }),
    }));
    const view = render(
      <HostCliSegment {...cliProps} overrides={[initial]} />,
      { wrapper: harness.Wrapper },
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Add custom path" }));
    const input = screen.getByLabelText("Custom path");
    await user.type(input, "/opt/");
    view.rerender(<HostCliSegment {...cliProps} overrides={[refreshed]} />);
    await user.type(input, "draft");
    const save = screen.getByRole("button", { name: /^Save for / });
    await user.click(save);
    await screen.findByText(/Changed by another member/);
    expect(input).toHaveProperty("value", "/opt/draft");
    expect(pathWrites(harness)).toEqual([
      {
        key: "claude",
        revision: "1",
        value: {
          selection: "custom",
          path: "/opt/draft",
          customPaths: ["/old", "/opt/draft"],
        },
      },
    ]);

    const saved = cliOverride(
      "/opt/draft",
      ["/other", "/new", "/opt/draft"],
      "4",
    );
    harness.cloudResponses.set(PUT_PATH, () =>
      jsonEnvironmentAnswer({ override: saved }),
    );
    await user.click(save);
    await waitFor(() =>
      expect(screen.queryByLabelText("Custom path")).toBeNull(),
    );
    expect(pathWrites(harness).at(1)).toEqual({
      key: "claude",
      revision: "3",
      value: saved.value,
    });
  });

  it("focuses the CLI paths group for viewers and the checked radio for editors", async () => {
    const harness = await mountCli({});
    const row = cliOverride("/opt/claude", [], "1");
    const segment = (canEdit: boolean, focusKey: string | null): ReactNode => (
      <HostProviderFocusKeyProvider
        focusKey={focusKey}
        overridesReady
        envItemsReady
      >
        <HostCliSegment {...cliProps} overrides={[row]} canEdit={canEdit} />
      </HostProviderFocusKeyProvider>
    );
    const view = render(segment(false, "cli_path"), {
      wrapper: harness.Wrapper,
    });
    const radio = screen.getByRole("radio", { name: "Use /opt/claude" });
    expect(radio).toHaveProperty("disabled", true);
    expect(document.activeElement).toBe(
      screen.getByRole("group", { name: "Claude Code CLI paths" }),
    );
    view.rerender(segment(true, null));
    view.rerender(segment(true, "claude"));
    expect(document.activeElement).toBe(radio);
  });

  it("waits for a pending CLI write and edit access before consuming an arrival", async () => {
    const harness = await mountCli({});
    const pending = holdCliPut(harness, PUT_PATH);
    const row = cliOverride("/first", ["/first", "/second"], "1");
    const arrival: SaveAndNextArrival = {
      token: 7,
      environmentId: ENVIRONMENT_ID,
      tab: "providers",
      fromHostId: NEXT_HOST_ID,
      hostId: HOST_ID,
      field: { kind: "cli_path", providerId: "claude-code", key: "claude" },
    };
    const consumeArrival = vi.fn();
    const segment = (canEdit: boolean, arriving: boolean): ReactNode => (
      <HostSaveFeedbackProvider
        feedback={null}
        arrival={{ arrival: arriving ? arrival : null, consumeArrival }}
      >
        <HostCliSegment {...cliProps} overrides={[row]} canEdit={canEdit} />
      </HostSaveFeedbackProvider>
    );
    const view = render(segment(true, false), { wrapper: harness.Wrapper });
    await userEvent
      .setup()
      .click(screen.getByRole("radio", { name: "Use /second" }));
    await waitFor(() => expect(pathWrites(harness)).toHaveLength(1));
    view.rerender(segment(true, true));
    expect(consumeArrival).not.toHaveBeenCalled();
    view.rerender(segment(false, true));
    pending.resolve(
      jsonEnvironmentAnswer({
        override: cliOverride("/second", ["/first", "/second"], "2"),
      }),
    );
    await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
    expect(consumeArrival).not.toHaveBeenCalled();
    expect(screen.queryByLabelText("Custom path")).toBeNull();
    view.rerender(segment(true, true));
    const input = await screen.findByLabelText("Custom path");
    expect(document.activeElement).toBe(input);
    expect(input).toHaveProperty("value", "");
    expect(consumeArrival).toHaveBeenCalledExactlyOnceWith(7);
  });

  it("keeps saved siblings and asks for another selection before removing the active path", async () => {
    const harness = await mountCli({});
    const row = cliOverride(
      "/opt/claude-b",
      ["/opt/claude-a", "/opt/claude-b"],
      "1",
    );
    const selected = cliOverride(
      "/opt/claude-a",
      ["/opt/claude-a", "/opt/claude-b"],
      "2",
    );
    const removed = cliOverride("/opt/claude-a", ["/opt/claude-a"], "3");
    harness.cloudResponses.set(PUT_PATH, () =>
      jsonEnvironmentAnswer({ override: selected }),
    );
    const view = render(<HostCliSegment {...cliProps} overrides={[row]} />, {
      wrapper: harness.Wrapper,
    });
    const activeRemove = screen.getByRole("button", {
      name: "Remove /opt/claude-b",
    });
    expect(activeRemove).toHaveProperty("disabled", true);
    expect(screen.getByText(/Select another path/)).toBeTruthy();

    const user = userEvent.setup();
    await user.click(screen.getByRole("radio", { name: "Use /opt/claude-a" }));
    await waitFor(() =>
      expect(
        screen.getByRole("radio", { name: "Use /opt/claude-a" }),
      ).toHaveProperty("disabled", false),
    );
    expect(pathWrites(harness)).toEqual([
      { key: "claude", revision: "1", value: selected.value },
    ]);
    view.rerender(<HostCliSegment {...cliProps} overrides={[selected]} />);
    harness.cloudResponses.set(PUT_PATH, () =>
      jsonEnvironmentAnswer({ override: removed }),
    );
    await user.click(
      screen.getByRole("button", { name: "Remove /opt/claude-b" }),
    );
    await waitFor(() =>
      expect(pathWrites(harness).at(-1)).toEqual({
        key: "claude",
        revision: "2",
        value: removed.value,
      }),
    );
  });

  it("keeps an offline Antigravity draft on a refused save without probing", async () => {
    const harness = await mountCli({});
    harness.cloudResponses.set(PUT_PATH, () => ({ status: 403, text: "{}" }));
    vi.useFakeTimers();
    render(<HostCliSegment {...cliProps} providerId="antigravity" />, {
      wrapper: harness.Wrapper,
    });
    fireEvent.click(screen.getByRole("button", { name: "Add custom path" }));
    const input = screen.getByLabelText("Custom path");
    fireEvent.change(input, { target: { value: "/opt/offline-agy" } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(screen.getByTestId("host-cli-version-check-offline")).toBeTruthy();
    expect(harness.paramsOf("providers.detectVersion")).toEqual([]);
    vi.useRealTimers();
    fireEvent.click(screen.getByRole("button", { name: /^Save for / }));
    expect(await screen.findByText(/no longer have access/)).toBeTruthy();
    expect(screen.getByLabelText("Custom path")).toHaveProperty(
      "value",
      "/opt/offline-agy",
    );
    expect(pathWrites(harness)).toMatchObject([
      { value: { path: "/opt/offline-agy" } },
    ]);
  });

  it("gates Enter and Save on the exact trimmed Antigravity path in both replacement directions", async () => {
    const old = Promise.withResolvers<ProvidersDetectVersionResponse>();
    const harness = await mountCli({
      "providers.detectVersion": ({ candidatePath }) =>
        candidatePath === "/opt/old"
          ? old.promise
          : { executable: true, version: "1.6.2", refusal: null },
    });
    const path = "/opt/valid";
    harness.cloudResponses.set(PUT_PATH, () =>
      jsonEnvironmentAnswer({
        override: { ...cliOverride(path, [path], "2"), key: "antigravity" },
      }),
    );
    vi.useFakeTimers();
    render(
      <HostCliSegment
        {...cliProps}
        providerId="antigravity"
        readiness={{
          ...OFFLINE_READINESS,
          liveReadable: true,
          client: requireTeamHostClient(),
          offlineNote: null,
        }}
      />,
      { wrapper: harness.Wrapper },
    );
    fireEvent.click(screen.getByRole("button", { name: "Add custom path" }));
    const input = screen.getByLabelText("Custom path");
    const save = screen.getByRole("button", { name: /^Save for / });
    const awaitDetectedVersion = async (): Promise<void> => {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(250);
      });
      await vi.waitFor(async () => {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1);
        });
        expect(screen.getByText("Detected version 1.6.2")).toBeTruthy();
      });
    };
    fireEvent.change(input, { target: { value: "/opt/first" } });
    await awaitDetectedVersion();
    fireEvent.change(input, { target: { value: "  /opt/old  " } });
    expect(screen.queryByText(/Detected version/)).toBeNull();
    expect(save).toHaveProperty("disabled", true);
    fireEvent.keyDown(input, { key: "Enter" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    expect(harness.paramsOf("providers.detectVersion")).toEqual([
      { providerId: "antigravity", candidatePath: "/opt/first" },
      { providerId: "antigravity", candidatePath: "/opt/old" },
    ]);
    expect(save).toHaveProperty("disabled", true);
    fireEvent.keyDown(input, { key: "Enter" });
    old.resolve({ executable: true, version: "1.6.1", refusal: null });
    await vi.waitFor(async () => {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(screen.getByRole("alert").textContent).toContain("Needs agy");
    });
    fireEvent.change(input, { target: { value: `  ${path}  ` } });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(save).toHaveProperty("disabled", true);
    await awaitDetectedVersion();
    expect(pathWrites(harness)).toEqual([]);
    expect(save).toHaveProperty("disabled", false);
    vi.useRealTimers();
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() =>
      expect(pathWrites(harness)).toMatchObject([
        { value: { path, customPaths: [path] } },
      ]),
    );
  });

  it("blocks only confirmed outdated Antigravity candidates", async () => {
    const harness = await mountCli({});
    const candidate = {
      kind: "path",
      path: "/opt/old",
      version: "1.6.1",
      available: true,
      versionPending: false,
    } as const;
    const liveState = {
      ...providerState("antigravity", null),
      candidates: [
        candidate,
        { ...candidate, path: "/opt/checking", versionPending: true },
        { ...candidate, path: "/opt/current", version: "1.6.2" },
      ],
    };
    const user = userEvent.setup();
    render(
      <HostCliSegment
        {...cliProps}
        providerId="antigravity"
        readiness={{
          ...OFFLINE_READINESS,
          liveReadable: true,
          client: requireTeamHostClient(),
          offlineNote: null,
        }}
        liveState={liveState}
      />,
      { wrapper: harness.Wrapper },
    );
    const selected = {
      ...cliOverride("/opt/current", [], "1"),
      key: "antigravity",
      value: { selection: "path", path: "/opt/current", customPaths: [] },
    };
    harness.cloudResponses.set(PUT_PATH, () =>
      jsonEnvironmentAnswer({ override: selected }),
    );
    const old = screen.getByRole("radio", { name: "Use /opt/old" });
    expect(old).toHaveProperty("disabled", true);
    expect(
      screen.getByRole("radio", { name: "Use /opt/checking" }),
    ).toHaveProperty("disabled", false);
    await user.click(old);
    await user.click(screen.getByRole("radio", { name: "Use /opt/current" }));
    await waitFor(() =>
      expect(pathWrites(harness)).toEqual([
        { key: "antigravity", revision: null, value: selected.value },
      ]),
    );
  });

  it("keeps saved paths on Managed reset and deletes only the last inherited entry", async () => {
    const harness = await mountPersonalProviders(false);
    const paths = ["/opt/first", "/opt/second"];
    const initial = {
      ...cliOverride("/opt/first", paths, "1"),
      hostId: NEXT_HOST_ID,
    };
    const base = "/api/v3/environments/env-personal/host-overrides";
    const endpoint = `${base}/${NEXT_HOST_ID}/cli_path`;
    let rows: HostOverrideRow[] = [initial];
    let revision = 1;
    harness.cloudResponses.set(`GET ${base}`, () =>
      jsonEnvironmentAnswer({ overrides: rows }),
    );
    harness.cloudResponses.set(`PUT ${endpoint}`, (request) => {
      const { value } = z.object({ value: z.json() }).parse(request.body);
      revision += 1;
      const override = { ...initial, value, revision: String(revision) };
      rows = [override];
      return jsonEnvironmentAnswer({ override });
    });
    harness.cloudResponses.set(`DELETE ${endpoint}`, () => {
      rows = [];
      return jsonEnvironmentAnswer({});
    });
    render(
      <HostProvidersTab
        layout="menu"
        environmentId={PERSONAL_ENVIRONMENT_ID}
        hostId={NEXT_HOST_ID}
        canEdit
        providerId="claude-code"
        segment="cli"
        focusKey={null}
        onSelect={() => undefined}
      />,
      { wrapper: harness.Wrapper },
    );
    const user = userEvent.setup();
    await screen.findByRole("radio", { name: "Use /opt/first", checked: true });
    const managed = screen.getByRole("radio", {
      name: "Managed Claude Code CLI",
    });
    await user.click(managed);
    const removeFirst = screen.getByRole("button", {
      name: "Remove /opt/first",
    });
    await waitFor(() => expect(removeFirst).toHaveProperty("disabled", false));
    expect(managed).toHaveProperty("checked", true);
    await user.click(removeFirst);
    await waitFor(() =>
      expect(
        screen.queryByRole("radio", { name: "Use /opt/first" }),
      ).toBeNull(),
    );
    const removeLast = screen.getByRole("button", {
      name: "Remove /opt/second",
    });
    await waitFor(() => expect(removeLast).toHaveProperty("disabled", false));
    expect(managed).toHaveProperty("checked", true);
    await user.click(removeLast);
    await waitFor(() =>
      expect(
        screen.queryByRole("radio", { name: "Use /opt/second" }),
      ).toBeNull(),
    );
    expect(
      harness.cloudRequests
        .filter((request) => request.url.endsWith(endpoint))
        .map(({ method, body }) => ({ method, body })),
    ).toEqual([
      {
        method: "PUT",
        body: {
          key: "claude",
          revision: "1",
          value: { selection: "inherit", customPaths: paths },
        },
      },
      {
        method: "PUT",
        body: {
          key: "claude",
          revision: "2",
          value: { selection: "inherit", customPaths: ["/opt/second"] },
        },
      },
      { method: "DELETE", body: { key: "claude", revision: "3" } },
    ]);
  });

  it("keeps the selected path when an inherited selection is refused", async () => {
    const harness = await mountCli({});
    const paths = ["/opt/first", "/opt/second"];
    const row = cliOverride("/opt/first", paths, "5");
    harness.cloudResponses.set(PUT_PATH, () => ({ status: 403, text: "{}" }));
    render(<HostCliSegment {...cliProps} overrides={[row]} />, {
      wrapper: harness.Wrapper,
    });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Use default" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Use the Acme default?",
    });
    expect(within(dialog).getByTestId("use-default-current").textContent).toBe(
      "/opt/first",
    );
    await user.click(
      within(dialog).getByRole("button", {
        name: "Use the managed Claude Code CLI on Alpha",
      }),
    );
    await screen.findByText(/no longer have access/);
    expect(
      harness.cloudRequests
        .filter((request) => request.url.endsWith("/cli_path"))
        .map(({ method, body }) => ({ method, body })),
    ).toEqual([
      {
        method: "PUT",
        body: {
          key: "claude",
          revision: "5",
          value: { selection: "inherit", customPaths: paths },
        },
      },
    ]);
    expect(
      screen.getByRole("radio", { name: "Use /opt/first" }),
    ).toHaveProperty("checked", true);
  });

  it("reports a refused reset inline and keeps the selected path", async () => {
    const harness = await mountCli({});
    const row = {
      ...cliOverride("/opt/claude", [], "1"),
      value: { selection: "path", path: "/opt/claude" },
    };
    render(<HostCliSegment {...cliProps} overrides={[row]} />, {
      wrapper: harness.Wrapper,
    });
    harness.cloudResponses.set(
      `DELETE /api/v3/environments/env-a/host-overrides/${HOST_ID}/cli_path`,
      () => ({
        status: 409,
        text: JSON.stringify({ code: "revision_conflict", current: row }),
      }),
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Use default" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Use the Acme default?",
    });
    await user.click(
      within(dialog).getByRole("button", {
        name: "Use the managed Claude Code CLI on Alpha",
      }),
    );
    expect((await screen.findByRole("status")).textContent).toBe(
      "Changed by another member a moment ago",
    );
    expect(
      screen.getByRole("radio", { name: "Use /opt/claude" }),
    ).toHaveProperty("checked", true);
  });

  it("uses the real Providers tab and Alt+Down to open the default provider's Custom path on the next host", async () => {
    const harness = await mountPersonalProviders(false);
    const path = "/opt/claude";
    const pending = holdCliPut(
      harness,
      `PUT /api/v3/environments/${PERSONAL_ENVIRONMENT_ID}/host-overrides/${HOST_ID}/cli_path`,
    );
    const arrivals: Array<{
      readonly hostId: string;
      readonly field: SaveAndNextField | null;
    }> = [];
    const consumed = vi.fn();
    const queue = (filteredHostIds: readonly string[]): ReactNode => (
      <ProvidersQueueHarness
        filteredHostIds={filteredHostIds}
        providerId="claude-code"
        arrivals={arrivals}
        consumed={consumed}
      />
    );
    const view = render(queue([HOST_ID, NEXT_HOST_ID]), {
      wrapper: harness.Wrapper,
    });
    await waitFor(() => {
      expect(
        screen.getByTestId("host-provider-menu-trigger").textContent,
      ).toContain("Claude Code");
    });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Add custom path" }));
    await user.type(screen.getByLabelText("Custom path"), path);
    await screen.findByRole("button", { name: /Save and next/ });
    fireEvent.keyDown(screen.getByLabelText("Custom path"), {
      key: "ArrowDown",
      altKey: true,
    });
    const saved = cliOverride(path, [path], "2");
    await waitFor(() =>
      expect(pathWrites(harness)).toEqual([
        { key: "claude", revision: null, value: saved.value },
      ]),
    );
    expect(arrivals).toHaveLength(0);
    expect(screen.getByTestId("queue-host").textContent).toBe(HOST_ID);
    // Another host now sorts ahead of Beta. The press still belongs to Beta.
    view.rerender(queue([HOST_ID, "host-intervening", NEXT_HOST_ID]));
    pending.resolve(jsonEnvironmentAnswer({ override: saved }));
    await waitFor(() => expect(arrivals).toHaveLength(1));
    expect(arrivals[0]).toEqual({
      hostId: NEXT_HOST_ID,
      field: { kind: "cli_path", providerId: "claude-code", key: "claude" },
    });
    expect(
      screen.getByTestId("host-provider-menu-trigger").textContent,
    ).toContain("Claude Code");
    expect(screen.getByTestId("queue-host").textContent).toBe(NEXT_HOST_ID);
    const nextInput = await screen.findByLabelText("Custom path");
    expect(document.activeElement).toBe(nextInput);
    expect(nextInput).toHaveProperty("value", "");
    expect(consumed).toHaveBeenCalledTimes(1);
  });

  it("does not let Alt+Down save or advance for unavailable Grok", async () => {
    const harness = await mountPersonalProviders(true);
    const path = "/opt/grok";
    harness.cloudResponses.set(
      `PUT /api/v3/environments/${PERSONAL_ENVIRONMENT_ID}/host-overrides/${HOST_ID}/cli_path`,
      () =>
        jsonEnvironmentAnswer({
          override: {
            ...cliOverride(path, [path], "2"),
            key: "grok",
          },
        }),
    );
    const arrivals: Array<{
      readonly hostId: string;
      readonly field: SaveAndNextField | null;
    }> = [];
    render(
      <ProvidersQueueHarness
        filteredHostIds={[HOST_ID, NEXT_HOST_ID]}
        providerId="grok"
        arrivals={arrivals}
        consumed={vi.fn()}
      />,
      { wrapper: harness.Wrapper },
    );
    await waitFor(() => {
      expect(
        screen.getByTestId("host-provider-menu-trigger").textContent,
      ).toContain("Grok");
    });
    fireEvent.click(screen.getByRole("button", { name: "Add custom path" }));
    const input = screen.getByLabelText("Custom path");
    fireEvent.change(input, { target: { value: path } });
    expect(screen.getByRole("button", { name: /^Save for / })).toHaveProperty(
      "disabled",
      false,
    );
    vi.useFakeTimers();
    fireEvent.keyDown(input, { key: "ArrowDown", altKey: true });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(screen.queryByRole("button", { name: /Save and next/ })).toBeNull();
    expect(pathWrites(harness)).toEqual([]);
    expect(arrivals).toEqual([]);
    expect(screen.getByTestId("queue-host").textContent).toBe(HOST_ID);
    expect(
      screen.getByTestId("host-provider-menu-trigger").textContent,
    ).toContain("Grok");
    vi.useRealTimers();
    fireEvent.click(screen.getByRole("button", { name: /^Save for / }));
    await waitFor(() =>
      expect(screen.queryByLabelText("Custom path")).toBeNull(),
    );
    expect(pathWrites(harness)).toMatchObject([
      { key: "grok", value: { path, customPaths: [path] } },
    ]);
    expect(arrivals).toEqual([]);
    expect(screen.getByTestId("queue-host").textContent).toBe(HOST_ID);
  });

  it("saves once on Alpha without preparing an arrival when Beta leaves the filtered inventory", async () => {
    const harness = await mountHostsPageProviderFallback();
    const pending = holdCliPut(
      harness,
      `PUT /api/v3/environments/env-a/host-overrides/${ALPHA_HOST_ID}/cli_path`,
    );
    render(<Toaster />);
    onTestFinished(() => {
      toast.dismiss();
    });
    render(<HostsPage />, { wrapper: harness.Wrapper });
    const user = userEvent.setup();
    await user.click(
      await screen.findByTestId(`hosts-list-row-${ALPHA_HOST_ID}`),
    );
    await user.click(
      await screen.findByRole("button", { name: "Add custom path" }),
    );
    await user.type(screen.getByLabelText("Custom path"), "/opt/codex");
    const advance = await screen.findByTestId("hosts-save-and-next");
    expect(advance.textContent).toContain("Beta");
    await user.click(advance);
    await waitFor(() => expect(pathWrites(harness)).toHaveLength(1));

    queueHostMocks.hosts = queueHostMocks.hosts.filter(
      (host) => host.hostId !== HOST_ID,
    );
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: environmentCloudQuery(
          "environment.host.list",
          { environmentId: ENVIRONMENT_ID },
          TEAM_TEST_VIEWER,
          [],
        ).queryKey,
      });
    });
    await waitFor(() => {
      expect(screen.queryByTestId("hosts-save-and-next")).toBeNull();
      expect(screen.queryByTestId(`hosts-list-row-${HOST_ID}`)).toBeNull();
    });
    const saved = {
      ...cliOverride("/opt/codex", ["/opt/codex"], "1"),
      hostId: ALPHA_HOST_ID,
      key: "codex",
    };
    pending.resolve(jsonEnvironmentAnswer({ override: saved }));
    await screen.findByText(
      "Saved on Alpha. Stayed here because this setting is unavailable on Beta.",
    );
    expect(pathWrites(harness)).toEqual([
      { key: "codex", revision: null, value: saved.value },
    ]);
    expect(
      useSettingsHostScopeStore.getState().hostByEnvironment["team:env-a"]
        ?.hostId,
    ).toBe(ALPHA_HOST_ID);
    // A CLI arrival would have selected the fallback provider in the store.
    expect(useHostsPageStore.getState().providerId).toBeNull();
    expect(screen.queryByLabelText("Custom path")).toBeNull();
  });

  it("arrives on the saved Codex editor after the store's unavailable Grok falls back on Alpha", async () => {
    const harness = await mountHostsPageProviderFallback();
    render(<HostsPage />, { wrapper: harness.Wrapper });
    const user = userEvent.setup();
    const providerMenu = await screen.findByTestId(
      "host-provider-menu-trigger",
    );
    await waitFor(() => expect(providerMenu.textContent).toContain("Codex"));
    await user.click(providerMenu);
    await user.click(
      await screen.findByRole("menuitemradio", { name: "Grok" }),
    );
    await waitFor(() => expect(providerMenu.textContent).toContain("Grok"));
    expect(useHostsPageStore.getState().providerId).toBe("grok");

    await user.click(screen.getByTestId(`hosts-list-row-${ALPHA_HOST_ID}`));
    expect(
      useSettingsHostScopeStore.getState().hostByEnvironment["team:env-a"]
        ?.hostId,
    ).toBe(ALPHA_HOST_ID);
    await waitFor(() =>
      expect(
        screen.getByTestId("host-provider-menu-trigger").textContent,
      ).toContain("Codex"),
    );
    expect(useHostsPageStore.getState().providerId).toBe("grok");

    await user.click(screen.getByRole("button", { name: "Add custom path" }));
    await user.type(screen.getByLabelText("Custom path"), "/opt/codex");
    const saveAndNext = await screen.findByTestId("hosts-save-and-next");
    expect(saveAndNext.textContent).toContain("Beta");
    await user.click(saveAndNext);

    await waitFor(() =>
      expect(
        useSettingsHostScopeStore.getState().hostByEnvironment["team:env-a"]
          ?.hostId,
      ).toBe(HOST_ID),
    );
    const betaEditor = await screen.findByLabelText("Custom path");
    expect(betaEditor).toHaveProperty("value", "");
    expect(document.activeElement).toBe(betaEditor);
    expect(
      screen.getByTestId("host-provider-menu-trigger").textContent,
    ).toContain("Codex");
    expect(useHostsPageStore.getState().providerId).toBe("codex");
    const pathPuts = harness.cloudRequests.filter(
      (request) =>
        request.method === "PUT" && request.url.endsWith("/cli_path"),
    );
    expect(pathPuts.map((request) => new URL(request.url).pathname)).toEqual([
      `/api/v3/environments/env-a/host-overrides/${ALPHA_HOST_ID}/cli_path`,
    ]);
    expect(
      harness.cloudRequests.filter(
        (request) =>
          (request.method === "PUT" || request.method === "DELETE") &&
          request.url.includes(`/host-overrides/${HOST_ID}/`),
      ),
    ).toEqual([]);
    expect(pathPuts[0]?.body).toEqual({
      key: "codex",
      revision: null,
      value: {
        selection: "custom",
        path: "/opt/codex",
        customPaths: ["/opt/codex"],
      },
    });
  });

  it("renders bare SemVer for unpinned bundled CLI and routes Check for updates through the target host's pinned requester, invalidating its providers.list", async () => {
    const targetHostId = "host-b";
    let discovered = false;
    const managedState = (afterDiscovery: boolean) => ({
      ...providerState("claude-code", null),
      packId: "claude-pack",
      candidates: [
        {
          kind: "bundled" as const,
          path: "",
          version: "2.1.0",
          available: true,
          versionPending: false,
        },
      ],
      managedVersions: {
        autoDownload: true,
        pinnedVersion: null,
        updateAvailable: afterDiscovery ? { version: "2.2.0" } : null,
        sharedWithProviders: [],
        totalSizeBytes: null,
        available: [
          {
            version: "2.1.0",
            sizeBytes: 1,
            certification: "eligible" as const,
            recommended: false,
            current: true,
            installState: { status: "installed" as const },
          },
          ...(afterDiscovery
            ? [
                {
                  version: "2.2.0",
                  sizeBytes: 2,
                  certification: "eligible" as const,
                  recommended: true,
                  current: false,
                  installState: { status: "absent" as const },
                },
              ]
            : []),
        ],
      },
    });
    const studioHost = {
      ...reachableHost,
      hostId: targetHostId,
      hostLabel: "Studio",
    };
    queueHostMocks.hosts = [
      hostScopeOptionFixture({
        hostId: targetHostId,
        name: "Studio",
        isLocalMachine: false,
        isActive: false,
      }),
    ];
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...providerHandlers(() => []),
      "environment.host.list": () => ({ hosts: [studioHost] }),
      "providers.list": () => ({
        providers: [managedState(discovered)],
        native: null,
      }),
      "providers.refreshPackDiscovery": () => {
        discovered = true;
        return {
          result: { ok: true as const, outcome: "moved" as const },
        };
      },
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/host-overrides",
      () => jsonEnvironmentAnswer({ overrides: [] }),
    );
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/hosts",
      (req) => {
        if (new URL(req.url).searchParams.get("include") === "inventory") {
          return jsonEnvironmentAnswer({
            hosts: [
              {
                hostId: targetHostId,
                purgePending: false,
                sandboxState: null,
              },
            ],
          });
        }
        return jsonEnvironmentAnswer({
          hosts: [
            {
              hostId: targetHostId,
              hostName: "Studio",
              hostPlatform: "darwin",
              enrolledByUserId: "u-1",
              hostKind: "personal",
              boundAt: 1,
              reportedAt: 1,
              online: true,
              purgePending: false,
              hasLocalRow: false,
              items: [],
            },
          ],
        });
      },
    );
    negotiateMethodsOn(targetHostId, {
      "providers.list": { major: 10, minor: 20 },
      "providers.installPackVersion": { major: 1, minor: 0 },
      "providers.removePackVersion": { major: 1, minor: 0 },
      "providers.usePackVersion": { major: 1, minor: 2 },
      "providers.setPackPolicy": { major: 1, minor: 1 },
      "providers.refreshPackDiscovery": { major: 1, minor: 0 },
    });
    registerBorrowableRemoteSession(targetHostId);

    const user = userEvent.setup();
    render(
      <HostProvidersTab
        layout="menu"
        environmentId="env-a"
        hostId={targetHostId}
        canEdit
        providerId="claude-code"
        segment="cli"
        focusKey={null}
        onSelect={() => undefined}
      />,
      { wrapper: harness.Wrapper },
    );

    const trigger = await screen.findByRole("button", {
      name: "claude-pack CLI version",
    });
    expect(trigger.textContent).toBe("2.1.0");
    expect(trigger.querySelector("svg")).not.toBeNull();

    await user.click(trigger);
    const popover = await screen.findByTestId("provider-pack-version-manager");
    expect(
      within(popover).queryByTestId("provider-pack-version-row-2.2.0"),
    ).toBeNull();

    await user.click(
      within(popover).getByTestId("provider-pack-discovery-check"),
    );
    await waitFor(() => {
      expect(hostIdsOf(harness, "providers.refreshPackDiscovery")).toEqual([
        targetHostId,
      ]);
      expect(hostIdsOf(harness, "providers.list")).toEqual([
        targetHostId,
        targetHostId,
      ]);
    });
    expect(targetHostId).not.toBe(HOST_ID);
    expect(harness.paramsOf("providers.refreshPackDiscovery")).toEqual([
      { packId: "claude-pack" },
    ]);
    expect(
      await within(popover).findByTestId("provider-pack-version-row-2.2.0"),
    ).toBeTruthy();
  });
});

function ProvidersQueueHarness(props: {
  readonly filteredHostIds: readonly string[];
  readonly providerId: string;
  readonly arrivals: Array<{
    readonly hostId: string;
    readonly field: SaveAndNextField | null;
  }>;
  readonly consumed: (token: number) => void;
}): ReactNode {
  const [hostId, setHostId] = useState(HOST_ID);
  const [arrival, setArrival] = useState<SaveAndNextArrival | null>(null);
  const [detailContainer, setDetailContainer] = useState<HTMLDivElement | null>(
    null,
  );
  const navigation: HostsListNavigation = {
    currentHostId: hostId,
    readCurrentHostId: () => hostId,
    readNextHostId: (currentHostId) => {
      const index = props.filteredHostIds.indexOf(currentHostId);
      return index < 0 ? null : (props.filteredHostIds[index + 1] ?? null);
    },
    hostLabel: (targetHostId) => targetHostId,
    selectHost: setHostId,
    registerAdvance: () => () => undefined,
  };
  return (
    <HostsListNavigationContext.Provider value={navigation}>
      <div ref={setDetailContainer}>
        <output data-testid="queue-host">{hostId}</output>
        <SaveAndNextQueueProvider
          enabled
          environmentId={PERSONAL_ENVIRONMENT_ID}
          editableHostIds={props.filteredHostIds}
          detailContainer={detailContainer}
          envItems={[]}
          hostOsById={new Map<string, null>()}
          summaryByHostId={null}
          readNavigationGeneration={() => 0}
          prepareArrival={(targetHostId, field) => {
            props.arrivals.push({ hostId: targetHostId, field });
            if (field?.kind !== "cli_path") return;
            setArrival((current) => ({
              token: (current?.token ?? 0) + 1,
              environmentId: PERSONAL_ENVIRONMENT_ID,
              tab: "providers",
              fromHostId: HOST_ID,
              hostId: targetHostId,
              field,
            }));
          }}
        >
          {() => (
            <HostSaveFeedbackProvider
              feedback={null}
              arrival={{
                arrival,
                consumeArrival: (token) => {
                  props.consumed(token);
                  setArrival((current) =>
                    current?.token === token ? null : current,
                  );
                },
              }}
            >
              <HostProvidersTab
                layout="menu"
                environmentId={PERSONAL_ENVIRONMENT_ID}
                hostId={hostId}
                canEdit
                providerId={props.providerId}
                segment="cli"
                focusKey={null}
                onSelect={() => undefined}
              />
            </HostSaveFeedbackProvider>
          )}
        </SaveAndNextQueueProvider>
      </div>
    </HostsListNavigationContext.Provider>
  );
}

import "../../../../../../__tests__/test-browser-apis";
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
import { useState, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { environmentConfigurationItemPutRequestSchema } from "@traycer/protocol/host/environment/configuration-contracts";
import type { HostOverrideRow } from "@traycer-clients/shared/environment/host-overrides";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import { CloudProviderOptionsGroups } from "@/components/settings/environment/cloud-provider-options-groups";
import { HostProvidersTab } from "@/components/settings/hosts/tabs/host-providers-tab";
import { HostVariablesTab } from "@/components/settings/hosts/tabs/host-variables-tab";
import { HostCliSegment } from "@/components/settings/hosts/tabs/providers/host-cli-segment";
import { HostEnvSegment } from "@/components/settings/hosts/tabs/providers/host-env-segment";
import type { HostLiveReadiness } from "@/components/settings/hosts/tabs/providers/use-host-live-readiness";
import { holdingNotifications } from "@/components/settings/secrets/__tests__/secret-row-test-support";
import type { HostPageTarget } from "@/stores/settings/hosts-page-store";
import { jsonEnvironmentAnswer } from "../../../../../../__tests__/create-fake-runner-host";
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

interface CapturedSaveAndNextProps {
  readonly hasField: () => boolean;
  readonly disabled: boolean;
  readonly save: () => Promise<boolean>;
}

const mocks = vi.hoisted(
  (): {
    openHostCalls: HostPageTarget[];
    saveAndNextProps: CapturedSaveAndNextProps[];
  } => ({
    openHostCalls: [],
    saveAndNextProps: [],
  }),
);

vi.mock("@/stores/settings/hosts-page-store", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/stores/settings/hosts-page-store")
  >()),
  openHostPage: (target: HostPageTarget) => {
    mocks.openHostCalls.push(target);
  },
}));

vi.mock("@/components/settings/hosts/save-and-next", () => ({
  SaveAndNextButton: (props: CapturedSaveAndNextProps): ReactNode => {
    mocks.saveAndNextProps.push(props);
    return (
      <button
        type="button"
        data-testid="mock-save-and-next"
        disabled={props.disabled}
        onClick={() => {
          void props.save();
        }}
      >
        Save and next
      </button>
    );
  },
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
  useHostClientForHostId: (hostId: string | null) =>
    hostId === null
      ? null
      : requireTeamHostClient().createRequesterForHostId(hostId),
}));

afterEach(() => {
  cleanup();
  mocks.openHostCalls.length = 0;
  mocks.saveAndNextProps.length = 0;
  resetTeamPageHarness();
});

const OFFLINE_READINESS: HostLiveReadiness = {
  liveReadable: false,
  client: null,
  isSandbox: false,
  sandboxState: null,
  offlineNote: "Host is offline. Live host settings load when online.",
};

function namedHost(hostId: string, hostLabel: string) {
  return { ...reachableHost, hostId, hostLabel, reachable: true };
}

function overrideRow(input: {
  readonly hostId: string;
  readonly kind: HostOverrideRow["kind"];
  readonly key: string;
  readonly value: HostOverrideRow["value"];
  readonly revision: string;
}): HostOverrideRow {
  return {
    hostId: input.hostId,
    kind: input.kind,
    key: input.key,
    value: input.value,
    revision: input.revision,
    updatedAt: "2026-12-18T00:00:00.000Z",
  };
}

function savedOverride(row: HostOverrideRow) {
  return jsonEnvironmentAnswer({ override: row });
}

function field(label: string): HTMLInputElement {
  const node = screen.getByLabelText(label);
  if (!(node instanceof HTMLInputElement)) {
    throw new Error(`expected an input for ${label}`);
  }
  return node;
}

function writes(
  harness: TeamPageHarness,
  method: "PUT" | "DELETE",
  suffix: string,
) {
  return harness.cloudRequests.filter(
    (request) => request.method === method && request.url.includes(suffix),
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionPutValue(raw: unknown): Record<string, unknown> {
  const put = environmentConfigurationItemPutRequestSchema.parse(raw);
  if (!isRecord(put.value)) throw new Error("expected an options object");
  return put.value;
}

async function mountEditor(
  extra: Record<string, (params: unknown) => unknown>,
): Promise<TeamPageHarness> {
  const harness = mountSignedInTeamPage(poolSource("editor"), {
    ...providerHandlers(() => [
      configurationItem({
        kind: "variable",
        key: "DB_HOST",
        os: "any",
        value: { value: "db.internal" },
        revision: 1,
      }),
    ]),
    "environment.host.list": () => ({
      hosts: [namedHost("host-a", "Alpha"), namedHost("host-b", "Beta")],
    }),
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

/** Lets a held write's continuation and its React update finish before the assert. */
async function flushSettledWrite(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  });
}

function hangPut(harness: TeamPageHarness, suffix: string): {
  readonly release: (row: HostOverrideRow) => void;
} {
  let release = (_answer: { status: number; text: string | null }): void => {
    throw new Error(`PUT ${suffix} was not waiting`);
  };
  harness.cloudResponses.set(
    `PUT /api/v3/environments/env-a/host-overrides/${suffix}`,
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  return { release: (row) => release(savedOverride(row)) };
}

describe("T7 review fixes", () => {
  it("keeps one host's draft off the next host when a late save lands", async () => {
    let gets = 0;
    const harness = await mountEditor({});
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/host-overrides",
      () => {
        gets += 1;
        return jsonEnvironmentAnswer({ overrides: [] });
      },
    );
    const hanging = hangPut(harness, "host-a/variable");
    const user = userEvent.setup();

    function SwitchHost(): ReactNode {
      const [hostId, setHostId] = useState("host-a");
      return (
        <>
          <button type="button" onClick={() => setHostId("host-b")}>
            Show Beta
          </button>
          <HostVariablesTab
            environmentId="env-a"
            hostId={hostId}
            canEdit
            focusKey={null}
          />
        </>
      );
    }

    render(<SwitchHost />, { wrapper: harness.Wrapper });
    const alpha = await screen.findByLabelText("Value for DB_HOST on Alpha");
    await user.clear(alpha);
    await user.type(alpha, "from-alpha");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(writes(harness, "PUT", "/host-a/variable")).toHaveLength(1);
    });
    await user.click(screen.getByRole("button", { name: "Show Beta" }));
    const beta = await screen.findByLabelText("Value for DB_HOST on Beta");
    expect(beta).toHaveProperty("value", "db.internal");
    fireEvent.change(beta, { target: { value: "from-beta" } });
    expect(field("Value for DB_HOST on Beta")).toHaveProperty(
      "value",
      "from-beta",
    );
    hanging.release(
      overrideRow({
        hostId: "host-a",
        kind: "variable",
        key: "DB_HOST",
        value: { value: "from-alpha" },
        revision: "2",
      }),
    );
    await waitFor(() => {
      expect(gets).toBeGreaterThanOrEqual(3);
    });
    await flushSettledWrite();
    expect(field("Value for DB_HOST on Beta")).toHaveProperty(
      "value",
      "from-beta",
    );
  });

  it("closes a provider's add form on switch and a late save does not close the next one", async () => {
    const harness = await mountEditor({});
    const hanging = hangPut(harness, "host-a/host_env_override");
    const user = userEvent.setup();
    const claudeItem = configurationItem({
      kind: "env_override",
      key: "claude:TOKEN",
      os: "any",
      value: { value: "env-claude" },
      revision: 1,
    });
    const codexItem = configurationItem({
      kind: "env_override",
      key: "codex:TOKEN",
      os: "any",
      value: { value: "env-codex" },
      revision: 1,
    });

    function SwitchProvider(): ReactNode {
      const [providerId, setProviderId] = useState<ProviderId>("claude-code");
      return (
        <>
          <button type="button" onClick={() => setProviderId("codex")}>
            Use Codex
          </button>
          <HostEnvSegment
            environmentId="env-a"
            hostId="host-a"
            hostDisplayName="Alpha"
            hostOs={null}
            environmentName="Acme"
            providerId={providerId}
            canEdit
            focusKey={null}
            envItems={providerId === "claude-code" ? [claudeItem] : [codexItem]}
            overrides={[]}
          />
        </>
      );
    }

    render(<SwitchProvider />, { wrapper: harness.Wrapper });
    await user.click(screen.getByRole("button", { name: "Add a variable" }));
    await user.type(screen.getByLabelText("New variable name"), "API_KEY");
    await user.type(screen.getByLabelText("Value"), "secret");
    await user.click(screen.getByRole("button", { name: "Apply variable" }));
    await waitFor(() => {
      expect(writes(harness, "PUT", "/host-a/host_env_override")).toHaveLength(
        1,
      );
    });
    await user.click(screen.getByRole("button", { name: "Use Codex" }));
    expect(screen.queryByLabelText("New variable name")).toBeNull();
    expect(field("Value for TOKEN on Alpha")).toHaveProperty(
      "value",
      "env-codex",
    );
    fireEvent.click(screen.getByRole("button", { name: "Add a variable" }));
    fireEvent.change(screen.getByLabelText("New variable name"), {
      target: { value: "OTHER" },
    });
    hanging.release(
      overrideRow({
        hostId: "host-a",
        kind: "host_env_override",
        key: "claude:API_KEY",
        value: { value: "secret" },
        revision: "2",
      }),
    );
    await flushSettledWrite();
    expect(field("New variable name")).toHaveProperty("value", "OTHER");
  });

  it("closes a custom CLI form on provider switch and a late save leaves the next form open", async () => {
    const harness = await mountEditor({});
    const hanging = hangPut(harness, "host-a/cli_path");
    const user = userEvent.setup();

    function SwitchCli(): ReactNode {
      const [providerId, setProviderId] = useState<ProviderId>("claude-code");
      return (
        <>
          <button type="button" onClick={() => setProviderId("codex")}>
            Use Codex
          </button>
          <HostCliSegment
            environmentId="env-a"
            hostId="host-a"
            hostDisplayName="Alpha"
            environmentName="Acme"
            providerId={providerId}
            canEdit
            envItems={[]}
            overrides={[]}
            readiness={OFFLINE_READINESS}
            liveState={null}
          />
        </>
      );
    }

    render(<SwitchCli />, { wrapper: harness.Wrapper });
    await user.click(screen.getByRole("button", { name: "Add custom path" }));
    await user.type(screen.getByLabelText("Custom path"), "/opt/claude");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(writes(harness, "PUT", "/host-a/cli_path")).toHaveLength(1);
    });
    await user.click(screen.getByRole("button", { name: "Use Codex" }));
    expect(screen.queryByLabelText("Custom path")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add custom path" }));
    fireEvent.change(screen.getByLabelText("Custom path"), {
      target: { value: "/opt/codex" },
    });
    hanging.release(
      overrideRow({
        hostId: "host-a",
        kind: "cli_path",
        key: "claude",
        value: {
          selection: "custom",
          path: "/opt/claude",
          customPaths: ["/opt/claude"],
        },
        revision: "2",
      }),
    );
    await flushSettledWrite();
    expect(field("Custom path")).toHaveProperty("value", "/opt/codex");
  });

  it("omits catalogProbeTimeoutSeconds for same-for-all and for a seeded null", async () => {
    const puts: unknown[] = [];
    const harness = await mountEditor({
      "environment.configuration.items.put": (raw) => {
        puts.push(raw);
        return { outcome: "saved", revision: 9 };
      },
    });
    const user = userEvent.setup();
    const mode = {
      kind: "environment" as const,
      hosts: [],
      summary: undefined,
      returnTo: {
        section: "providers" as const,
        label: "Providers",
        providerId: "claude-code",
      },
    };

    function optionsItem(timeout: number | null) {
      return configurationItem({
        kind: "provider_options",
        key: "claude",
        value: {
          nativeSubagents: true,
          catalogProbeTimeoutSeconds: timeout,
        },
        revision: 1,
      });
    }

    const { rerender } = render(
      <CloudProviderOptionsGroups
        environmentId="env-a"
        providerId="claude-code"
        items={[optionsItem(120)]}
        canEdit
        mode={mode}
      />,
      { wrapper: harness.Wrapper },
    );
    await user.click(
      screen.getByTestId("cloud-provider-timeout-same-for-all"),
    );
    await waitFor(() => {
      expect(puts.length).toBeGreaterThanOrEqual(1);
    });
    expect(
      "catalogProbeTimeoutSeconds" in optionPutValue(puts[0]),
    ).toBe(false);

    rerender(
      <CloudProviderOptionsGroups
        environmentId="env-a"
        providerId="claude-code"
        items={[optionsItem(null)]}
        canEdit
        mode={mode}
      />,
    );
    await user.click(
      screen.getByTestId("cloud-provider-timeout-same-for-all"),
    );
    await waitFor(() => {
      expect(puts).toHaveLength(2);
    });
    expect(optionPutValue(puts[1]).catalogProbeTimeoutSeconds).toBe(60);

    await user.click(
      screen.getByTestId("cloud-provider-native-subagents-switch"),
    );
    await waitFor(() => {
      expect(puts).toHaveLength(3);
    });
    const carried = optionPutValue(puts[2]);
    expect(carried.nativeSubagents).toBe(false);
    expect("catalogProbeTimeoutSeconds" in carried).toBe(false);
  });

  it("deletes a shell override for None and sends nothing when None is already the shell", async () => {
    const harness = await mountEditor({});
    harness.cloudResponses.set(
      "DELETE /api/v3/environments/env-a/host-overrides/host-a/shell",
      () => jsonEnvironmentAnswer({}),
    );
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/host-overrides",
      () =>
        jsonEnvironmentAnswer({
          overrides: [
            overrideRow({
              hostId: "host-a",
              kind: "shell",
              key: "shell",
              value: { path: "/bin/zsh", args: [] },
              revision: "4",
            }),
          ],
        }),
    );
    const user = userEvent.setup();
    render(
      <HostVariablesTab
        environmentId="env-a"
        hostId="host-a"
        canEdit
        focusKey={null}
      />,
      { wrapper: harness.Wrapper },
    );
    expect(
      await screen.findByLabelText("Shell path on Alpha"),
    ).toHaveProperty("value", "/bin/zsh");
    await user.click(screen.getByTestId("host-shell-picker"));
    await user.click(screen.getByRole("menuitem", { name: "None" }));
    await waitFor(() => {
      expect(writes(harness, "DELETE", "/host-a/shell")).toHaveLength(1);
    });
    expect(writes(harness, "PUT", "/host-a/shell")).toHaveLength(0);

    cleanup();
    mocks.saveAndNextProps.length = 0;
    resetTeamPageHarness();
    const empty = await mountEditor({});
    render(
      <HostVariablesTab
        environmentId="env-a"
        hostId="host-a"
        canEdit
        focusKey={null}
      />,
      { wrapper: empty.Wrapper },
    );
    expect(await screen.findByLabelText("Shell path on Alpha")).toHaveProperty(
      "value",
      "",
    );
    const before = empty.cloudRequests.filter(
      (request) => request.method === "PUT" || request.method === "DELETE",
    ).length;
    await user.click(screen.getByTestId("host-shell-picker"));
    await user.click(screen.getByRole("menuitem", { name: "None" }));
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
    expect(
      empty.cloudRequests.filter(
        (request) => request.method === "PUT" || request.method === "DELETE",
      ),
    ).toHaveLength(before);
  });

  it("sends one host-override write when Save is pressed twice before pending renders", async () => {
    const harness = await mountEditor({});
    harness.cloudResponses.set(
      "PUT /api/v3/environments/env-a/host-overrides/host-a/variable",
      () =>
        savedOverride(
          overrideRow({
            hostId: "host-a",
            kind: "variable",
            key: "DB_HOST",
            value: { value: "once" },
            revision: "2",
          }),
        ),
    );
    const user = userEvent.setup();
    render(
      <HostVariablesTab
        environmentId="env-a"
        hostId="host-a"
        canEdit
        focusKey={null}
      />,
      { wrapper: harness.Wrapper },
    );
    const input = await screen.findByLabelText("Value for DB_HOST on Alpha");
    await user.clear(input);
    await user.type(input, "once");
    const save = screen.getByRole("button", { name: "Save" });
    await holdingNotifications(() => {
      act(() => {
        fireEvent.click(save);
        fireEvent.click(save);
      });
      return Promise.resolve();
    });
    await waitFor(() => {
      expect(writes(harness, "PUT", "/host-a/variable")).toHaveLength(1);
    });
    await new Promise((resolve) => {
      setTimeout(resolve, 30);
    });
    expect(writes(harness, "PUT", "/host-a/variable")).toHaveLength(1);
  });

  it("keeps the draft when the read after a save is cancelled, and clears it when the read arrives", async () => {
    let gets = 0;
    let hangSecond = true;
    const harness = await mountEditor({});
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/host-overrides",
      () => {
        gets += 1;
        if (gets > 1 && hangSecond) return new Promise(() => undefined);
        return jsonEnvironmentAnswer({ overrides: [] });
      },
    );
    harness.cloudResponses.set(
      "PUT /api/v3/environments/env-a/host-overrides/host-a/variable",
      () =>
        savedOverride(
          overrideRow({
            hostId: "host-a",
            kind: "variable",
            key: "DB_HOST",
            value: { value: "dirty" },
            revision: "2",
          }),
        ),
    );
    const user = userEvent.setup();
    render(
      <HostVariablesTab
        environmentId="env-a"
        hostId="host-a"
        canEdit
        focusKey={null}
      />,
      { wrapper: harness.Wrapper },
    );
    const input = await screen.findByLabelText("Value for DB_HOST on Alpha");
    await user.clear(input);
    await user.type(input, "dirty");
    await screen.findByTestId("mock-save-and-next");
    const failed = mocks.saveAndNextProps.at(-1)?.save();
    if (failed === undefined) throw new Error("missing save");
    await waitFor(() => {
      expect(gets).toBeGreaterThanOrEqual(2);
    });
    const fetching = harness.queryClient
      .getQueryCache()
      .getAll()
      .find(
        (query) =>
          query.queryKey[0] === "host-overrides" &&
          query.queryKey[2] === "host" &&
          query.state.fetchStatus === "fetching",
      );
    if (fetching === undefined) {
      throw new Error("expected a fetching host-overrides query");
    }
    await fetching.cancel({ revert: true });
    expect(await failed).toBe(false);
    expect(field("Value for DB_HOST on Alpha")).toHaveProperty(
      "value",
      "dirty",
    );

    hangSecond = false;
    const saved = mocks.saveAndNextProps.at(-1)?.save();
    if (saved === undefined) throw new Error("missing save");
    expect(await saved).toBe(true);
    await waitFor(() => {
      expect(field("Value for DB_HOST on Alpha")).toHaveProperty(
        "value",
        "db.internal",
      );
    });
  });

  it("shows OpenCode from a linked plan without dialing an offline host, and hides it while that read is out", async () => {
    let providerListCalls = 0;
    let releasePlans = (): void => {
      throw new Error("plans read was not waiting");
    };
    const linkedPlan = {
      profileId: "plan-opencode",
      harness: "opencode",
      status: "linked" as const,
      linkedBy: { name: "Ada", you: false },
    };
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...providerHandlers(() => []),
      "environment.host.list": () => ({
        hosts: [
          {
            ...reachableHost,
            hostId: "host-offline",
            hostLabel: "Offline Mac",
            reachable: false,
          },
        ],
      }),
      "environment.plans.list": () =>
        new Promise((resolve) => {
          releasePlans = () => resolve({ plans: [linkedPlan] });
        }),
      "environment.secrets.list": () => ({ secrets: [], removed: [] }),
      "providers.list": () => {
        providerListCalls += 1;
        throw new Error("offline host must not be dialed");
      },
      "providers.detectVersion": () => {
        providerListCalls += 1;
        throw new Error("offline host must not be dialed");
      },
      "providers.listModelProviders": () => {
        providerListCalls += 1;
        throw new Error("offline host must not be dialed");
      },
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();
    render(
      <HostProvidersTab
        environmentId="env-a"
        hostId="host-offline"
        canEdit
        providerId="opencode"
        segment="cli"
        focusKey={null}
        onSelect={() => undefined}
      />,
      { wrapper: harness.Wrapper },
    );
    expect(await screen.findByTestId("host-providers-tab")).toBeTruthy();
    await waitFor(() => {
      expect(
        screen.getByTestId("host-provider-menu-trigger").textContent,
      ).toContain("Codex");
    });
    expect(
      screen.queryByTestId("host-provider-segment-model-providers"),
    ).toBeNull();
    expect(providerListCalls).toBe(0);
    releasePlans();
    await waitFor(() => {
      expect(
        screen.getByTestId("host-provider-menu-trigger").textContent,
      ).toContain("OpenCode");
    });
    expect(
      screen.getByTestId("host-provider-segment-model-providers"),
    ).toBeTruthy();
    expect(providerListCalls).toBe(0);
  });

  function templateOverride(value: HostOverrideRow["value"], revision: string) {
    return overrideRow({
      hostId: "host-offline",
      kind: "provider_options",
      key: "claude",
      value,
      revision,
    });
  }

  async function mountOfflineClaude(
    rows: HostOverrideRow[],
    onPut: ((body: Record<string, unknown>) => HostOverrideRow) | null,
  ): Promise<TeamPageHarness> {
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...providerHandlers(() => []),
      "environment.host.list": () => ({
        hosts: [
          {
            ...reachableHost,
            hostId: "host-offline",
            hostLabel: "Offline Mac",
            reachable: false,
          },
        ],
      }),
      "providers.list": () => {
        throw new Error("offline host must not be dialed");
      },
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/host-overrides",
      () => jsonEnvironmentAnswer({ overrides: rows }),
    );
    harness.cloudResponses.set(
      "PUT /api/v3/environments/env-a/host-overrides/host-offline/provider_options",
      (request) => {
        if (onPut === null) return { status: 400, text: "{}" };
        if (!isRecord(request.body)) throw new Error("expected a put body");
        return savedOverride(onPut(request.body));
      },
    );
    render(
      <HostProvidersTab
        environmentId="env-a"
        hostId="host-offline"
        canEdit
        providerId="claude-code"
        segment="cli"
        focusKey={null}
        onSelect={() => undefined}
      />,
      { wrapper: harness.Wrapper },
    );
    return harness;
  }

  it("saves an emptied host session-name template with the key absent, and the field reads empty", async () => {
    const rows = [
      templateOverride(
        { nativeSubagents: true, claudeSessionNameTemplate: "host-{id}" },
        "3",
      ),
    ];
    const user = userEvent.setup();
    const harness = await mountOfflineClaude(rows, (body) => {
      const next = templateOverride(body.value as HostOverrideRow["value"], "4");
      rows[0] = next;
      return next;
    });
    const input = await screen.findByTestId("cloud-claude-session-name-input");
    await waitFor(() => {
      expect(input).toHaveProperty("value", "host-{id}");
    });
    await user.clear(input);
    await user.click(
      within(screen.getByTestId("cloud-claude-session-name-group")).getByRole(
        "button",
        { name: "Save" },
      ),
    );
    await waitFor(() => {
      expect(input).toHaveProperty("value", "");
    });
    const sent = writes(
      harness,
      "PUT",
      "/host-overrides/host-offline/provider_options",
    );
    const body = sent[0]?.body;
    if (!isRecord(body) || !isRecord(body.value)) {
      throw new Error("expected the host options put");
    }
    expect(body.value).toEqual({ nativeSubagents: true });
    expect("claudeSessionNameTemplate" in body.value).toBe(false);
  });

  it("shows the host refusal when clearing the session-name template is refused", async () => {
    const rows = [
      templateOverride(
        { nativeSubagents: true, claudeSessionNameTemplate: "host-{id}" },
        "3",
      ),
    ];
    const user = userEvent.setup();
    const harness = await mountOfflineClaude(rows, null);
    const input = await screen.findByTestId("cloud-claude-session-name-input");
    await waitFor(() => {
      expect(input).toHaveProperty("value", "host-{id}");
    });
    await user.clear(input);
    await user.click(
      within(screen.getByTestId("cloud-claude-session-name-group")).getByRole(
        "button",
        { name: "Save" },
      ),
    );
    expect(
      (
        await within(screen.getByTestId("cloud-provider-options")).findByRole(
          "status",
        )
      ).textContent,
    ).toBe("Couldn't save this host's value.");
    expect(input).toHaveProperty("value", "");
    const sent = writes(
      harness,
      "PUT",
      "/host-overrides/host-offline/provider_options",
    );
    const body = sent[0]?.body;
    if (!isRecord(body) || !isRecord(body.value)) {
      throw new Error("expected the host options put");
    }
    expect("claudeSessionNameTemplate" in body.value).toBe(false);
  });
});

import "../../../../../../__tests__/test-browser-apis";
import { notifyManager } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ReactNode } from "react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { environmentConfigurationItemPutRequestSchema } from "@traycer/protocol/host/environment/configuration-contracts";
import { HOST_LIST_ITEM_GOLDEN_FIXTURE } from "@traycer/protocol/host/__fixtures__/host-status-golden-fixture";
import type { HostOverrideRow } from "@traycer-clients/shared/environment/host-overrides";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import { CloudProviderOptionsGroups } from "@/components/settings/environment/cloud-provider-options-groups";
import {
  DiffersOnLink,
  SetForOneHostButton,
} from "@/components/settings/environment/environment-host-controls";
import {
  connectorDifferencesByServer,
  firstByHostId,
  useEnvironmentOverrideHosts,
} from "@/components/settings/environment/environment-host-controls-model";
import { EnvironmentProviderSource } from "@/components/settings/environment/environment-provider-source";
import { useEnvironmentPickerModel } from "@/components/settings/environment/use-environment-picker-model";
import { useHostsRunningConfiguration } from "@/components/settings/environment/use-hosts-running-configuration";
import {
  useHostScopeFor,
  WINDOW_HOST_SELECTION,
} from "@/components/settings/host-scope/use-host-scope";
import { buildHostsPageRows } from "@/components/settings/hosts/hosts-page-model";
import { HostProvidersTab } from "@/components/settings/hosts/tabs/host-providers-tab";
import { HostVariablesTab } from "@/components/settings/hosts/tabs/host-variables-tab";
import { HostCliSegment } from "@/components/settings/hosts/tabs/providers/host-cli-segment";
import { HostEnvSegment } from "@/components/settings/hosts/tabs/providers/host-env-segment";
import type { HostLiveReadiness } from "@/components/settings/hosts/tabs/providers/use-host-live-readiness";
import { environmentCloudQuery } from "@/hooks/environment/use-environment-cloud";
import { useConfigurationHostListQuery } from "@/hooks/environment/use-configuration-host-list-query";
import { followMovedComputer } from "@/components/settings/move/one-plan/follow-moved-computer";
import { ShellSettingsPanel } from "@/components/settings/panels/shell-settings-panel";
import { holdingNotifications } from "@/components/settings/secrets/__tests__/secret-row-test-support";
import { isRecord } from "@/lib/editor/prosemirror-json";
import {
  hostOverrideMutationKeys,
  hostOverrideQueryKeys,
} from "@/lib/query-keys/host-override-keys";
import {
  useHostsPageStore,
  type openHostPage as openHostPageFn,
} from "@/stores/settings/hosts-page-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import type { OpenSettingsModalOpts } from "@/stores/tabs/use-system-tab-modal";
import { jsonEnvironmentAnswer } from "../../../../../../__tests__/create-fake-runner-host";
import { reachableHost } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import {
  admitCurrentUserToTeamWindow,
  configurationItem,
  mountSignedInTeamPage,
  personalPoolSource,
  poolSource,
  requireTeamEnvironmentAuthnBinding,
  requireTeamHostClient,
  resetTeamPageHarness,
  TEAM_TEST_VIEWER,
  teamPageSignedIn,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  handlers as providerHandlers,
  railButton,
} from "@/components/settings/environment/__tests__/team-providers-test-support";

type CapturedHostPageTarget = Parameters<typeof openHostPageFn>[0];

interface CapturedSaveAndNextProps {
  readonly hasField: () => boolean;
  readonly disabled: boolean;
  readonly save: () => Promise<boolean>;
}

const mocks = vi.hoisted(
  (): {
    openHostCalls: CapturedHostPageTarget[];
    saveAndNextProps: CapturedSaveAndNextProps[];
    forwardOpenHostToReal: boolean;
  } => ({
    openHostCalls: [],
    saveAndNextProps: [],
    forwardOpenHostToReal: false,
  }),
);

vi.mock("@/stores/settings/hosts-page-store", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/stores/settings/hosts-page-store")>();
  return {
    ...actual,
    openHostPage: (target: CapturedHostPageTarget) => {
      mocks.openHostCalls.push(target);
      if (mocks.forwardOpenHostToReal) {
        actual.openHostPage(target);
      }
    },
  };
});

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
  mocks.forwardOpenHostToReal = false;
  useHostsPageStore.getState().reset();
  useSettingsHostScopeStore.getState().reset();
  useSettingsEnvironmentPickStore.setState({
    pick: null,
    acts: 0,
    confirmedMove: null,
    pendingMoves: [],
    moveActs: new Map(),
  });
  resetTeamPageHarness();
});

const OFFLINE_READINESS: HostLiveReadiness = {
  liveReadable: false,
  client: null,
  isSandbox: false,
  sandboxState: null,
  offlineNote: "Host is offline. Live host settings load when online.",
};

function PersonalHostsPageRowsProbe(): ReactNode {
  const globalScope = useHostScopeFor(WINDOW_HOST_SELECTION);
  const pickerModel = useEnvironmentPickerModel(globalScope);
  const membership = useHostsRunningConfiguration({ kind: "personal" }, true);
  const hostList = useConfigurationHostListQuery({
    environmentId: "env-personal",
    enabled: true,
    poll: false,
  });
  const { envHosts, stillLocalHosts } = buildHostsPageRows({
    isTeamEnvironment: false,
    envRecords: hostList.data?.hosts ?? [],
    fallbackMembers: membership.hosts,
    stillLocalRows: pickerModel.picker.localRows,
    scopeHosts: globalScope.hosts,
    listedSandboxes: null,
    summaryByHostId: null,
  });
  return (
    <div data-testid="hosts-page-rows-probe">
      {envHosts.map((row) => (
        <span key={row.hostId} data-testid={`hosts-row-${row.hostId}`}>
          {row.displayLabel}
        </span>
      ))}
      {stillLocalHosts.map((row) => (
        <span key={row.hostId} data-testid={`still-local-row-${row.hostId}`}>
          {row.displayLabel}
        </span>
      ))}
    </div>
  );
}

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
  vi.spyOn(harness.auth, "fetchRegisteredHosts").mockResolvedValue({
    hosts: [
      {
        ...HOST_LIST_ITEM_GOLDEN_FIXTURE,
        hostId: "host-a",
        displayName: "Alpha",
      },
      {
        ...HOST_LIST_ITEM_GOLDEN_FIXTURE,
        hostId: "host-b",
        displayName: "Beta",
      },
    ],
  });
  await teamPageSignedIn();
  admitCurrentUserToTeamWindow();
  harness.cloudResponses.set(
    "GET /api/v3/environments/env-a/host-overrides",
    () => jsonEnvironmentAnswer({ overrides: [] }),
  );
  return harness;
}

async function waitForSavedWrite(
  harness: TeamPageHarness,
  method: "PUT" | "DELETE",
): Promise<void> {
  const mutationKey =
    method === "PUT"
      ? hostOverrideMutationKeys.put()
      : hostOverrideMutationKeys.delete();
  await waitFor(() => {
    const write = harness.queryClient.getMutationCache().find({ mutationKey });
    expect(write?.state.data).toMatchObject({ outcome: "saved" });
  });
  await act(async () => {
    await new Promise<void>((resolve) => notifyManager.schedule(resolve));
  });
}

function hangPut(
  harness: TeamPageHarness,
  suffix: string,
): {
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
    await waitForSavedWrite(harness, "PUT");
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
    await waitForSavedWrite(harness, "PUT");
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
    await waitForSavedWrite(harness, "PUT");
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
    await user.click(screen.getByTestId("cloud-provider-timeout-same-for-all"));
    await waitFor(() => {
      expect(puts.length).toBeGreaterThanOrEqual(1);
    });
    expect("catalogProbeTimeoutSeconds" in optionPutValue(puts[0])).toBe(false);

    rerender(
      <CloudProviderOptionsGroups
        environmentId="env-a"
        providerId="claude-code"
        items={[optionsItem(null)]}
        canEdit
        mode={mode}
      />,
    );
    await user.click(screen.getByTestId("cloud-provider-timeout-same-for-all"));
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
    await waitFor(() => {
      expect(screen.getByLabelText("Shell path on Alpha")).toHaveProperty(
        "value",
        "/bin/zsh",
      );
    });
    await user.click(screen.getByTestId("host-shell-picker"));
    await user.click(screen.getByRole("menuitem", { name: "None" }));
    await waitForSavedWrite(harness, "DELETE");
    expect(writes(harness, "DELETE", "/host-a/shell")).toHaveLength(1);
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
    const picker = screen.getByTestId("host-shell-picker");
    await waitFor(() => expect(picker).toHaveProperty("disabled", false));
    await user.click(picker);
    const none = screen.getByRole("menuitem", { name: "None" });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      fireEvent.click(none);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });
    } finally {
      vi.useRealTimers();
    }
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
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await holdingNotifications(() => {
        act(() => {
          fireEvent.click(save);
          fireEvent.click(save);
        });
        return Promise.resolve();
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30);
      });
    } finally {
      vi.useRealTimers();
    }
    await waitForSavedWrite(harness, "PUT");
    expect(writes(harness, "PUT", "/host-a/variable")).toHaveLength(1);
  });

  it.each([
    { laterDraft: false, expectedRevision: "2" },
    { laterDraft: true, expectedRevision: null },
  ])(
    "keeps the submitted revision after a cancelled refresh only for the same draft (later draft: $laterDraft)",
    async ({ laterDraft, expectedRevision }) => {
      let committed: HostOverrideRow | null = null;
      let blockRefresh = true;
      const harness = await mountEditor({});
      harness.cloudResponses.set(
        "GET /api/v3/environments/env-a/host-overrides",
        () => {
          if (committed !== null && blockRefresh) {
            return new Promise(() => undefined);
          }
          return jsonEnvironmentAnswer({
            overrides: committed === null ? [] : [committed],
          });
        },
      );
      harness.cloudResponses.set(
        "PUT /api/v3/environments/env-a/host-overrides/host-a/variable",
        ({ body }) => {
          if (
            !isRecord(body) ||
            !isRecord(body.value) ||
            typeof body.value.value !== "string"
          ) {
            throw new Error("expected a variable write");
          }
          if (body.revision !== (committed?.revision ?? null)) {
            return {
              status: 409,
              text: JSON.stringify({
                code: "revision_conflict",
                current: committed,
              }),
            };
          }
          committed = overrideRow({
            hostId: "host-a",
            kind: "variable",
            key: "DB_HOST",
            value: { value: body.value.value },
            revision: committed === null ? "2" : "3",
          });
          return savedOverride(committed);
        },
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
      const submit = (): Promise<boolean> => {
        const press = mocks.saveAndNextProps.at(-1);
        if (press === undefined || press.disabled)
          throw new Error("missing save");
        return press.save();
      };
      const failed = submit();
      // Change the draft in the same turn, before pending disables the field.
      if (laterDraft) fireEvent.change(input, { target: { value: "newer" } });
      const queryKey = hostOverrideQueryKeys.host(
        "env-a",
        "host-a",
        TEAM_TEST_VIEWER,
      );
      await waitFor(() => {
        expect(committed).toMatchObject({ revision: "2" });
        expect(harness.queryClient.isFetching({ queryKey })).toBe(1);
      });
      await harness.queryClient.cancelQueries({ queryKey }, { revert: true });
      await act(async () => {
        expect(await failed).toBe(false);
      });
      await waitFor(() => expect(input).toHaveProperty("disabled", false));
      expect(input).toHaveProperty("value", laterDraft ? "newer" : "dirty");

      blockRefresh = false;
      await act(async () => {
        expect(await submit()).toBe(!laterDraft);
      });
      const puts = writes(harness, "PUT", "/host-a/variable");
      expect(puts).toHaveLength(2);
      expect(puts[1].body).toMatchObject({ revision: expectedRevision });
      expect(committed).toMatchObject({
        revision: laterDraft ? "2" : "3",
        value: { value: "dirty" },
      });
      if (laterDraft) {
        expect(
          await screen.findByText(/Changed by another member/),
        ).toBeTruthy();
        expect(input).toHaveProperty("value", "newer");
      } else {
        await waitFor(() => {
          expect(screen.queryByTestId("mock-save-and-next")).toBeNull();
        });
        expect(input).toHaveProperty("value", "dirty");
      }
    },
  );

  it("lands on each filtered host's own connector provider and retires the target when widened", async () => {
    const harness = await mountEditor({});
    const { result } = renderHook(useEnvironmentOverrideHosts, {
      wrapper: harness.Wrapper,
    });
    await waitFor(() => expect(result.current).toHaveLength(2));
    const members = firstByHostId(result.current);
    const differences = connectorDifferencesByServer(
      [
        { hostId: "former", keys: ["claude:docs"] },
        { hostId: "host-a", keys: ["claude:docs"] },
        { hostId: "host-b", keys: ["claude:other", "codex:docs"] },
      ].map(({ hostId, keys }) => ({
        hostId,
        overrideRevision: "1",
        entries: keys.map((key) => ({
          kind: "mcp_server_toggle" as const,
          key,
          effectiveEnvOs: null,
        })),
      })),
      members,
    );
    const targets = differences.get("docs");
    if (targets === undefined) throw new Error("missing connector targets");
    const returnTo = {
      section: "mcp-servers" as const,
      label: "Connectors",
      providerId: null,
    };
    mocks.forwardOpenHostToReal = true;
    render(
      <DiffersOnLink
        hosts={members}
        diffingHostIds={[...targets.keys()]}
        filteredProviderTargets={targets}
        tab="providers"
        providerId={null}
        segment="connectors"
        focusKey="docs"
        returnTo={returnTo}
        hostFilterLabel="Docs"
        className={undefined}
      />,
      { wrapper: harness.Wrapper },
    );
    const user = userEvent.setup();
    await user.click(
      screen.getByRole("button", { name: /Differs on 2 hosts/ }),
    );
    const read = useHostsPageStore.getState;
    expect(read()).toMatchObject({
      hostFilter: ["host-a", "host-b"],
      providerId: "claude-code",
    });
    read().noteDetailHost("host-b");
    expect(read()).toMatchObject({
      providerId: "codex",
      segment: "connectors",
      focusKey: "docs",
      returnTo,
    });
    read().toggleDiffers();
    read().noteDetailHost("host-a");
    expect(read()).toMatchObject({
      hostFilter: null,
      providerId: null,
      focusKey: null,
      returnTo,
    });
  });

  it("uses each host's own skill and provider after See all", async () => {
    const hosts = Array.from({ length: 6 }, (_, i) =>
      namedHost(`worker-${i}`, `Worker ${i}`),
    );
    const harness = await mountEditor({
      "environment.host.list": () => ({ hosts }),
    });
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/host-overrides/summary",
      () =>
        jsonEnvironmentAnswer({
          hosts: hosts.map(({ hostId }, index) => ({
            hostId,
            overrideRevision: "1",
            entries: [
              {
                kind: "skill_provider_toggle",
                key:
                  index === 0 ? "claude:builtin:review" : "codex:builtin:ship",
                effectiveEnvOs: null,
              },
            ],
          })),
        }),
    );
    mocks.forwardOpenHostToReal = true;
    const user = userEvent.setup();
    render(
      <SetForOneHostButton
        tab="providers"
        providerId={null}
        segment="skills"
        focusKey={null}
        returnTo={{ section: "skills", label: "Skills", providerId: null }}
        scope={{
          kinds: ["skill_provider_toggle", "host_skill"],
          exactKey: null,
          keyPrefix: null,
          keys: null,
          envOs: null,
        }}
        hostFilterLabel="Skills"
        providerOff={false}
        providerDisplayName={null}
        selectedOs="any"
      />,
      { wrapper: harness.Wrapper },
    );
    await user.click(await screen.findByTestId("set-for-one-host-button"));
    await user.click(
      await screen.findByRole("menuitem", { name: "See all 6" }),
    );
    const read = useHostsPageStore.getState;
    expect(read()).toMatchObject({
      providerId: "claude-code",
      focusKey: "review",
    });
    read().noteDetailHost("worker-5");
    expect(read()).toMatchObject({ providerId: "codex", focusKey: "ship" });
    read().noteDetailHost("outside");
    expect(read()).toMatchObject({ providerId: null, focusKey: null });
  });

  it("selects the ninth host from the grouped picker by keyboard alone", async () => {
    const hosts = Array.from({ length: 9 }, (_, i) =>
      namedHost(`host-${i + 1}`, `Builder ${i + 1}`),
    );
    const harness = await mountEditor({
      "environment.host.list": () => ({ hosts }),
    });
    const user = userEvent.setup();
    mocks.forwardOpenHostToReal = true;
    render(<ShellSettingsPanel />, { wrapper: harness.Wrapper });

    const trigger = await screen.findByTestId("set-for-one-host-button");
    trigger.focus();
    await user.keyboard("{Enter}");
    const input = await screen.findByLabelText("Find a host");
    await waitFor(() => expect(document.activeElement).toBe(input));
    expect(screen.queryByRole("menuitem", { name: /Builder 9/ })).toBeNull();
    await user.keyboard("Builder 9{ArrowDown}");
    const result = screen.getByRole("menuitem", { name: /Builder 9/ });
    expect(document.activeElement).toBe(result);
    await user.keyboard("{ArrowUp}");
    expect(document.activeElement).toBe(input);
    await user.keyboard("{ArrowDown}{Enter}");
    expect(mocks.openHostCalls).toHaveLength(1);
    expect(mocks.openHostCalls[0]).toMatchObject({
      hostId: "host-9",
      tab: "variables",
      hostFilter: null,
      confirmedPlacement: {
        configuration: { kind: "team", environmentId: "env-a" },
      },
    });
    expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
  });

  const plansKey = environmentCloudQuery(
    "environment.plans.list",
    { environmentId: "env-a" },
    TEAM_TEST_VIEWER,
    ["host-providers-standing"],
  ).queryKey;

  function holdLinkedOpenCodePlan() {
    const held = Promise.withResolvers<void>();
    const release = () => held.resolve();
    onTestFinished(release);
    const answer = held.promise.then(() => ({
      plans: [
        {
          profileId: "plan-opencode",
          harness: "opencode",
          status: "linked" as const,
          linkedBy: { name: "Ada", you: false },
        },
      ],
    }));
    return { answer, release };
  }

  it.each(["cold", "invalidated cache"])(
    "shows OpenCode from a linked plan without dialing an offline host, and hides it while that read is out (%s)",
    async (cache) => {
      let providerListCalls = 0;
      const plans = holdLinkedOpenCodePlan();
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
        "environment.plans.list": () => plans.answer,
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
      if (cache === "invalidated cache") {
        harness.queryClient.setQueryData(plansKey, []);
        await harness.queryClient.invalidateQueries({
          queryKey: plansKey,
          refetchType: "none",
        });
      }
      const tab = (providerId: ProviderId) => (
        <HostProvidersTab
          environmentId="env-a"
          hostId="host-offline"
          canEdit
          providerId={providerId}
          segment="cli"
          focusKey={null}
          onSelect={() => undefined}
        />
      );
      const { rerender } = render(tab("opencode"), {
        wrapper: harness.Wrapper,
      });
      expect(
        (await screen.findByTestId("host-provider-menu-trigger")).textContent,
      ).toContain("Choose provider");
      expect(harness.queryClient.getQueryState(plansKey)).toMatchObject({
        status: cache === "cold" ? "pending" : "success",
        data: cache === "cold" ? undefined : [],
        fetchStatus: "fetching",
      });
      expect(screen.getByText("Loading providers…")).toBeTruthy();
      expect(screen.queryByRole("tabpanel")).toBeNull();

      rerender(tab("codex"));
      expect(screen.getByRole("tabpanel", { name: "CLI & Args" })).toBeTruthy();
      rerender(tab("opencode"));
      expect(screen.queryByRole("tabpanel")).toBeNull();
      expect(providerListCalls).toBe(0);
      plans.release();
      await waitFor(() => {
        expect(
          screen.getByTestId("host-provider-menu-trigger").textContent,
        ).toContain("OpenCode");
      });
      expect(
        screen.getByTestId("host-provider-segment-model-providers"),
      ).toBeTruthy();
      expect(providerListCalls).toBe(0);
    },
  );

  it("keeps an established fallback CLI editor mounted during a later plan refresh", async () => {
    const refresh = holdLinkedOpenCodePlan();
    const onSelect = vi.fn();
    let holdPlans = false;
    const harness = await mountEditor({
      "environment.plans.list": () =>
        holdPlans ? refresh.answer : { plans: [] },
    });
    render(
      <HostProvidersTab
        environmentId="env-a"
        hostId="host-a"
        canEdit
        providerId="opencode"
        segment="cli"
        focusKey={null}
        onSelect={onSelect}
      />,
      { wrapper: harness.Wrapper },
    );
    const panel = await screen.findByRole("tabpanel", { name: "CLI & Args" });
    const user = userEvent.setup();
    await user.click(
      within(panel).getByRole("button", { name: "Add custom path" }),
    );
    const draft = within(panel).getByLabelText("Custom path");
    await user.type(draft, "/draft");

    holdPlans = true;
    const refetch = harness.queryClient.invalidateQueries({
      queryKey: plansKey,
    });
    await act(async () => {
      await new Promise<void>((resolve) => notifyManager.schedule(resolve));
    });
    expect(harness.queryClient.isFetching({ queryKey: plansKey })).toBe(1);
    expect(screen.getByLabelText("Custom path")).toBe(draft);
    await act(async () => {
      refresh.release();
      await refetch;
      await new Promise<void>((resolve) => notifyManager.schedule(resolve));
    });
    expect(screen.getByLabelText("Custom path")).toBe(draft);
    expect(draft).toHaveProperty("value", "/draft");

    // The requested ID is already OpenCode, so this press leaves props unchanged.
    const picker = screen.getByTestId("host-provider-menu-trigger");
    await user.click(picker);
    await user.click(screen.getByRole("menuitem", { name: /^OpenCode/ }));
    expect(onSelect).toHaveBeenCalledWith("opencode", "cli");
    expect(
      await screen.findByRole("tab", { name: "Model Providers" }),
    ).toBeTruthy();
    expect(
      screen.getByTestId("host-provider-menu-trigger").textContent,
    ).toContain("OpenCode");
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

  it("clears an explicit host template but cannot save or advance past an empty inherited template", async () => {
    const harness = await mountEditor({});
    const user = userEvent.setup();
    const items = [
      configurationItem({
        kind: "provider_options",
        key: "claude",
        value: { claudeSessionNameTemplate: "Review {task}" },
      }),
    ];
    const options = (row: HostOverrideRow) => (
      <CloudProviderOptionsGroups
        environmentId="env-a"
        providerId="claude-code"
        items={items}
        canEdit
        mode={{
          kind: "host",
          hostId: row.hostId,
          hostDisplayName: "Offline Mac",
          environmentName: "Acme",
          overrideRow: row,
        }}
      />
    );
    const initial = templateOverride(
      { nativeMemory: false, claudeSessionNameTemplate: "Local {task}" },
      "3",
    );
    const view = render(options(initial), { wrapper: harness.Wrapper });
    const put = hangPut(harness, "host-offline/provider_options");
    const input = screen.getByLabelText("Session name template");
    const group = within(screen.getByTestId("cloud-claude-session-name-group"));
    await user.clear(input);
    const save = group.getByRole("button", { name: "Save" });
    expect(group.getByRole("button", { name: "Save and next" })).toBeTruthy();
    await user.click(save);
    await waitFor(() =>
      expect(writes(harness, "PUT", "/provider_options")).toHaveLength(1),
    );
    expect(save.getAttribute("aria-busy")).toBe("true");
    expect(save.querySelector('[aria-hidden="true"]')).not.toBeNull();
    expect(save).toHaveProperty("disabled", true);
    expect(writes(harness, "PUT", "/provider_options")[0].body).toEqual({
      key: "claude",
      revision: "3",
      value: { nativeMemory: false },
    });
    const updated = templateOverride({ nativeMemory: false }, "4");
    put.release(updated);
    await waitForSavedWrite(harness, "PUT");
    view.rerender(options(updated));
    await waitFor(() => expect(input).toHaveProperty("value", "Review {task}"));
    await user.clear(input);
    expect(group.queryByRole("button", { name: /Save/ })).toBeNull();
    expect(group.getByText(/inherits the environment’s template/)).toBeTruthy();
    await user.type(input, "  ");
    expect(group.queryByRole("button", { name: /Save/ })).toBeNull();
    await user.type(input, "Different");
    expect(group.getByRole("button", { name: "Save" })).toBeTruthy();
    expect(group.getByRole("button", { name: "Save and next" })).toBeTruthy();
  });

  it("shows progress only on the provider option reset that started the write", async () => {
    const rows = [
      templateOverride(
        { nativeMemory: false, claudeSessionNameTemplate: "Local {task}" },
        "3",
      ),
    ];
    const harness = await mountOfflineClaude(rows, null);
    const put = hangPut(harness, "host-offline/provider_options");
    const user = userEvent.setup();
    const input = await screen.findByDisplayValue("Local {task}");
    await user.type(input, " draft");
    const card = screen.getByTestId("cloud-claude-session-name-group");
    const frame = card.closest("[data-host-override-row]");
    if (!(frame instanceof HTMLElement)) throw new Error("Missing reset");
    const reset = within(frame).getByRole("button", {
      name: "Use Acme's value",
    });
    const save = within(card).getByRole("button", { name: "Save" });
    await user.click(reset);
    await waitFor(() =>
      expect(writes(harness, "PUT", "/provider_options")).toHaveLength(1),
    );
    expect(reset.getAttribute("aria-busy")).toBe("true");
    expect(reset.querySelector('[aria-hidden="true"]')).not.toBeNull();
    expect(reset).toHaveProperty("disabled", true);
    expect(save.getAttribute("aria-busy")).toBe("false");
    expect(save).toHaveProperty("disabled", true);
    const updated = templateOverride({ nativeMemory: false }, "4");
    rows[0] = updated;
    put.release(updated);
    await waitForSavedWrite(harness, "PUT");
    await waitFor(() => expect(input).toHaveProperty("value", ""));
  });

  it("focuses the read-only command reviewer group on a viewer's Differs arrival", async () => {
    const harness = mountSignedInTeamPage(poolSource("viewer"), {
      ...providerHandlers(() => []),
      "environment.host.list": () => ({ hosts: [reachableHost] }),
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();
    render(
      <HostProvidersTab
        environmentId="env-a"
        hostId={reachableHost.hostId}
        canEdit={false}
        providerId="claude-code"
        segment="permissions"
        focusKey="provider_auto_judge"
        onSelect={() => undefined}
      />,
      { wrapper: harness.Wrapper },
    );
    const name = "Who reviews Claude Code's commands";
    const group = await screen.findByRole("group", { name });
    expect(within(group).getByRole("combobox", { name })).toHaveProperty(
      "disabled",
      true,
    );
    await waitFor(() => expect(document.activeElement).toBe(group));
  });

  it.each(["Save", "Save and next", "preset"])(
    "marks only the typed Shell Save busy when using %s",
    async (action) => {
      const harness = await mountEditor({});
      const put = hangPut(harness, "host-a/shell");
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
      const input = await screen.findByLabelText("Shell path on Alpha");
      await waitFor(() => expect(input).toHaveProperty("disabled", false));
      await user.type(input, "/bin/fish");
      const card = within(screen.getByTestId("host-shell-card"));
      const save = card.getByRole("button", { name: "Save" });
      if (action === "preset") {
        await user.click(card.getByTestId("host-shell-picker"));
        await user.click(await screen.findByRole("menuitem", { name: "bash" }));
      } else {
        await user.click(card.getByRole("button", { name: action }));
      }
      await waitFor(() =>
        expect(writes(harness, "PUT", "/host-a/shell")).toHaveLength(1),
      );
      expect(save).toHaveProperty("disabled", true);
      expect(save.getAttribute("aria-busy")).toBe(String(action === "Save"));
      expect(save.querySelector('[aria-hidden="true"]') !== null).toBe(
        action === "Save",
      );
      const path = action === "preset" ? "/bin/bash" : "/bin/fish";
      const saved = overrideRow({
        hostId: "host-a",
        kind: "shell",
        key: "shell",
        value: { path, args: [] },
        revision: "1",
      });
      harness.cloudResponses.set(
        "GET /api/v3/environments/env-a/host-overrides",
        () => jsonEnvironmentAnswer({ overrides: [saved] }),
      );
      put.release(saved);
      await waitForSavedWrite(harness, "PUT");
      await waitFor(() => expect(input).toHaveProperty("disabled", false));
      expect(input).toHaveProperty("value", path);
    },
  );

  it("saves an emptied host session-name template with the key absent, and the field reads empty", async () => {
    const rows = [
      templateOverride(
        { nativeSubagents: true, claudeSessionNameTemplate: "host-{id}" },
        "3",
      ),
    ];
    const user = userEvent.setup();
    const harness = await mountOfflineClaude(rows, (body) => {
      const next = templateOverride(
        body.value as HostOverrideRow["value"],
        "4",
      );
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

  it("E17 + P18 + live walker: disambiguates colliding-prefix host IDs, shows concise field summaries without values, and places offline hosts directly without pendingHostId", async () => {
    const dupA = "00000000-0000-4000-8000-000000000101";
    const dupB = "00000000-0000-4000-8000-000000000202";
    const dupC = "00000000-0000-4000-8000-000000000203";
    const hosts = [
      {
        ...reachableHost,
        hostId: dupA,
        hostLabel: "bot-connectors-runner-74",
        reachable: true,
      },
      {
        ...reachableHost,
        hostId: dupB,
        hostLabel: "bot-connectors-runner-74",
        reachable: true,
      },
      {
        ...reachableHost,
        hostId: dupC,
        hostLabel: "bot-connectors-runner-74",
        reachable: false,
      },
      // Duplicate entry in host.list must be deduplicated before buildShortHostIds
      {
        ...reachableHost,
        hostId: dupB,
        hostLabel: "bot-connectors-runner-74",
        reachable: true,
      },
      {
        ...reachableHost,
        hostId: "2d18aaaa-0000-4000-8000-000000000999",
        hostLabel: "Studio",
        reachable: false,
      },
      ...Array.from({ length: 5 }, (_, index) => ({
        ...reachableHost,
        hostId: `9999000${index}-0000-4000-8000-00000000000${index}`,
        hostLabel: `Extra host ${index}`,
        reachable: true,
      })),
    ];

    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...providerHandlers(() => [
        configurationItem({
          kind: "variable",
          key: "NODE_ENV",
          os: "any",
          value: { value: "production" },
          revision: 1,
        }),
        configurationItem({
          kind: "provider_enabled",
          key: "codex",
          value: { enabled: true },
          revision: 2,
        }),
      ]),
      "environment.host.list": () => ({ hosts }),
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/host-overrides",
      () =>
        jsonEnvironmentAnswer({
          overrides: [
            overrideRow({
              hostId: dupB,
              kind: "variable",
              key: "NODE_ENV",
              value: { value: "secret-staging-value-never-shown" },
              revision: "2",
            }),
            overrideRow({
              hostId: dupB,
              kind: "host_variable",
              key: "EXTRA_HOST_ONLY",
              value: { value: "host-secret-never-shown" },
              revision: "3",
            }),
          ],
        }),
    );
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/host-overrides/summary",
      () =>
        jsonEnvironmentAnswer({
          hosts: [
            {
              hostId: dupA,
              overrideRevision: "1",
              entries: [
                {
                  kind: "cli_path",
                  key: "codex",
                  effectiveEnvOs: null,
                },
              ],
            },
            {
              hostId: dupB,
              overrideRevision: "3",
              entries: [
                {
                  kind: "variable",
                  key: "NODE_ENV",
                  effectiveEnvOs: "any",
                },
                {
                  kind: "host_variable",
                  key: "EXTRA_HOST_ONLY",
                  effectiveEnvOs: null,
                },
                {
                  kind: "shell",
                  key: "shell",
                  effectiveEnvOs: "any",
                },
              ],
            },
          ],
        }),
    );

    // P18: HostVariablesTab row markers show distinct tail short IDs ("bot-connectors-runner-74 · 0202 only"), never "(00000000)".
    const user = userEvent.setup();
    render(
      <HostVariablesTab
        environmentId="env-a"
        hostId={dupB}
        canEdit
        focusKey={null}
      />,
      { wrapper: harness.Wrapper },
    );
    expect(
      await screen.findByLabelText(
        "Value for NODE_ENV on bot-connectors-runner-74 · 0202",
      ),
    ).toBeTruthy();
    expect(
      screen.getAllByText("bot-connectors-runner-74 · 0202 only").length,
    ).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText(/\(00000000\)/)).toBeNull();

    // E17 on Variables & shells: row link disambiguates 0202; picker preview + search show field summaries (never values) and short ID outside truncated name.
    cleanup();
    render(<ShellSettingsPanel />, { wrapper: harness.Wrapper });
    const varDiffLinks = await screen.findAllByTestId("differs-on-link");
    expect(varDiffLinks).toHaveLength(2);
    expect(varDiffLinks[0]?.textContent).toContain(
      "Differs on bot-connectors-runner-74 · 0202",
    );

    await user.click(screen.getByTestId("set-for-one-host-button"));
    const dupBMenus = await within(document.body).findAllByRole("menuitem", {
      name: /0202/,
    });
    expect(dupBMenus).toHaveLength(1);
    const dupBMenu = dupBMenus[0];
    expect(dupBMenu.textContent).toContain("NODE_ENV, EXTRA_HOST_ONLY, Shell");
    expect(dupBMenu.textContent).not.toContain(
      "secret-staging-value-never-shown",
    );
    expect(dupBMenu.textContent).not.toContain("host-secret-never-shown");
    const truncatedSpan = dupBMenu.querySelector(".truncate");
    if (truncatedSpan === null) throw new Error("expected truncated name span");
    expect(truncatedSpan.textContent).toBe("bot-connectors-runner-74");

    // Search by displayed short ID ("0202" and "2d18") keeps field summaries on differing search hits.
    const searchInput = within(document.body).getByLabelText("Find a host");
    await user.type(searchInput, "0202");
    const searched0202 = await within(document.body).findByRole("menuitem", {
      name: /0202/,
    });
    expect(searched0202.textContent).toContain("NODE_ENV, EXTRA_HOST_ONLY");
    expect(
      within(document.body).queryByRole("menuitem", { name: /0101/ }),
    ).toBeNull();
    expect(
      within(document.body).queryByRole("menuitem", { name: /0203/ }),
    ).toBeNull();

    await user.clear(searchInput);
    await user.type(searchInput, "0203");
    expect(
      await within(document.body).findByRole("menuitem", { name: /0203/ }),
    ).toBeTruthy();

    await user.clear(searchInput);
    await user.type(searchInput, "2d18");
    expect(
      await within(document.body).findByRole("menuitem", { name: /Studio/ }),
    ).toBeTruthy();
    await user.keyboard("{Escape}");

    // E17 + live walker on Providers -> Codex -> CLI & Args: shows "CLI path" summary and places offline Studio directly via confirmedPlacement (pendingHostId stays null).
    cleanup();
    mocks.openHostCalls.length = 0;
    mocks.forwardOpenHostToReal = true;
    const openedSettingsCalls: OpenSettingsModalOpts[] = [];
    setSystemTabModalApi({
      active: null,
      openSettings: (options) => {
        openedSettingsCalls.push(options);
      },
      openHistory: () => undefined,
      close: () => undefined,
      setSection: () => undefined,
      isOverlayActive: () => false,
    });
    try {
      render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
      await waitFor(() => {
        expect(railButton("Codex")).toBeTruthy();
      });
      await user.click(railButton("Codex"));
      await user.click(screen.getByRole("tab", { name: "CLI & Args" }));
      await user.click(await screen.findByTestId("set-for-one-host-button"));

      const dupACliItem = await within(document.body).findByRole("menuitem", {
        name: /0101/,
      });
      expect(dupACliItem.textContent).toContain("CLI path");

      const studioSearch = within(document.body).getByLabelText("Find a host");
      await user.type(studioSearch, "Studio");
      const studioItem = await within(document.body).findByRole("menuitem", {
        name: /Studio/,
      });
      const priorMoveAct = useSettingsEnvironmentPickStore
        .getState()
        .startMove("host-moving-a");
      await user.click(studioItem);

      expect(mocks.openHostCalls[0]).toMatchObject({
        hostId: "2d18aaaa-0000-4000-8000-000000000999",
        tab: "providers",
        providerId: "codex",
        segment: "cli",
        confirmedPlacement: {
          configuration: { kind: "team", environmentId: "env-a" },
          hostName: "Studio",
        },
      });
      // A late move answer from an earlier act cannot overwrite Studio's Providers view with Moving A's Overview.
      followMovedComputer({
        hostId: "host-moving-a",
        hostName: "Moving A",
        destination: { kind: "team" },
        targetEnvironmentId: "env-a",
        act: priorMoveAct,
        commitGeneration: 1,
      });
      expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
      expect(useHostsPageStore.getState().tab).toBe("providers");
      expect(
        useSettingsHostScopeStore.getState().hostByEnvironment["team:env-a"],
      ).toEqual({
        hostId: "2d18aaaa-0000-4000-8000-000000000999",
        name: "Studio",
      });
      expect(openedSettingsCalls).toHaveLength(1);
      expect(openedSettingsCalls[0]?.hostId).toBeNull();

      // Clicking DiffersOnLink also advances acts so a prior move cannot follow over it, while pendingHostId stays null.
      cleanup();
      mocks.openHostCalls.length = 0;
      openedSettingsCalls.length = 0;
      render(<ShellSettingsPanel />, { wrapper: harness.Wrapper });
      const diffLinks = await screen.findAllByTestId("differs-on-link");
      const priorMoveBeforeDiff = useSettingsEnvironmentPickStore
        .getState()
        .startMove("host-moving-b");
      await user.click(diffLinks[0]);
      followMovedComputer({
        hostId: "host-moving-b",
        hostName: "Moving B",
        destination: { kind: "team" },
        targetEnvironmentId: "env-a",
        act: priorMoveBeforeDiff,
        commitGeneration: 2,
      });
      expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
      expect(useHostsPageStore.getState().tab).toBe("variables");
      expect(
        useSettingsHostScopeStore.getState().hostByEnvironment["team:env-a"],
      ).toEqual({
        hostId: dupB,
        name: "bot-connectors-runner-74",
      });
      expect(openedSettingsCalls).toHaveLength(1);
      expect(openedSettingsCalls[0]?.hostId).toBeNull();
    } finally {
      setSystemTabModalApi(null);
    }
  });

  it("withholds pool DiffersOnLink until membership resolves, drops stale non-member IDs, and disambiguates Personal IDs against Still-local hosts while excluding Local from candidates", async () => {
    const user = userEvent.setup();

    // 1. Delayed environment.host.list + stale first summary ID: DiffersOnLink waits for confirmed membership and never issues a named open.
    let releaseHostList = (): void => {
      throw new Error("environment.host.list was not waiting");
    };
    const hostListGate = new Promise<void>((resolve) => {
      releaseHostList = resolve;
    });
    const delayedHarness = mountSignedInTeamPage(poolSource("editor"), {
      ...providerHandlers(() => [
        configurationItem({
          kind: "variable",
          key: "API_URL",
          os: "any",
          value: { value: "https://prod" },
          revision: 1,
        }),
      ]),
      "environment.host.list": async () => {
        await hostListGate;
        return {
          hosts: [
            {
              ...reachableHost,
              hostId: "host-offline-studio",
              hostLabel: "Studio",
              reachable: false,
            },
          ],
        };
      },
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();
    delayedHarness.cloudResponses.set(
      "GET /api/v3/environments/env-a/host-overrides/summary",
      () =>
        jsonEnvironmentAnswer({
          hosts: [
            {
              hostId: "host-stale-left",
              overrideRevision: "1",
              entries: [
                { kind: "variable", key: "API_URL", effectiveEnvOs: "any" },
              ],
            },
            {
              hostId: "host-offline-studio",
              overrideRevision: "2",
              entries: [
                { kind: "variable", key: "API_URL", effectiveEnvOs: "any" },
              ],
            },
          ],
        }),
    );

    mocks.forwardOpenHostToReal = true;
    render(<ShellSettingsPanel />, { wrapper: delayedHarness.Wrapper });
    await screen.findByDisplayValue("API_URL");
    // While environment.host.list is still pending, DiffersOnLink is withheld so it cannot fall back to named open.
    expect(screen.queryByTestId("differs-on-link")).toBeNull();

    act(() => {
      releaseHostList();
    });
    const resolvedLink = await screen.findByTestId("differs-on-link");
    expect(resolvedLink.textContent).toContain("Differs on Studio");
    await user.click(resolvedLink);
    expect(mocks.openHostCalls[0]).toMatchObject({
      hostId: "host-offline-studio",
      tab: "variables",
      focusKey: "API_URL",
      hostFilter: ["host-offline-studio"],
      confirmedPlacement: {
        configuration: { kind: "team", environmentId: "env-a" },
        hostName: "Studio",
      },
    });
    expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();

    // 2. Compare standalone HostVariablesTab, DiffersOnLink, and SetForOneHostButton directly against buildHostsPageRows:
    //    - 2a: 0203 hasLocalRow:true only in environment.host.list (absent from WINDOW_HOST_SELECTION) + personalMember2 named "Mac" via scope over stale record -> Mac · 0000 (and Mac · 1111).
    //    - 2b: 0203 also present in WINDOW_HOST_SELECTION -> Mac · 0101 while picker candidates still exclude 0203.
    const personalMember1 = "00000000-0000-4000-8000-000000000101";
    const personalMember2 = "11110000-0000-4000-8000-000000000202";
    const stillLocalMac = "00000000-0000-4000-8000-000000000203";
    const mountPersonalDuplicateCase = async (
      includeStillLocalInScope: boolean,
    ): Promise<TeamPageHarness> => {
      cleanup();
      mocks.openHostCalls.length = 0;
      mocks.forwardOpenHostToReal = false;
      resetTeamPageHarness();
      const harness = mountSignedInTeamPage(personalPoolSource(), {
        ...providerHandlers(() => [
          configurationItem({
            kind: "variable",
            key: "PORT",
            os: "any",
            value: { value: "3000" },
            revision: 1,
          }),
        ]),
        "environment.list": () => ({
          environments: [
            {
              environmentId: "env-personal",
              ownerKind: "user" as const,
              ownerId: TEAM_TEST_VIEWER,
              roomId: "room-personal",
              label: "Personal",
              effectiveRole: "owner" as const,
              kind: "personal" as const,
              hostCount: 9,
              providerHandle: null,
            },
          ],
        }),
        "environment.host.list": () => ({
          hosts: [
            {
              ...reachableHost,
              hostId: personalMember1,
              hostLabel: "Mac",
              hasLocalRow: false,
            },
            {
              ...reachableHost,
              hostId: personalMember2,
              hostLabel: "Stale Record Name",
              hasLocalRow: false,
            },
            {
              ...reachableHost,
              hostId: stillLocalMac,
              hostLabel: "Mac",
              hasLocalRow: true,
            },
            ...Array.from({ length: 7 }, (_, index) => ({
              ...reachableHost,
              hostId: `8888000${index}-0000-4000-8000-00000000000${index}`,
              hostLabel: `Cloud worker ${index}`,
              hasLocalRow: false,
            })),
          ],
        }),
      });
      vi.spyOn(harness.auth, "fetchRegisteredHosts").mockResolvedValue({
        hosts: [
          {
            ...HOST_LIST_ITEM_GOLDEN_FIXTURE,
            hostId: personalMember2,
            displayName: "Mac",
          },
          ...(includeStillLocalInScope
            ? [
                {
                  ...HOST_LIST_ITEM_GOLDEN_FIXTURE,
                  hostId: stillLocalMac,
                  displayName: "Mac",
                },
              ]
            : []),
        ],
      });
      await teamPageSignedIn();
      admitCurrentUserToTeamWindow();
      harness.cloudResponses.set(
        "GET /api/v3/environments/env-personal/host-overrides",
        (req) => {
          const requestedHostId = new URL(req.url).searchParams.get("hostId");
          return jsonEnvironmentAnswer({
            overrides:
              requestedHostId === personalMember1
                ? [
                    overrideRow({
                      hostId: personalMember1,
                      kind: "variable",
                      key: "PORT",
                      value: { value: "4000" },
                      revision: "2",
                    }),
                  ]
                : [],
          });
        },
      );
      harness.cloudResponses.set(
        "GET /api/v3/environments/env-personal/host-overrides/summary",
        () =>
          jsonEnvironmentAnswer({
            hosts: [
              {
                hostId: personalMember1,
                overrideRevision: "2",
                entries: [
                  { kind: "variable", key: "PORT", effectiveEnvOs: "any" },
                ],
              },
            ],
          }),
      );
      return harness;
    };

    // 2a. 0203 is record-only (absent from WINDOW_HOST_SELECTION): Hosts, standalone tab, DiffersOnLink, and picker all show Mac · 0000.
    const recordOnlyHarness = await mountPersonalDuplicateCase(false);
    render(
      <>
        <PersonalHostsPageRowsProbe />
        <HostVariablesTab
          environmentId="env-personal"
          hostId={personalMember1}
          canEdit
          focusKey={null}
        />
      </>,
      { wrapper: recordOnlyHarness.Wrapper },
    );
    await waitFor(() => {
      expect(
        screen.getByTestId(`hosts-row-${personalMember1}`).textContent,
      ).toBe("Mac · 0000");
      expect(
        screen.getByTestId(`hosts-row-${personalMember2}`).textContent,
      ).toBe("Mac · 1111");
    });
    expect(screen.queryByTestId(`still-local-row-${stillLocalMac}`)).toBeNull();
    expect(await screen.findByText("Mac · 0000 only")).toBeTruthy();

    cleanup();
    render(
      <HostVariablesTab
        environmentId="env-personal"
        hostId={personalMember2}
        canEdit
        focusKey={null}
      />,
      { wrapper: recordOnlyHarness.Wrapper },
    );
    expect(
      await screen.findByLabelText("Value for PORT on Mac · 1111"),
    ).toBeTruthy();

    cleanup();
    render(<ShellSettingsPanel />, { wrapper: recordOnlyHarness.Wrapper });
    await waitFor(() => {
      expect(screen.getByTestId("differs-on-link").textContent).toContain(
        "Differs on Mac · 0000",
      );
    });
    await user.click(screen.getByTestId("set-for-one-host-button"));
    const recordOnlyInput = await within(document.body).findByLabelText(
      "Find a host",
    );
    await user.type(recordOnlyInput, "0000");
    expect(
      await within(document.body).findByRole("menuitem", { name: /0000/ }),
    ).toBeTruthy();
    await user.clear(recordOnlyInput);
    await user.type(recordOnlyInput, "0101");
    expect(
      await within(document.body).findByText("No host matches"),
    ).toBeTruthy();
    await user.clear(recordOnlyInput);
    await user.type(recordOnlyInput, "0203");
    expect(
      await within(document.body).findByText("No host matches"),
    ).toBeTruthy();
    await user.keyboard("{Escape}");

    // 2b. 0203 is present in WINDOW_HOST_SELECTION: Hosts, standalone tab, DiffersOnLink, and picker all show Mac · 0101, while candidates still exclude 0203.
    const inScopeHarness = await mountPersonalDuplicateCase(true);
    render(
      <>
        <PersonalHostsPageRowsProbe />
        <HostVariablesTab
          environmentId="env-personal"
          hostId={personalMember1}
          canEdit
          focusKey={null}
        />
      </>,
      { wrapper: inScopeHarness.Wrapper },
    );
    await waitFor(() => {
      expect(
        screen.getByTestId(`hosts-row-${personalMember1}`).textContent,
      ).toBe("Mac · 0101");
      expect(
        screen.getByTestId(`hosts-row-${personalMember2}`).textContent,
      ).toBe("Mac · 1111");
      expect(
        screen.getByTestId(`still-local-row-${stillLocalMac}`).textContent,
      ).toBe("Mac · 0203");
    });
    expect(await screen.findByText("Mac · 0101 only")).toBeTruthy();

    cleanup();
    render(<ShellSettingsPanel />, { wrapper: inScopeHarness.Wrapper });
    await waitFor(() => {
      expect(screen.getByTestId("differs-on-link").textContent).toContain(
        "Differs on Mac · 0101",
      );
    });
    await user.click(screen.getByTestId("set-for-one-host-button"));
    const inScopeInput = await within(document.body).findByLabelText(
      "Find a host",
    );
    await user.type(inScopeInput, "0101");
    expect(
      await within(document.body).findByRole("menuitem", { name: /0101/ }),
    ).toBeTruthy();
    await user.clear(inScopeInput);
    await user.type(inScopeInput, "0000");
    expect(
      await within(document.body).findByText("No host matches"),
    ).toBeTruthy();
    await user.clear(inScopeInput);
    await user.type(inScopeInput, "0203");
    expect(
      await within(document.body).findByText("No host matches"),
    ).toBeTruthy();
    await user.keyboard("{Escape}");
  });

  it("E19 + E42: derives OS-eligible hosts before 0/1/many and scopes picker differences by exact key, kind, provider, and effectiveEnvOs while keeping host-only additions distinct", async () => {
    const user = userEvent.setup();
    const items = [
      configurationItem({
        kind: "provider_enabled",
        key: "claude",
        value: { enabled: true },
        revision: 1,
      }),
      configurationItem({
        kind: "variable",
        key: "SHARED_KEY",
        os: "any",
        value: { value: "all-val" },
        revision: 2,
      }),
      configurationItem({
        kind: "variable",
        key: "SHARED_KEY",
        os: "linux",
        value: { value: "linux-val" },
        revision: 3,
      }),
      configurationItem({
        kind: "variable",
        key: "ALL_ONLY",
        os: "any",
        value: { value: "inherited-by-linux" },
        revision: 4,
      }),
      configurationItem({
        kind: "env_override",
        key: "claude:ALL_ENV",
        os: "any",
        value: { value: "0" },
        revision: 5,
      }),
      configurationItem({
        kind: "env_override",
        key: "claude:SHARED_ENV",
        os: "any",
        value: { value: "any" },
        revision: 6,
      }),
      configurationItem({
        kind: "env_override",
        key: "claude:SHARED_ENV",
        os: "linux",
        value: { value: "linux" },
        revision: 7,
      }),
    ];

    // 1. Single Mac member -> Linux tab has 0 OS matches, so Set for one host is hidden (no single-host bypass).
    let currentHosts = [
      {
        ...reachableHost,
        hostId: "host-mac-1",
        hostLabel: "Mac One",
        hostPlatform: "darwin" as string | null,
      },
    ];
    const soloMacHarness = mountSignedInTeamPage(poolSource("editor"), {
      ...providerHandlers(() => items),
      "environment.host.list": () => ({ hosts: currentHosts }),
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();
    render(<ShellSettingsPanel />, { wrapper: soloMacHarness.Wrapper });
    expect(
      (await screen.findByTestId("set-for-one-host-button")).textContent,
    ).toContain("Set for Mac One");
    await user.click(
      screen.getByRole("combobox", { name: "Operating system" }),
    );
    await user.click(await screen.findByRole("option", { name: "Linux" }));
    expect(screen.queryByTestId("set-for-one-host-button")).toBeNull();

    // 2. Two Mac members -> Linux tab still has 0 OS matches (never falls back to all hosts).
    cleanup();
    resetTeamPageHarness();
    currentHosts = [
      {
        ...reachableHost,
        hostId: "host-mac-1",
        hostLabel: "Mac One",
        hostPlatform: "darwin",
      },
      {
        ...reachableHost,
        hostId: "host-mac-2",
        hostLabel: "Mac Two",
        hostPlatform: "darwin",
      },
    ];
    const twoMacsHarness = mountSignedInTeamPage(poolSource("editor"), {
      ...providerHandlers(() => items),
      "environment.host.list": () => ({ hosts: currentHosts }),
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();
    render(<ShellSettingsPanel />, { wrapper: twoMacsHarness.Wrapper });
    await screen.findByTestId("set-for-one-host-button");
    await user.click(
      screen.getByRole("combobox", { name: "Operating system" }),
    );
    await user.click(await screen.findByRole("option", { name: "Linux" }));
    expect(screen.queryByTestId("set-for-one-host-button")).toBeNull();

    // 3. One matching Linux host among Macs -> Linux tab renders direct "Set for Linux Solo".
    cleanup();
    resetTeamPageHarness();
    const oneLinuxHarness = mountSignedInTeamPage(poolSource("editor"), {
      ...providerHandlers(() => items),
      "environment.host.list": () => ({
        hosts: [
          ...currentHosts,
          {
            ...reachableHost,
            hostId: "host-linux-solo",
            hostLabel: "Linux Solo",
            hostPlatform: "linux",
          },
        ],
      }),
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();
    render(<ShellSettingsPanel />, { wrapper: oneLinuxHarness.Wrapper });
    await screen.findByTestId("set-for-one-host-button");
    await user.click(
      screen.getByRole("combobox", { name: "Operating system" }),
    );
    await user.click(await screen.findByRole("option", { name: "Linux" }));
    expect(screen.getByTestId("set-for-one-host-button").textContent).toContain(
      "Set for Linux Solo",
    );

    // 3b. A lone unknown-OS host (hostPlatform: null) stays under All and is hidden under explicit Linux (never "Set for Mystery Box" on Linux).
    cleanup();
    resetTeamPageHarness();
    const unknownOnlyHarness = mountSignedInTeamPage(poolSource("editor"), {
      ...providerHandlers(() => items),
      "environment.host.list": () => ({
        hosts: [
          {
            ...reachableHost,
            hostId: "host-unknown-solo",
            hostLabel: "Mystery Box",
            hostPlatform: null,
          },
        ],
      }),
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();
    render(<ShellSettingsPanel />, { wrapper: unknownOnlyHarness.Wrapper });
    expect(
      (await screen.findByTestId("set-for-one-host-button")).textContent,
    ).toContain("Set for Mystery Box");
    await user.click(
      screen.getByRole("combobox", { name: "Operating system" }),
    );
    await user.click(await screen.findByRole("option", { name: "Linux" }));
    expect(screen.queryByTestId("set-for-one-host-button")).toBeNull();

    // 4. Multi-host fleet with unknown OS, same key on All and Linux, All inheritance on a Linux machine, host-only additions, and macOS isolation.
    cleanup();
    resetTeamPageHarness();
    const fleetHarness = mountSignedInTeamPage(poolSource("editor"), {
      ...providerHandlers(() => items),
      "environment.host.list": () => ({
        hosts: [
          {
            ...reachableHost,
            hostId: "host-linux-inherit",
            hostLabel: "Linux Inherit",
            hostPlatform: "linux",
          },
          {
            ...reachableHost,
            hostId: "host-linux-explicit",
            hostLabel: "Linux Explicit",
            hostPlatform: "linux",
          },
          {
            ...reachableHost,
            hostId: "host-linux-addition",
            hostLabel: "Linux Addition",
            hostPlatform: "linux",
          },
          {
            ...reachableHost,
            hostId: "host-unknown",
            hostLabel: "Mystery Box",
            hostPlatform: null,
          },
          {
            ...reachableHost,
            hostId: "host-mac-only",
            hostLabel: "Mac Studio",
            hostPlatform: "darwin",
          },
        ],
      }),
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();
    fleetHarness.cloudResponses.set(
      "GET /api/v3/environments/env-a/host-overrides/summary",
      () =>
        jsonEnvironmentAnswer({
          hosts: [
            // Overrides ALL_ONLY (inherited from "any" on a Linux machine — NO Linux item exists!)
            {
              hostId: "host-linux-inherit",
              overrideRevision: "1",
              entries: [
                { kind: "variable", key: "ALL_ONLY", effectiveEnvOs: "any" },
                {
                  kind: "env_override",
                  key: "claude:ALL_ENV",
                  effectiveEnvOs: "any",
                },
              ],
            },
            // Overrides SHARED_KEY on Linux row (effectiveEnvOs: "linux")
            {
              hostId: "host-linux-explicit",
              overrideRevision: "1",
              entries: [
                {
                  kind: "variable",
                  key: "SHARED_KEY",
                  effectiveEnvOs: "linux",
                },
                {
                  kind: "env_override",
                  key: "claude:SHARED_ENV",
                  effectiveEnvOs: "linux",
                },
              ],
            },
            // Host-only addition (effectiveEnvOs: null, distinct from inherited rows)
            {
              hostId: "host-linux-addition",
              overrideRevision: "1",
              entries: [
                {
                  kind: "host_variable",
                  key: "HOST_ADDED_VAR",
                  effectiveEnvOs: null,
                },
                {
                  kind: "host_env_override",
                  key: "claude:HOST_ADDED_ENV",
                  effectiveEnvOs: null,
                },
              ],
            },
            // Mac host overriding SHARED_KEY ("any") — must stay isolated from Linux
            {
              hostId: "host-mac-only",
              overrideRevision: "1",
              entries: [
                { kind: "variable", key: "SHARED_KEY", effectiveEnvOs: "any" },
              ],
            },
          ],
        }),
    );

    render(<ShellSettingsPanel />, { wrapper: fleetHarness.Wrapper });
    await screen.findAllByTestId("differs-on-link");
    // Under All operating systems, Mystery Box (unknown OS) IS eligible.
    await user.click(screen.getByTestId("set-for-one-host-button"));
    expect(
      await within(document.body).findByRole("menuitem", {
        name: /Mystery Box/,
      }),
    ).toBeTruthy();
    await user.keyboard("{Escape}");

    await user.click(
      screen.getByRole("combobox", { name: "Operating system" }),
    );
    await user.click(await screen.findByRole("option", { name: "Linux" }));

    // On Linux: Linux Inherit (which only overrides All-inherited ALL_ONLY) MUST NOT be under Differs on;
    // Linux Explicit (SHARED_KEY on linux) and Linux Addition (host_variable) differ; Mystery Box (unknown OS) and Mac Studio stay excluded.
    await user.click(screen.getByTestId("set-for-one-host-button"));
    expect(await within(document.body).findByText("Differs on 2")).toBeTruthy();
    expect(
      within(document.body).getByRole("menuitem", { name: /Linux Explicit/ })
        .textContent,
    ).toContain("SHARED_KEY");
    expect(
      within(document.body).getByRole("menuitem", { name: /Linux Addition/ })
        .textContent,
    ).toContain("HOST_ADDED_VAR");
    expect(
      within(document.body).queryByRole("menuitem", { name: /Mystery Box/ }),
    ).toBeNull();
    expect(
      within(document.body).queryByRole("menuitem", { name: /Mac Studio/ }),
    ).toBeNull();
    // Linux Inherit is in "Other Linux hosts" (no field summary), NOT in Differs on!
    const linuxInheritItem = within(document.body).getByRole("menuitem", {
      name: /Linux Inherit/,
    });
    expect(linuxInheritItem.textContent).not.toContain("ALL_ONLY");
    await user.keyboard("{Escape}");

    // Switch to macOS: only Mac Studio is eligible ("Set for Mac Studio"), and 0 macOS items exist!
    await user.click(
      screen.getByRole("combobox", { name: "Operating system" }),
    );
    await user.click(await screen.findByRole("option", { name: "macOS" }));
    expect(screen.getByTestId("set-for-one-host-button").textContent).toContain(
      "Set for Mac Studio",
    );

    // Check Providers -> Claude Code -> Env on Linux as well!
    cleanup();
    render(<EnvironmentProviderSource />, { wrapper: fleetHarness.Wrapper });
    await waitFor(() => {
      expect(railButton("Claude Code")).toBeTruthy();
    });
    await user.click(railButton("Claude Code"));
    await user.click(screen.getByRole("tab", { name: "Env" }));
    await user.click(
      screen.getByRole("combobox", { name: "Operating system" }),
    );
    await user.click(await screen.findByRole("option", { name: "Linux" }));
    await user.click(screen.getByTestId("set-for-one-host-button"));
    expect(await within(document.body).findByText("Differs on 2")).toBeTruthy();
    expect(
      within(document.body).getByRole("menuitem", { name: /Linux Explicit/ })
        .textContent,
    ).toContain("SHARED_ENV");
    expect(
      within(document.body).getByRole("menuitem", { name: /Linux Addition/ })
        .textContent,
    ).toContain("HOST_ADDED_ENV");
    expect(
      within(document.body).getByRole("menuitem", { name: /Linux Inherit/ })
        .textContent,
    ).not.toContain("ALL_ENV");
    await user.keyboard("{Escape}");
  });
});

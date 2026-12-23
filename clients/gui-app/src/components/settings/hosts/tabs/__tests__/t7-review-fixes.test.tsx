import "../../../../../../__tests__/test-browser-apis";
import { notifyManager } from "@tanstack/react-query";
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
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { environmentConfigurationItemPutRequestSchema } from "@traycer/protocol/host/environment/configuration-contracts";
import { HOST_LIST_ITEM_GOLDEN_FIXTURE } from "@traycer/protocol/host/__fixtures__/host-status-golden-fixture";
import type { HostOverrideRow } from "@traycer-clients/shared/environment/host-overrides";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import { CloudProviderOptionsGroups } from "@/components/settings/environment/cloud-provider-options-groups";
import { HostProvidersTab } from "@/components/settings/hosts/tabs/host-providers-tab";
import { HostVariablesTab } from "@/components/settings/hosts/tabs/host-variables-tab";
import { HostCliSegment } from "@/components/settings/hosts/tabs/providers/host-cli-segment";
import { HostEnvSegment } from "@/components/settings/hosts/tabs/providers/host-env-segment";
import type { HostLiveReadiness } from "@/components/settings/hosts/tabs/providers/use-host-live-readiness";
import { environmentCloudQuery } from "@/hooks/environment/use-environment-cloud";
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
    await user.click(screen.getByRole("button", { name: /^Save for / }));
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
    await user.click(screen.getByRole("button", { name: /^Save for / }));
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

  it("resets an overridden shell through Use default and leaves an empty shell unchanged", async () => {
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
    expect(screen.queryByRole("menuitemradio", { name: "None" })).toBeNull();
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Use default" }));
    expect(screen.getByText("On Alpha now")).toBeTruthy();
    expect(screen.getByTestId("use-default-current").textContent).toContain(
      "/bin/zsh",
    );
    expect(screen.getAllByText("From Acme").length).toBeGreaterThan(0);
    expect(screen.getByTestId("use-default-fallback").textContent).toBe(
      "No shell set",
    );
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Use default" }),
    );
    await user.click(screen.getByRole("button", { name: "Use default" }));
    await screen.findByRole("dialog", { name: "Use the Acme default?" });
    await user.click(
      screen.getByRole("button", { name: "Use Acme’s shell on Alpha" }),
    );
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
    const none = screen.getByRole("menuitemradio", { name: "None" });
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
    const save = screen.getByRole("button", { name: /^Save for / });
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

  it("keeps an established fallback CLI editor mounted during a later plan refresh", async () => {
    const held = Promise.withResolvers<void>();
    const refresh = {
      answer: held.promise.then(() => ({ plans: [] })),
      release: () => held.resolve(),
    };
    onTestFinished(refresh.release);
    const plansKey = environmentCloudQuery(
      "environment.plans.list",
      { environmentId: "env-a" },
      TEAM_TEST_VIEWER,
      ["host-providers-standing"],
    ).queryKey;
    let holdPlans = false;
    const harness = await mountEditor({
      "environment.plans.list": () =>
        holdPlans ? refresh.answer : { plans: [] },
    });
    render(
      <HostProvidersTab
        layout="menu"
        environmentId="env-a"
        hostId="host-a"
        canEdit
        providerId="opencode"
        segment="cli"
        focusKey={null}
        onSelect={() => undefined}
      />,
      { wrapper: harness.Wrapper },
    );
    const panel = await screen.findByRole("tabpanel", {
      name: "CLI and arguments",
    });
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
        layout="menu"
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
    fireEvent.change(input, { target: { value: "Review {task}" } });
    const save = group.getByRole("button", { name: /^Save for / });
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
    expect(group.queryByRole("button", { name: /^Save for / })).toBeNull();
    await user.type(input, "  ");
    expect(group.queryByRole("button", { name: /Save/ })).toBeNull();
    await user.type(input, "Different");
    expect(group.getByRole("button", { name: /^Save for / })).toBeTruthy();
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
      name: "Use default",
    });
    const save = within(card).getByRole("button", { name: /^Save for / });
    await user.click(reset);
    const dialog = await screen.findByRole("dialog", {
      name: "Use the Acme default?",
    });
    expect(within(dialog).getByText("On Offline Mac now")).toBeTruthy();
    expect(within(dialog).getByTestId("use-default-current").textContent).toBe(
      "Local {task}",
    );
    expect(within(dialog).getByText("From Acme")).toBeTruthy();
    expect(within(dialog).getByTestId("use-default-fallback").textContent).toBe(
      "Not set",
    );
    await user.click(
      within(dialog).getByRole("button", {
        name: "Use Acme’s template on Offline Mac",
      }),
    );
    await waitFor(() =>
      expect(writes(harness, "PUT", "/provider_options")).toHaveLength(1),
    );
    expect(reset).toHaveProperty("disabled", true);
    expect(save.getAttribute("aria-busy")).toBe("false");
    expect(save).toHaveProperty("disabled", true);
    const updated = templateOverride({ nativeMemory: false }, "4");
    rows[0] = updated;
    put.release(updated);
    await waitForSavedWrite(harness, "PUT");
    await waitFor(() => expect(input).toHaveProperty("value", ""));
  });
});

import "../../../../../../__tests__/test-browser-apis";
import {
  act,
  within,
  cleanup,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { z } from "zod";
import type { HostOverrideRow } from "@traycer-clients/shared/environment/host-overrides";
import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import type { ProvidersListResponse } from "@traycer/protocol/host/provider-schemas";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  markMayHaveReachedHost,
  markTargetAnswer,
} from "@traycer/protocol/host-transport/remote/rpc-types";
import type { HostRpcRegistry } from "@/lib/host";
import { jsonEnvironmentAnswer } from "../../../../../../__tests__/create-fake-runner-host";
import { listedSkill } from "@/components/settings/skill-store/__tests__/skill-store-test-support";
import { providersMutationKeys, skillStoreQueryKeys } from "@/lib/query-keys";
import { hostOverrideMutationKeys } from "@/lib/query-keys/host-override-keys";
import { providersNativeQueryKeys } from "@/lib/query-keys/providers-native-query-keys";
import { HostConnectorsSegment } from "@/components/settings/hosts/tabs/providers/host-connectors-segment";
import { HostSkillsSegment } from "@/components/settings/hosts/tabs/providers/host-skills-segment";
import { HostPluginsSegment } from "@/components/settings/hosts/tabs/providers/host-plugins-segment";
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
import {
  negotiateMethodsOn,
  providerState,
  reachableHost,
} from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import {
  ANTIGRAVITY_NATIVE_LIST_REQUIRED_HOST_VERSION,
  ANTIGRAVITY_NATIVE_MUTATE_REQUIRED_HOST_VERSION,
  SKILL_REMOVAL_LIST_REQUIRED_HOST_VERSION,
  SKILL_REMOVAL_MUTATE_REQUIRED_HOST_VERSION,
} from "@traycer/protocol/host";
import {
  handlers as providerHandlers,
  teamProviderProfile,
} from "@/components/settings/environment/__tests__/team-providers-test-support";
import {
  antigravityAccountSelectionFor,
  type AntigravityAccountTabContext,
} from "@/components/settings/panels/antigravity-account-selection";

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

const localHostId = mockLocalHostEntry.hostId;
const removalMethods = {
  "providers.list": SKILL_REMOVAL_LIST_REQUIRED_HOST_VERSION.version,
  "providers.nativeMutate": SKILL_REMOVAL_MUTATE_REQUIRED_HOST_VERSION.version,
};
const connectorPath = "GET /api/v3/environments/env-a/mcp-servers";

async function mountHostHarness(
  extraHandlers: MockHandlerMap<HostRpcRegistry>,
) {
  negotiateMethodsOn(localHostId, {
    "providers.list": ANTIGRAVITY_NATIVE_LIST_REQUIRED_HOST_VERSION.version,
    "providers.nativeMutate":
      ANTIGRAVITY_NATIVE_MUTATE_REQUIRED_HOST_VERSION.version,
  });
  const harness = mountSignedInTeamPage(poolSource("editor"), {
    ...providerHandlers(() => []),
    "environment.host.list": () => ({
      hosts: [{ ...reachableHost, hostId: localHostId, hostLabel: "Mock Mac" }],
    }),
    ...extraHandlers,
  });
  await teamPageSignedIn();
  admitCurrentUserToTeamWindow();
  harness.cloudResponses.set(connectorPath, () =>
    jsonEnvironmentAnswer({ servers: [] }),
  );
  const skillsRequest = vi.spyOn(harness.auth, "skillsRequest");
  skillsRequest.mockResolvedValue({
    kind: "answered",
    status: 200,
    text: JSON.stringify({
      skills: [listedSkill({ skillId: "cloud-visible-skill" })],
    }),
  });
  return { ...harness, skillsRequest };
}

function readiness() {
  return {
    liveReadable: true,
    client: requireTeamHostClient().createRequesterForHostId(localHostId),
    isSandbox: false,
    sandboxState: null,
    offlineNote: null,
  };
}

function providerStateForTest(
  globalPlugins: boolean,
  globalRemove: boolean,
): ProviderCliState {
  const base = providerState("claude-code", null);
  return {
    ...base,
    nativeCapabilities: {
      ...base.nativeCapabilities,
      supportedTabs: ["plugins", "skills"],
      plugins: {
        addModes: ["cli-source", "marketplace"],
        marketplaceBrowse: true,
        actionScopes: {
          list: globalPlugins ? ["global"] : ["project"],
          add: ["global"],
          remove: ["global"],
          setEnabled: ["global"],
        },
        traycerSessionToolsNotice: false,
      },
      skills: {
        actionScopes: {
          list: ["global"],
          add: ["global"],
          create: ["global"],
          import: ["global"],
          remove: globalRemove ? ["global"] : ["project"],
        },
      },
    },
  };
}

function managedAntigravityContext(): AntigravityAccountTabContext {
  const profile = teamProviderProfile({
    profileId: "reviewer",
    label: "Reviewer",
    authStatus: "authenticated",
    personNotice: null,
    apiKeyConfigured: false,
  });
  return {
    state: {
      ...providerStateForTest(true, true),
      providerId: "antigravity",
      profiles: [profile],
    },
    selectedProfileId: profile.profileId,
    removedProfiles: [],
    onSelectedProfileIdChange: () => undefined,
    onAddProfile: null,
    canAddProfile: false,
    addProfileDisabledReason: null,
    profileEnablementAvailable: false,
    profileEnablementPending: () => false,
    onSetProfileEnabled: () => undefined,
    computerName: "Mock Mac",
  };
}

function holdPut(
  harness: TeamPageHarness,
  kind: "host_mcp_server" | "host_skill" | "skill_provider_toggle",
) {
  const held = Promise.withResolvers<void>();
  const reached = Promise.withResolvers<unknown>();
  harness.cloudResponses.set(
    `PUT /api/v3/environments/env-a/host-overrides/${localHostId}/${kind}`,
    async ({ body }) => {
      reached.resolve(body);
      await held.promise;
      return jsonEnvironmentAnswer({
        override: {
          ...z.object({ key: z.string(), value: z.json() }).parse(body),
          hostId: localHostId,
          kind,
          revision: "1",
          updatedAt: "2026-12-18T00:00:00.000Z",
        },
      });
    },
  );
  return {
    reached: reached.promise,
    async finish() {
      held.resolve();
      await waitFor(() => {
        const save = harness.queryClient
          .getMutationCache()
          .findAll({ mutationKey: hostOverrideMutationKeys.put() })
          .at(-1);
        expect(save?.state.status).toBe("success");
      });
    },
  };
}

function captureSkillReset(harness: TeamPageHarness) {
  const reset = Promise.withResolvers<unknown>();
  harness.cloudResponses.set(
    `DELETE /api/v3/environments/env-a/host-overrides/${localHostId}/skill_provider_toggle`,
    ({ body }) => {
      reset.resolve(body);
      return { status: 204, text: "" };
    },
  );
  return reset.promise;
}

function emptySegmentProps() {
  return {
    environmentId: "env-a",
    hostId: localHostId,
    hostDisplayName: "Mock Mac",
    environmentName: "Acme",
    providerId: "claude-code" as const,
    canEdit: true,
    focusKey: null,
    overridesReady: true,
    envItems: [],
    overrides: [] as readonly HostOverrideRow[],
    antigravityContext: null,
    antigravitySelection: null,
  };
}

function folderSkill(name: string) {
  return {
    name,
    description: "Folder skill",
    path: `/skills/${name}`,
    source: "provider" as const,
  };
}

function plugin(name: string) {
  return {
    id: name,
    name,
    version: "1",
    enabled: true,
    source: "marketplace",
    readOnly: false,
    description: "Installed plugin",
    hasIcon: false,
  };
}

function pluginProps() {
  return {
    ...emptySegmentProps(),
    isCloudHost: true,
    readiness: readiness(),
    liveState: providerStateForTest(true, true),
    liveStateLoading: false,
  };
}

const globalList = {
  providerId: "claude-code",
  scope: "global",
  workspaceRoot: null,
  account: null,
} as const;

afterEach(() => {
  cleanup();
  resetTeamPageHarness();
});

describe("host extension segments", () => {
  it("keeps connector loading, failure, empty, and host-added states distinct", async () => {
    const added: HostOverrideRow = {
      hostId: localHostId,
      kind: "host_mcp_server",
      key: "claude:local-added",
      value: { transport: "stdio", command: "local-command", enabled: true },
      revision: "1",
      updatedAt: "2026-12-18T00:00:00.000Z",
    };
    const harness = await mountHostHarness({});
    const held = Promise.withResolvers<void>();
    let failed = false;
    harness.cloudResponses.set(connectorPath, async () => {
      if (failed) return jsonEnvironmentAnswer({ servers: [] });
      await held.promise;
      failed = true;
      return { status: 500, text: null };
    });
    const props = emptySegmentProps();
    const view = render(<HostConnectorsSegment {...props} />, {
      wrapper: harness.Wrapper,
    });
    expect(
      screen.getByRole("status", { name: "Loading connectors" }),
    ).toBeTruthy();
    expect(screen.queryByText("No connectors")).toBeNull();
    held.resolve();
    expect(await screen.findByText("Couldn't load connectors.")).toBeTruthy();
    expect(screen.queryByText("No connectors")).toBeNull();
    view.rerender(<HostConnectorsSegment {...props} overrides={[added]} />);
    expect(screen.getByText("local-added")).toBeTruthy();
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
    expect(screen.getByText("local-added")).toBeTruthy();
    view.rerender(<HostConnectorsSegment {...props} />);
    expect(screen.getByText("No connectors")).toBeTruthy();
  });

  it("preserves a newer connector add draft when the submitted write succeeds", async () => {
    const harness = await mountHostHarness({});
    const save = holdPut(harness, "host_mcp_server");
    const user = userEvent.setup();
    render(<HostConnectorsSegment {...emptySegmentProps()} />, {
      wrapper: harness.Wrapper,
    });
    await user.click(screen.getByRole("button", { name: "Add connector" }));
    const name = screen.getByRole("textbox", { name: "Connector name" });
    const target = screen.getByRole("textbox", {
      name: "Connector command or URL",
    });
    await user.type(name, "Submitted A");
    await user.type(target, "command-a");
    await user.click(screen.getByRole("button", { name: "Add" }));
    await save.reached;
    expect(
      await screen.findByRole("button", { name: "Add", busy: true }),
    ).toBeTruthy();
    await user.clear(name);
    await user.type(name, "Newer B");
    await user.clear(target);
    await user.type(target, "command-b");
    await save.finish();
    expect(
      screen.getByRole("textbox", { name: "Connector name" }),
    ).toHaveProperty("value", "Newer B");
    expect(
      screen.getByRole("textbox", { name: "Connector command or URL" }),
    ).toHaveProperty("value", "command-b");
  });

  it("keeps cloud skills on folder failure and rechecks global removal after retry", async () => {
    let listCalls = 0;
    const harness = await mountHostHarness({
      "providers.list": (raw): ProvidersListResponse => {
        if (raw.native !== null && raw.native.kind === "skills") {
          listCalls += 1;
          if (listCalls === 1) throw new Error("First folder read failed");
          return {
            providers: [],
            native: {
              ok: true,
              kind: "skills",
              skills: [
                {
                  removalId: "a".repeat(64),
                  name: "local-after-retry",
                  description: "Local",
                  path: "/skills/local-after-retry",
                  source: "provider",
                },
              ],
            },
          };
        }
        return { providers: [providerStateForTest(true, true)], native: null };
      },
    });
    negotiateMethodsOn(localHostId, removalMethods);
    const props = {
      ...emptySegmentProps(),
      readiness: readiness(),
      liveState: providerStateForTest(true, true),
    };
    const view = render(<HostSkillsSegment {...props} />, {
      wrapper: harness.Wrapper,
    });
    expect(
      await screen.findByText("Couldn't load folder skills."),
    ).toBeTruthy();
    expect(await screen.findByText("cloud-visible-skill")).toBeTruthy();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await user.click(
      await screen.findByRole("button", { name: "Remove local-after-retry" }),
    );
    const dialog = await screen.findByRole("dialog");
    view.rerender(
      <HostSkillsSegment
        {...props}
        liveState={providerStateForTest(true, false)}
      />,
    );
    await user.click(within(dialog).getByRole("button", { name: "Remove" }));
    expect(await screen.findByText("Couldn't remove this skill.")).toBeTruthy();
    expect(harness.queryClient.getMutationCache().getAll()).toHaveLength(0);
  });

  it("preserves a newer host skill draft when the submitted write succeeds", async () => {
    const harness = await mountHostHarness({});
    const save = holdPut(harness, "host_skill");
    const user = userEvent.setup();
    const offline = { ...readiness(), liveReadable: false, client: null };
    render(
      <HostSkillsSegment
        {...emptySegmentProps()}
        readiness={offline}
        liveState={null}
      />,
      { wrapper: harness.Wrapper },
    );
    await user.click(screen.getByRole("button", { name: "Add skill" }));
    const name = screen.getByRole("textbox", { name: "Skill name" });
    await user.type(name, "submitted-a");
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(await save.reached).toMatchObject({
      value: { enabled: true, origin: "added" },
    });
    expect(
      await screen.findByRole("button", { name: "Add", busy: true }),
    ).toBeTruthy();
    await user.clear(name);
    await user.type(name, "newer-b");
    await save.finish();
    expect(screen.getByRole("textbox", { name: "Skill name" })).toHaveProperty(
      "value",
      "newer-b",
    );
  });

  it("uses current global plugin capabilities and serializes writes to one list", async () => {
    const delayed: Array<() => void> = [];
    let installed = [plugin("alpha"), plugin("beta")];
    const harness = await mountHostHarness({
      "providers.list": (raw): ProvidersListResponse =>
        raw.native !== null && raw.native.kind === "plugins"
          ? {
              providers: [],
              native: { ok: true, kind: "plugins", plugins: installed },
            }
          : { providers: [providerStateForTest(true, true)], native: null },
      "providers.nativeMutate": (raw) =>
        new Promise((resolve) => {
          let snapshot = installed;
          if (raw.mutation.kind !== "plugins")
            throw new Error("Expected a plugin mutation");
          const action = raw.mutation.mutation;
          if (action.action === "setEnabled") {
            snapshot = installed.map((plugin) =>
              plugin.id === action.id
                ? { ...plugin, enabled: action.enabled }
                : plugin,
            );
          }
          delayed.push(() => {
            installed = snapshot;
            resolve({
              result: { ok: true, kind: "plugins", plugins: snapshot },
            });
          });
        }),
    });

    const props = pluginProps();
    const view = render(<HostPluginsSegment {...props} />, {
      wrapper: harness.Wrapper,
    });
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("switch", { name: "Disable alpha" }),
    );
    await user.click(screen.getByRole("switch", { name: "Disable beta" }));
    await waitFor(() => expect(delayed).toHaveLength(1));
    delayed[0]();
    await waitFor(() => expect(delayed).toHaveLength(2));
    delayed[1]();
    await waitFor(() => {
      expect(screen.getByRole("switch", { name: "Enable alpha" })).toBeTruthy();
      expect(screen.getByRole("switch", { name: "Enable beta" })).toBeTruthy();
    });

    const withoutList = {
      ...props,
      liveState: providerStateForTest(false, true),
    };
    view.rerender(<HostPluginsSegment {...withoutList} />);
    expect(
      screen.getByText("This provider does not support plugins."),
    ).toBeTruthy();
  });

  it.each([
    {
      method: "providers.list",
      version: { major: 10, minor: 21 },
    },
    {
      method: "providers.nativeMutate",
      version: { major: 1, minor: 6 },
    },
  ])(
    "keeps folders readable and refuses a pending removal after $method downgrades",
    async ({ method, version }) => {
      const harness = await mountHostHarness({
        "providers.list": () => ({
          providers: [],
          native: {
            ok: true,
            kind: "skills",
            skills: [{ ...folderSkill("selected"), removalId: "a".repeat(64) }],
          },
        }),
      });
      negotiateMethodsOn(localHostId, removalMethods);
      render(
        <HostSkillsSegment
          {...emptySegmentProps()}
          readiness={readiness()}
          liveState={providerStateForTest(true, true)}
        />,
        { wrapper: harness.Wrapper },
      );
      const user = userEvent.setup();
      await user.click(
        await screen.findByRole("button", { name: "Remove selected" }),
      );
      const dialog = await screen.findByRole("dialog");
      const downgrade = () =>
        negotiateMethodsOn(localHostId, {
          ...removalMethods,
          [method]: version,
        });
      // Cover both boundaries: an open dialog and the gap between a
      // confirmation and the mutation function receiving its request.
      if (method === "providers.list") act(downgrade);
      const stop = harness.queryClient.getMutationCache().subscribe((event) => {
        if (method === "providers.nativeMutate" && event.type === "added") {
          downgrade();
        }
      });
      try {
        await user.click(
          within(dialog).getByRole("button", { name: "Remove" }),
        );
        expect((await screen.findByRole("alert")).textContent).toBe(
          "Removing skills needs an updated host.",
        );
      } finally {
        stop();
      }
      const row = within(screen.getByTestId("host-local-skill-selected"));
      expect(row.getByText("selected")).toBeTruthy();
      expect(
        row.getByText("Removing skills needs an updated host."),
      ).toBeTruthy();
      expect(row.queryByRole("button")).toBeNull();
      expect(harness.paramsOf("providers.nativeMutate")).toEqual([]);
      expect(harness.paramsOf("providers.list")).toHaveLength(1);
    },
  );

  it("distinguishes unknown versions and missing or malformed folder IDs from an old host", async () => {
    const harness = await mountHostHarness({
      "providers.list": () => ({
        providers: [],
        native: {
          ok: true,
          kind: "skills",
          skills: [
            { ...folderSkill("verified"), removalId: "a".repeat(64) },
            folderSkill("missing"),
            { ...folderSkill("malformed"), removalId: "X".repeat(64) },
          ],
        },
      }),
    });
    recordNegotiatedHostMethods(localHostId, Object.keys(removalMethods));
    render(
      <HostSkillsSegment
        {...emptySegmentProps()}
        readiness={readiness()}
        liveState={providerStateForTest(true, true)}
      />,
      { wrapper: harness.Wrapper },
    );
    const verified = within(
      await screen.findByTestId("host-local-skill-verified"),
    );
    const unavailable = "Couldn't verify this folder for removal.";
    expect(verified.getByText(unavailable)).toBeTruthy();
    expect(verified.queryByRole("button")).toBeNull();
    act(() => negotiateMethodsOn(localHostId, removalMethods));
    expect(
      verified.getByRole("button", { name: "Remove verified" }),
    ).toBeTruthy();
    for (const name of ["missing", "malformed"]) {
      const row = within(screen.getByTestId(`host-local-skill-${name}`));
      expect(row.getByText(unavailable)).toBeTruthy();
      expect(row.queryByRole("button")).toBeNull();
    }
    expect(
      screen.queryByText("Removing skills needs an updated host."),
    ).toBeNull();
    expect(harness.paramsOf("providers.list")).toHaveLength(1);
    expect(harness.paramsOf("providers.nativeMutate")).toEqual([]);
  });

  it("sends the confirmed Antigravity folder ID and requires a fresh list before the next removal", async () => {
    const context = managedAntigravityContext();
    const first = folderSkill("first");
    const second = folderSkill("second");
    const listings = [
      [
        { ...first, removalId: "a".repeat(64) },
        { ...second, removalId: "b".repeat(64) },
      ],
      [{ ...second, removalId: "c".repeat(64) }],
      [],
    ];
    let writes = 0;
    const reached = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const harness = await mountHostHarness({
      "providers.list": async (raw): Promise<ProvidersListResponse> => {
        if (raw.native === null || raw.native.kind !== "skills") {
          return { providers: [context.state], native: null };
        }
        if (writes === 1) {
          reached.resolve();
          await release.promise;
        }
        const skills = listings[writes];
        return { providers: [], native: { ok: true, kind: "skills", skills } };
      },
      "providers.nativeMutate": () => {
        writes += 1;
        return {
          result: {
            ok: true,
            kind: "skills",
            skills: writes === 1 ? [second] : [],
          },
        };
      },
    });
    negotiateMethodsOn(localHostId, removalMethods);
    render(
      <HostSkillsSegment
        {...emptySegmentProps()}
        providerId="antigravity"
        readiness={readiness()}
        liveState={context.state}
        antigravityContext={context}
        antigravitySelection={antigravityAccountSelectionFor(context)}
      />,
      { wrapper: harness.Wrapper },
    );
    const user = userEvent.setup();
    const confirm = async (name: string) => {
      await user.click(
        await screen.findByRole("button", { name: `Remove ${name}` }),
      );
      const dialog = await screen.findByRole("dialog");
      await user.click(within(dialog).getByRole("button", { name: "Remove" }));
    };
    try {
      await confirm(first.name);
      await reached.promise;
      expect(screen.getByRole("dialog")).toBeTruthy();
      expect(harness.paramsOf("providers.nativeMutate")).toHaveLength(1);
    } finally {
      release.resolve();
    }
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await confirm(second.name);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const mutations = harness.messenger.calls.filter(
      (call) => call.method === "providers.nativeMutate",
    );
    expect(mutations).toHaveLength(2);
    for (const [index, skill] of [first, second].entries()) {
      expect(mutations[index].requiredHostMethodVersion).toEqual(
        SKILL_REMOVAL_MUTATE_REQUIRED_HOST_VERSION,
      );
      expect(mutations[index].params).toEqual({
        providerId: "antigravity",
        account: { kind: "managed", profileId: "reviewer" },
        expectedEnvironmentId: "env-a",
        executableWriteGrant: null,
        expectedSkillRemovalId: (index === 0 ? "a" : "c").repeat(64),
        mutation: {
          kind: "skills",
          scope: "global",
          workspaceRoot: null,
          mutation: { action: "remove", name: skill.name, path: skill.path },
        },
      });
    }
  });

  it("rejects folder removal on invalidation, during refresh and after an identical re-read", async () => {
    const reached = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let hold = false;
    const harness = await mountHostHarness({
      "providers.list": async (raw): Promise<ProvidersListResponse> => {
        if (raw.native === null || raw.native.kind !== "skills") {
          return {
            providers: [providerStateForTest(true, true)],
            native: null,
          };
        }
        if (hold) {
          reached.resolve();
          await release.promise;
        }
        return {
          providers: [],
          native: {
            ok: true,
            kind: "skills",
            skills: [
              {
                removalId: "a".repeat(64),
                name: "replaceable",
                description: "Original",
                path: "/skills/replaceable",
                source: "provider",
              },
            ],
          },
        };
      },
    });
    negotiateMethodsOn(localHostId, removalMethods);
    const user = userEvent.setup();
    render(
      <HostSkillsSegment
        {...emptySegmentProps()}
        readiness={readiness()}
        liveState={providerStateForTest(true, true)}
      />,
      { wrapper: harness.Wrapper },
    );
    const list = {
      queryKey: providersNativeQueryKeys.skillsList(localHostId, globalList),
      exact: true,
    };
    const open = async () => {
      await user.click(
        await screen.findByRole("button", { name: "Remove replaceable" }),
      );
      return within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Remove",
      });
    };
    const first = await open();
    await harness.queryClient.invalidateQueries({
      ...list,
      refetchType: "none",
    });
    await user.click(first);
    const failure = "Couldn't remove this skill.";
    expect(await screen.findByText(failure)).toBeTruthy();
    await harness.queryClient.refetchQueries(list);
    const second = await open();
    hold = true;
    const refresh = harness.queryClient.refetchQueries(list);
    try {
      await reached.promise;
      await user.click(second);
      expect(await screen.findByText(failure)).toBeTruthy();
    } finally {
      release.resolve();
      await refresh;
    }

    const third = await open();
    await harness.queryClient.refetchQueries(list);
    await user.click(third);
    expect(await screen.findByText(failure)).toBeTruthy();
    expect(harness.paramsOf("providers.nativeMutate")).toEqual([]);
  });

  it("refuses folder-skill removal when a refreshed list marks the open target conflicted", async () => {
    const skillPath = "/skills/review-ready";
    let listCalls = 0;
    let nativeMutationCalls = 0;
    const harness = await mountHostHarness({
      "providers.list": (raw): ProvidersListResponse => {
        if (raw.native !== null && raw.native.kind === "skills") {
          listCalls += 1;
          return {
            providers: [],
            native: {
              ok: true,
              kind: "skills",
              skills: [
                {
                  removalId: "a".repeat(64),
                  name: "review-ready",
                  description: "Review changes",
                  path: skillPath,
                  source: "provider",
                  ...(listCalls > 1 ? { conflict: true } : {}),
                },
              ],
            },
          };
        }
        return { providers: [providerStateForTest(true, true)], native: null };
      },
      "providers.nativeMutate": () => {
        nativeMutationCalls += 1;
        return {
          result: {
            ok: true,
            kind: "skills",
            skills: [],
          },
        };
      },
    });
    negotiateMethodsOn(localHostId, removalMethods);
    const props = {
      ...emptySegmentProps(),
      readiness: readiness(),
      liveState: providerStateForTest(true, true),
    };
    render(<HostSkillsSegment {...props} />, { wrapper: harness.Wrapper });
    const user = userEvent.setup();
    const remove = await screen.findByRole("button", {
      name: "Remove review-ready",
    });
    await user.click(remove);
    const dialog = await screen.findByRole("dialog");

    const skillsKey = providersNativeQueryKeys.skillsList(
      localHostId,
      globalList,
    );
    await harness.queryClient.invalidateQueries({
      queryKey: skillsKey,
      exact: true,
    });
    expect(
      await within(
        screen.getByTestId("host-local-skill-review-ready"),
      ).findByText("Conflict"),
    ).toBeTruthy();

    await user.click(within(dialog).getByRole("button", { name: "Remove" }));
    expect(await screen.findByText("Couldn't remove this skill.")).toBeTruthy();
    expect(nativeMutationCalls).toBe(0);
  });

  it("does not dispatch a queued plugin toggle after the first response removes its row", async () => {
    const firstReached = Promise.withResolvers<void>();
    const firstAnswer = Promise.withResolvers<void>();
    let nativeMutationCalls = 0;
    const alpha = plugin("alpha");
    const beta = plugin("beta");
    const harness = await mountHostHarness({
      "providers.list": (raw): ProvidersListResponse =>
        raw.native !== null && raw.native.kind === "plugins"
          ? {
              providers: [],
              native: { ok: true, kind: "plugins", plugins: [alpha, beta] },
            }
          : { providers: [providerStateForTest(true, true)], native: null },
      "providers.nativeMutate": async () => {
        nativeMutationCalls += 1;
        firstReached.resolve();
        await firstAnswer.promise;
        return {
          result: {
            ok: true as const,
            kind: "plugins" as const,
            plugins: [{ ...alpha, enabled: false }],
          },
        };
      },
    });
    render(<HostPluginsSegment {...pluginProps()} />, {
      wrapper: harness.Wrapper,
    });
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("switch", { name: "Disable alpha" }),
    );
    await firstReached.promise;
    await user.click(screen.getByRole("switch", { name: "Disable beta" }));
    firstAnswer.resolve();

    expect(await screen.findByText("Couldn't update plugins.")).toBeTruthy();
    expect(nativeMutationCalls).toBe(1);
  });

  it("keeps a successful plugin add when an earlier list refresh completes afterward", async () => {
    const refreshReached = Promise.withResolvers<void>();
    const releaseRefresh = Promise.withResolvers<void>();
    let listCalls = 0;
    const previous = [plugin("existing")];
    const installed = [...previous, plugin("added-plugin")];
    const harness = await mountHostHarness({
      "providers.list": async (raw): Promise<ProvidersListResponse> => {
        if (raw.native !== null && raw.native.kind === "plugins") {
          listCalls += 1;
          if (listCalls === 2) {
            refreshReached.resolve();
            await releaseRefresh.promise;
          }
          return {
            providers: [],
            native: { ok: true, kind: "plugins", plugins: previous },
          };
        }
        return { providers: [providerStateForTest(true, true)], native: null };
      },
      "providers.nativeMutate": (raw) => {
        if (
          raw.mutation.kind !== "plugins" ||
          raw.mutation.mutation.action !== "add"
        ) {
          throw new Error("Expected a plugin install");
        }
        return { result: { ok: true, kind: "plugins", plugins: installed } };
      },
    });
    const pluginsKey = providersNativeQueryKeys.pluginsList(
      localHostId,
      globalList,
    );
    render(<HostPluginsSegment {...pluginProps()} />, {
      wrapper: harness.Wrapper,
    });
    const user = userEvent.setup();
    expect(await screen.findByText("existing")).toBeTruthy();
    const refresh = harness.queryClient.refetchQueries({
      queryKey: pluginsKey,
      exact: true,
    });
    await refreshReached.promise;

    await user.click(screen.getByTestId("host-add-plugin-button"));
    await user.type(
      screen.getByRole("textbox", { name: "Plugin source" }),
      "added-plugin@marketplace",
    );
    await user.click(screen.getByRole("button", { name: "Install" }));
    expect(await screen.findByText("added-plugin")).toBeTruthy();

    releaseRefresh.resolve();
    await refresh;
    expect(harness.queryClient.getQueryData(pluginsKey)).toEqual({
      plugins: installed,
    });
  });

  it("reports connector toggle and reset refusals and drops them on a scope change", async () => {
    const harness = await mountHostHarness({});
    const row: HostOverrideRow = {
      hostId: localHostId,
      kind: "mcp_server_toggle",
      key: "claude:docs",
      value: { enabled: true },
      revision: "3",
      updatedAt: "2026-12-18T00:00:00.000Z",
    };
    harness.cloudResponses.set(connectorPath, () =>
      jsonEnvironmentAnswer({ servers: [{ id: "docs", name: "Docs" }] }),
    );
    const path = `/api/v3/environments/env-a/host-overrides/${localHostId}/mcp_server_toggle`;
    harness.cloudResponses.set(`PUT ${path}`, () => ({
      status: 409,
      text: JSON.stringify({ code: "revision_conflict", current: null }),
    }));
    harness.cloudResponses.set(`DELETE ${path}`, () => ({
      status: 403,
      text: null,
    }));
    const props = { ...emptySegmentProps(), overrides: [row] };
    const view = render(<HostConnectorsSegment {...props} />, {
      wrapper: harness.Wrapper,
    });
    const user = userEvent.setup();
    const toggle = await screen.findByRole("switch", {
      name: "Docs for Claude Code on Mock Mac",
    });
    await user.click(toggle);
    const conflict = "Changed by another member a moment ago";
    expect(await screen.findByText(conflict)).toBeTruthy();
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    await user.click(screen.getByRole("button", { name: "Use default" }));
    await user.click(
      await screen.findByRole("button", { name: "Turn on for Mock Mac" }),
    );
    const forbidden = "You no longer have access to change these settings.";
    expect(await screen.findByText(forbidden)).toBeTruthy();
    expect(screen.queryByText(conflict)).toBeNull();
    view.rerender(<HostConnectorsSegment {...props} providerId="codex" />);
    expect(screen.queryByText(forbidden)).toBeNull();
  });

  it("deletes a connector override when its switch returns to the environment value", async () => {
    const harness = await mountHostHarness({});
    const override: HostOverrideRow = {
      hostId: localHostId,
      kind: "mcp_server_toggle",
      key: "claude:docs",
      value: { enabled: false },
      revision: "3",
      updatedAt: "2026-12-18T00:00:00.000Z",
    };
    const path = `/api/v3/environments/env-a/host-overrides/${localHostId}/mcp_server_toggle`;
    const deletes: unknown[] = [];
    harness.cloudResponses.set(connectorPath, () =>
      jsonEnvironmentAnswer({ servers: [{ id: "docs", name: "Docs" }] }),
    );
    harness.cloudResponses.set(`DELETE ${path}`, (request) => {
      deletes.push(request.body);
      return jsonEnvironmentAnswer({});
    });
    render(
      <HostConnectorsSegment {...emptySegmentProps()} overrides={[override]} />,
      { wrapper: harness.Wrapper },
    );
    const toggle = await screen.findByRole("switch", {
      name: "Docs for Claude Code on Mock Mac",
      checked: false,
    });

    await userEvent.setup().click(toggle);
    await waitFor(() => {
      expect(deletes).toEqual([
        { key: override.key, revision: override.revision },
      ]);
    });
  });

  it("reports a refused host skill removal and clears it after a successful toggle", async () => {
    const harness = await mountHostHarness({});
    const added: HostOverrideRow = {
      hostId: localHostId,
      kind: "host_skill",
      key: "claude:added",
      value: { enabled: true, origin: "added" },
      revision: "2",
      updatedAt: "2026-12-18T00:00:00.000Z",
    };
    harness.cloudResponses.set(
      `DELETE /api/v3/environments/env-a/host-overrides/${localHostId}/host_skill`,
      () => ({ status: 409, text: JSON.stringify({ code: "host_not_bound" }) }),
    );
    const save = holdPut(harness, "host_skill");
    render(
      <HostSkillsSegment
        {...emptySegmentProps()}
        readiness={{ ...readiness(), liveReadable: false, client: null }}
        liveState={null}
        overrides={[added]}
      />,
      { wrapper: harness.Wrapper },
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Remove" }));
    const failure = "Couldn't save this host's value.";
    expect(await screen.findByText(failure)).toBeTruthy();
    await user.click(
      screen.getByRole("switch", { name: "added for Claude Code on Mock Mac" }),
    );
    await save.reached;
    await save.finish();
    expect(screen.queryByText(failure)).toBeNull();
  });

  it("shows connector conflict feedback and keeps the add draft", async () => {
    const harness = await mountHostHarness({});
    harness.cloudResponses.set(
      `PUT /api/v3/environments/env-a/host-overrides/${localHostId}/host_mcp_server`,
      () => ({
        status: 409,
        text: JSON.stringify({
          code: "revision_conflict",
          current: {
            hostId: localHostId,
            kind: "host_mcp_server",
            key: "claude:existing-name",
            value: { transport: "stdio", command: "original", enabled: true },
            revision: "2",
            updatedAt: "2026-12-18T00:00:00.000Z",
          },
        }),
      }),
    );
    const user = userEvent.setup();
    render(<HostConnectorsSegment {...emptySegmentProps()} />, {
      wrapper: harness.Wrapper,
    });
    await user.click(screen.getByRole("button", { name: "Add connector" }));
    const name = screen.getByRole("textbox", { name: "Connector name" });
    const target = screen.getByRole("textbox", {
      name: "Connector command or URL",
    });
    await user.type(name, "existing-name");
    await user.type(target, "connector-command");
    await user.click(screen.getByRole("button", { name: "Add" }));

    expect(
      await screen.findByText("Changed by another member a moment ago"),
    ).toBeTruthy();
    expect(
      screen.getByRole("textbox", { name: "Connector name" }),
    ).toHaveProperty("value", "existing-name");
    expect(
      screen.getByRole("textbox", { name: "Connector command or URL" }),
    ).toHaveProperty("value", "connector-command");
  });

  it("preserves folder origin when toggling a host skill through the cloud write", async () => {
    const harness = await mountHostHarness({});
    const folderOverride: HostOverrideRow = {
      hostId: localHostId,
      kind: "host_skill",
      key: "claude:folder-origin",
      value: { enabled: true, origin: "folder" },
      revision: "4",
      updatedAt: "2026-12-18T00:00:00.000Z",
    };
    const save = holdPut(harness, "host_skill");
    render(
      <HostSkillsSegment
        {...emptySegmentProps()}
        readiness={{ ...readiness(), liveReadable: false, client: null }}
        liveState={null}
        overrides={[folderOverride]}
      />,
      { wrapper: harness.Wrapper },
    );
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("switch", {
        name: "folder-origin for Claude Code on Mock Mac",
      }),
    );
    expect(await save.reached).toEqual({
      key: folderOverride.key,
      revision: folderOverride.revision,
      value: { enabled: false, origin: "folder" },
    });
    await save.finish();
  });

  it("uses the built-in toggle for a shipped skill and keeps edited copies separate", async () => {
    const harness = await mountHostHarness({});
    const shipped = listedSkill({
      skillId: "20b7be99-8a63-40ed-b2d0-5aa54fe7c554",
      builtIn: { name: "review", settled: "v1" },
      inUse: null,
      mode: "follows",
    });
    const edited = listedSkill({
      skillId: "78110f7f-3b80-443e-acbd-adaf005473ec",
      builtIn: { name: "plan", settled: "v1" },
    });
    harness.skillsRequest.mockResolvedValue({
      kind: "answered",
      status: 200,
      text: JSON.stringify({ skills: [shipped, edited] }),
    });
    const save = holdPut(harness, "skill_provider_toggle");
    render(
      <HostSkillsSegment
        {...emptySegmentProps()}
        envItems={["review", "plan"].map((name) =>
          configurationItem({
            kind: "skill_provider_toggle",
            key: `claude:builtin:${name}`,
            value: { enabled: false },
          }),
        )}
        readiness={{ ...readiness(), liveReadable: false, client: null }}
        liveState={null}
      />,
      { wrapper: harness.Wrapper },
    );
    const toggle = within(
      await screen.findByTestId(`host-skill-card-${shipped.skillId}`),
    ).getByRole("switch");
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(
      within(screen.getByTestId(`host-skill-card-${edited.skillId}`))
        .getByRole("switch")
        .getAttribute("aria-checked"),
    ).toBe("true");
    await userEvent.setup().click(toggle);
    expect(await save.reached).toEqual({
      key: "claude:builtin:review",
      value: { enabled: true },
      revision: null,
    });
    await save.finish();
  });

  it("deletes a built-in skill override when its switch returns to the environment value", async () => {
    const harness = await mountHostHarness({});
    const skill = listedSkill({
      skillId: "20b7be99-8a63-40ed-b2d0-5aa54fe7c554",
      builtIn: {
        name: "review",
        settled: "v1",
        places: [{ kind: "all_environments" }],
      },
      inUse: null,
      mode: "follows",
    });
    harness.skillsRequest.mockResolvedValue({
      kind: "answered",
      status: 200,
      text: JSON.stringify({ skills: [skill] }),
    });
    const override: HostOverrideRow = {
      hostId: localHostId,
      kind: "skill_provider_toggle",
      key: "claude:builtin:review",
      value: { enabled: false },
      revision: "7",
      updatedAt: "2026-12-18T00:00:00.000Z",
    };
    const path = `/api/v3/environments/env-a/host-overrides/${localHostId}/skill_provider_toggle`;
    const deletes: unknown[] = [];
    harness.cloudResponses.set(`DELETE ${path}`, (request) => {
      deletes.push(request.body);
      return jsonEnvironmentAnswer({});
    });
    render(
      <HostSkillsSegment
        {...emptySegmentProps()}
        readiness={{ ...readiness(), liveReadable: false, client: null }}
        liveState={null}
        overrides={[override]}
      />,
      { wrapper: harness.Wrapper },
    );
    const card = within(
      await screen.findByTestId(`host-skill-card-${skill.skillId}`),
    );
    const toggle = card.getByRole("switch", { checked: false });

    await userEvent.setup().click(toggle);
    await waitFor(() => {
      expect(deletes).toEqual([
        { key: override.key, revision: override.revision },
      ]);
    });
  });

  it("disables a following copy by name then ignores that override after an edit", async () => {
    const harness = await mountHostHarness({});
    const skillId = "20b7be99-8a63-40ed-b2d0-5aa54fe7c554";
    const builtIn = {
      name: "review",
      settled: "v1",
      places: [{ kind: "all_environments" as const }],
    };
    const shipped = listedSkill({
      skillId,
      builtIn,
      inUse: null,
      mode: "follows",
    });
    harness.skillsRequest.mockResolvedValue({
      kind: "answered",
      status: 200,
      text: JSON.stringify({ skills: [shipped] }),
    });
    const props = {
      ...emptySegmentProps(),
      readiness: { ...readiness(), liveReadable: false, client: null },
      liveState: null,
    };
    const first = holdPut(harness, "skill_provider_toggle");
    const view = render(<HostSkillsSegment {...props} />, {
      wrapper: harness.Wrapper,
    });
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("switch", {
        name: "review for Claude Code on Mock Mac",
      }),
    );
    const override: HostOverrideRow = {
      hostId: localHostId,
      kind: "skill_provider_toggle",
      key: "claude:builtin:review",
      value: { enabled: false },
      revision: "1",
      updatedAt: "2026-12-18T00:00:00.000Z",
    };
    expect(await first.reached).toEqual({
      key: override.key,
      value: override.value,
      revision: null,
    });
    await first.finish();
    view.rerender(<HostSkillsSegment {...props} overrides={[override]} />);
    expect(screen.getByRole("switch", { checked: false })).toBeTruthy();

    harness.skillsRequest.mockResolvedValue({
      kind: "answered",
      status: 200,
      text: JSON.stringify({ skills: [listedSkill({ skillId, builtIn })] }),
    });
    await harness.queryClient.refetchQueries({
      queryKey: skillStoreQueryKeys.list(TEAM_TEST_VIEWER, "env-a"),
      exact: true,
    });
    const edited = await screen.findByRole("switch", { checked: true });
    expect(screen.queryByRole("button", { name: "Use default" })).toBeNull();
    const second = holdPut(harness, "skill_provider_toggle");
    await user.click(edited);
    expect(await second.reached).toEqual({
      key: `claude:store:${skillId}`,
      value: { enabled: false },
      revision: null,
    });
    await second.finish();
  });

  it.each([
    {
      copy: "a frozen copy offline",
      mode: "frozen",
      providerId: "claude-code",
    },
    {
      copy: "a following copy renamed by the app",
      mode: "follows",
      providerId: "claude-code",
    },
    {
      copy: "a renamed copy after selecting an Antigravity account",
      mode: "follows",
      providerId: "antigravity",
    },
  ] as const)(
    "reads and disables $copy by store ID and resets it after an offline remount",
    async ({ mode, providerId }) => {
      const antigravityContext =
        providerId === "antigravity" ? managedAntigravityContext() : null;
      const liveState =
        antigravityContext?.state ?? providerStateForTest(true, true);
      const prefix = providerId === "antigravity" ? "antigravity" : "claude";
      const harness = await mountHostHarness({
        "environment.builtInSkills.list": () => ({
          outcome: "listed",
          release: "app-v2",
          skills: [{ id: "review", name: "review-v2", description: "Review" }],
        }),
        "providers.list": (raw): ProvidersListResponse =>
          raw.native === null
            ? { providers: [liveState], native: null }
            : {
                providers: [],
                native: { ok: true, kind: "skills", skills: [] },
              },
      });
      const copy = listedSkill({
        skillId: "20b7be99-8a63-40ed-b2d0-5aa54fe7c554",
        builtIn: {
          id: "review",
          name: "review",
          settled: "v1",
          places: [{ kind: "all_environments" }],
        },
        inUse: null,
        mode,
      });
      harness.skillsRequest.mockResolvedValue({
        kind: "answered",
        status: 200,
        text: JSON.stringify({ skills: [copy] }),
      });
      const opposite: HostOverrideRow = {
        hostId: localHostId,
        kind: "skill_provider_toggle",
        key: `${prefix}:builtin:review`,
        value: { enabled: false },
        revision: "7",
        updatedAt: "2026-12-18T00:00:00.000Z",
      };
      const offline = { ...readiness(), liveReadable: false, client: null };
      const props = {
        ...emptySegmentProps(),
        readiness: mode === "frozen" ? offline : readiness(),
        providerId,
        liveState,
        antigravityContext,
        antigravitySelection:
          antigravityAccountSelectionFor(antigravityContext),
      };
      const save = holdPut(harness, "skill_provider_toggle");
      const view = render(
        <HostSkillsSegment {...props} overrides={[opposite]} />,
        { wrapper: harness.Wrapper },
      );
      const user = userEvent.setup();
      const card = within(
        await screen.findByTestId(`host-skill-card-${copy.skillId}`),
      );
      const toggle = await card.findByRole("switch", { checked: true });
      expect(harness.paramsOf("environment.builtInSkills.list")).toEqual(
        mode === "frozen" ? [] : [{ environmentId: "env-a" }],
      );
      if (providerId === "antigravity") {
        await waitFor(() =>
          expect(harness.paramsOf("providers.list")).toContainEqual({
            native: {
              kind: "skills",
              providerId,
              scope: "global",
              workspaceRoot: null,
              account: { kind: "managed", profileId: "reviewer" },
            },
          }),
        );
      }
      await user.click(toggle);
      const key = `${prefix}:store:${copy.skillId}`;
      expect(await save.reached).toEqual({
        key,
        value: { enabled: false },
        revision: null,
      });
      await save.finish();

      const reset = captureSkillReset(harness);
      const callsBeforeOffline = harness.messenger.calls.length;
      const offlineSegment = (
        <HostSkillsSegment
          {...props}
          readiness={offline}
          antigravityContext={null}
          antigravitySelection={null}
          liveState={null}
          overrides={[
            { ...opposite, value: { enabled: true } },
            { ...opposite, key, revision: "1" },
          ]}
        />
      );
      view.rerender(offlineSegment);
      expect(screen.getByRole("switch", { checked: false })).toBeTruthy();
      view.unmount();
      render(offlineSegment, { wrapper: harness.Wrapper });
      expect(
        await screen.findByRole("switch", { checked: false }),
      ).toBeTruthy();
      const button = screen.getByRole("button", { name: "Use default" });
      await waitFor(() => expect(button).toHaveProperty("disabled", false));
      await user.click(button);
      await user.click(
        await screen.findByRole("button", { name: "Turn on for Mock Mac" }),
      );
      expect(await reset).toEqual({ key, revision: "1" });
      await waitFor(() => {
        const deletion = harness.queryClient
          .getMutationCache()
          .find({ mutationKey: hostOverrideMutationKeys.delete() });
        expect(deletion?.state.status).toBe("success");
      });
      expect(harness.messenger.calls).toHaveLength(callsBeforeOffline);
    },
  );

  it.each(["error", "not_served"])(
    "blocks following skill writes on catalog %s until retry resolves the rename",
    async (outcome) => {
      let reads = 0;
      const harness = await mountHostHarness({
        "environment.builtInSkills.list": () => {
          reads += 1;
          if (reads === 1) {
            if (outcome === "error") throw new Error("Catalog unavailable");
            return { outcome: "not_served" };
          }
          return {
            outcome: "listed",
            release: "app-v2",
            skills: [
              { id: "review", name: "review-v2", description: "Review" },
            ],
          };
        },
        "providers.list": () => ({
          providers: [],
          native: { ok: true, kind: "skills", skills: [] },
        }),
      });
      const copy = listedSkill({
        skillId: "20b7be99-8a63-40ed-b2d0-5aa54fe7c554",
        builtIn: { id: "review", name: "review", settled: "v1" },
        inUse: null,
        mode: "follows",
      });
      harness.skillsRequest.mockResolvedValue({
        kind: "answered",
        status: 200,
        text: JSON.stringify({
          skills: [copy, listedSkill({ skillId: "independent" })],
        }),
      });
      const save = holdPut(harness, "skill_provider_toggle");
      render(
        <HostSkillsSegment
          {...emptySegmentProps()}
          liveState={providerStateForTest(true, true)}
          readiness={readiness()}
          overrides={[
            {
              hostId: localHostId,
              kind: "skill_provider_toggle",
              key: "claude:builtin:review",
              value: { enabled: false },
              revision: "7",
              updatedAt: "2026-12-18T00:00:00.000Z",
            },
          ]}
        />,
        { wrapper: harness.Wrapper },
      );
      const error = "Couldn't read this host's built-in skills.";
      expect(await screen.findByText(error)).toBeTruthy();
      const toggle = screen.getByRole("switch", {
        name: "review for Claude Code on Mock Mac",
      });
      expect(toggle).toHaveProperty("disabled", true);
      expect(
        screen.getByRole("button", { name: "Use default" }),
      ).toHaveProperty("disabled", true);
      expect(
        screen.getByRole("switch", {
          name: "independent for Claude Code on Mock Mac",
        }),
      ).toHaveProperty("disabled", false);
      const user = userEvent.setup();
      await user.click(screen.getByRole("button", { name: "Retry" }));
      await waitFor(() => expect(toggle).toHaveProperty("disabled", false));
      expect(screen.queryByText(error)).toBeNull();
      expect(toggle.getAttribute("aria-checked")).toBe("true");
      await user.click(toggle);
      expect(await save.reached).toEqual({
        key: `claude:store:${copy.skillId}`,
        value: { enabled: false },
        revision: null,
      });
      await save.finish();
    },
  );

  it("gates a narrowed copy reset through a held and failed identity read", async () => {
    const harness = await mountHostHarness({});
    const narrowed = listedSkill({
      skillId: "78110f7f-3b80-443e-acbd-adaf005473ec",
      builtIn: {
        name: "review",
        settled: "v1",
        places: [{ kind: "factory", taskId: "task", name: "Task" }],
      },
      inUse: null,
      mode: "follows",
    });
    harness.skillsRequest.mockResolvedValue({
      kind: "answered",
      status: 200,
      text: JSON.stringify({ skills: [narrowed] }),
    });
    const stored: HostOverrideRow = {
      hostId: localHostId,
      kind: "skill_provider_toggle",
      key: `claude:store:${narrowed.skillId}`,
      value: { enabled: false },
      revision: "4",
      updatedAt: "2026-12-18T00:00:00.000Z",
    };
    const reset = captureSkillReset(harness);
    render(
      <HostSkillsSegment
        {...emptySegmentProps()}
        readiness={{ ...readiness(), liveReadable: false, client: null }}
        liveState={null}
        overrides={[
          stored,
          { ...stored, key: "claude:builtin:review", value: { enabled: true } },
          {
            ...stored,
            kind: "host_skill",
            key: "claude:independent",
            value: { enabled: true, origin: "added" },
          },
        ]}
      />,
      { wrapper: harness.Wrapper },
    );
    const card = within(
      await screen.findByTestId(`host-skill-card-${narrowed.skillId}`),
    );
    const toggle = card.getByRole("switch", { checked: false });
    const button = card.getByRole("button", { name: "Use default" });
    const local = screen.getByRole("switch", {
      name: "independent for Claude Code on Mock Mac",
    });
    const held = Promise.withResolvers<void>();
    harness.skillsRequest.mockImplementationOnce(async () => {
      await held.promise;
      throw new Error("Skill store is unavailable");
    });
    const refresh = harness.queryClient.refetchQueries({
      queryKey: skillStoreQueryKeys.list(TEAM_TEST_VIEWER, "env-a"),
      exact: true,
    });
    await waitFor(() => expect(toggle).toHaveProperty("disabled", true));
    expect(button).toHaveProperty("disabled", true);
    expect(local).toHaveProperty("disabled", false);
    held.resolve();
    await refresh;
    expect(
      await screen.findByText("Couldn't read Acme's skills."),
    ).toBeTruthy();
    expect(toggle).toHaveProperty("disabled", true);
    expect(button).toHaveProperty("disabled", true);
    expect(local).toHaveProperty("disabled", false);

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(button).toHaveProperty("disabled", false));
    await user.click(button);
    await user.click(
      await screen.findByRole("button", { name: "Turn on for Mock Mac" }),
    );
    expect(await reset).toEqual({
      key: stored.key,
      revision: stored.revision,
    });
  });

  it("keeps folder and host-added skills visible while environment skills fail and retry", async () => {
    const harness = await mountHostHarness({
      "providers.list": (raw): ProvidersListResponse =>
        raw.native !== null && raw.native.kind === "skills"
          ? {
              providers: [],
              native: {
                ok: true,
                kind: "skills",
                skills: [
                  {
                    name: "visible-folder-skill",
                    description: "Folder skill",
                    path: "/skills/visible-folder-skill",
                    source: "provider",
                  },
                ],
              },
            }
          : { providers: [providerStateForTest(true, true)], native: null },
    });
    harness.skillsRequest.mockRejectedValueOnce(
      new Error("Skill store is unavailable"),
    );
    const added: HostOverrideRow = {
      hostId: localHostId,
      kind: "host_skill",
      key: "claude:host-added-visible",
      value: { enabled: true, origin: "added" },
      revision: "2",
      updatedAt: "2026-12-18T00:00:00.000Z",
    };
    render(
      <HostSkillsSegment
        {...emptySegmentProps()}
        readiness={readiness()}
        liveState={providerStateForTest(true, true)}
        overrides={[added]}
      />,
      { wrapper: harness.Wrapper },
    );

    const error = "Couldn't read Acme's skills.";
    expect(await screen.findByText(error)).toBeTruthy();
    expect(
      await screen.findByTestId("host-local-skill-visible-folder-skill"),
    ).toBeTruthy();
    expect(screen.getByText("host-added-visible")).toBeTruthy();
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("cloud-visible-skill")).toBeTruthy();
    expect(screen.queryByText(error)).toBeNull();
  });

  it("retires a missing plugin removal target and refuses an invalidated toggle", async () => {
    const alpha = plugin("alpha");
    let plugins = [alpha, plugin("beta")];
    const harness = await mountHostHarness({
      "providers.list": (raw): ProvidersListResponse =>
        raw.native !== null && raw.native.kind === "plugins"
          ? { providers: [], native: { ok: true, kind: "plugins", plugins } }
          : { providers: [providerStateForTest(true, true)], native: null },
    });
    render(<HostPluginsSegment {...pluginProps()} />, {
      wrapper: harness.Wrapper,
    });
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "Remove beta" }),
    );
    expect(await screen.findByRole("dialog")).toBeTruthy();

    const list = {
      queryKey: providersNativeQueryKeys.pluginsList(localHostId, globalList),
      exact: true,
    };
    plugins = [alpha];
    await harness.queryClient.refetchQueries(list);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await harness.queryClient.invalidateQueries({
      ...list,
      refetchType: "none",
    });
    await user.click(screen.getByRole("switch", { name: "Disable alpha" }));
    expect(await screen.findByText("Couldn't update plugins.")).toBeTruthy();
    expect(harness.paramsOf("providers.nativeMutate")).toEqual([]);
  });

  it.each([
    { failure: "a lost reply", mark: markMayHaveReachedHost },
    { failure: "a post-write RPC error envelope", mark: markTargetAnswer },
  ])(
    "awaits the scoped plugin list after $failure before checking a queued toggle",
    async ({ mark }) => {
      const firstReached = Promise.withResolvers<void>();
      const releaseFirst = Promise.withResolvers<void>();
      const refreshReached = Promise.withResolvers<void>();
      const releaseRefresh = Promise.withResolvers<void>();
      const alpha = plugin("alpha");
      const beta = plugin("beta");
      const failure = new HostRpcError({
        code: "RPC_ERROR",
        message: "No updated plugin list",
        requestId: "plugin-toggle",
        method: "providers.nativeMutate",
        fatalDetails: null,
      });
      mark(failure);
      let listReads = 0;
      const toggled: string[] = [];
      const harness = await mountHostHarness({
        "providers.list": async (raw): Promise<ProvidersListResponse> => {
          if (raw.native === null || raw.native.kind !== "plugins") {
            return {
              providers: [providerStateForTest(true, true)],
              native: null,
            };
          }
          listReads += 1;
          if (listReads > 1) {
            refreshReached.resolve();
            await releaseRefresh.promise;
          }
          const plugins =
            listReads === 1
              ? [alpha, beta]
              : [
                  { ...alpha, enabled: false },
                  { ...beta, readOnly: true },
                ];
          return {
            providers: [],
            native: { ok: true, kind: "plugins", plugins },
          };
        },
        "providers.nativeMutate": async (raw) => {
          if (
            raw.mutation.kind !== "plugins" ||
            raw.mutation.mutation.action !== "setEnabled"
          ) {
            throw new Error("Expected a plugin toggle");
          }
          toggled.push(raw.mutation.mutation.id);
          firstReached.resolve();
          await releaseFirst.promise;
          throw failure;
        },
      });
      render(<HostPluginsSegment {...pluginProps()} />, {
        wrapper: harness.Wrapper,
      });
      const user = userEvent.setup();
      await user.click(
        await screen.findByRole("switch", { name: "Disable alpha" }),
      );
      await firstReached.promise;
      await user.click(screen.getByRole("switch", { name: "Disable beta" }));
      releaseFirst.resolve();
      await refreshReached.promise;
      expect(await screen.findByText(failure.message)).toBeTruthy();
      const writes = { mutationKey: providersMutationKeys.pluginsMutate() };
      expect(harness.queryClient.isMutating(writes)).toBe(2);
      expect(toggled).toEqual([alpha.id]);

      releaseRefresh.resolve();
      expect(await screen.findByText("Couldn't update plugins.")).toBeTruthy();
      await waitFor(() =>
        expect(harness.queryClient.isMutating(writes)).toBe(0),
      );
      expect(screen.getByRole("switch", { name: "Enable alpha" })).toBeTruthy();
      expect(screen.queryByRole("switch", { name: "Disable beta" })).toBeNull();
      expect(toggled).toEqual([alpha.id]);
      expect(listReads).toBe(2);
    },
  );
});

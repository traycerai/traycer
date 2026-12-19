import "../../../../../../__tests__/test-browser-apis";
import {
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
import type { HostRpcRegistry } from "@/lib/host";
import { jsonEnvironmentAnswer } from "../../../../../../__tests__/create-fake-runner-host";
import { listedSkill } from "@/components/settings/skill-store/__tests__/skill-store-test-support";
import { hostOverrideMutationKeys } from "@/lib/query-keys/host-override-keys";
import { providersNativeQueryKeys } from "@/lib/query-keys/providers-native-query-keys";
import { HostConnectorsSegment } from "@/components/settings/hosts/tabs/providers/host-connectors-segment";
import { HostSkillsSegment } from "@/components/settings/hosts/tabs/providers/host-skills-segment";
import { HostPluginsSegment } from "@/components/settings/hosts/tabs/providers/host-plugins-segment";
import {
  admitCurrentUserToTeamWindow,
  mountSignedInTeamPage,
  poolSource,
  requireTeamEnvironmentAuthnBinding,
  requireTeamHostClient,
  resetTeamPageHarness,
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
} from "@traycer/protocol/host";
import { handlers as providerHandlers } from "@/components/settings/environment/__tests__/team-providers-test-support";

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
  vi.spyOn(harness.auth, "skillsRequest").mockResolvedValue({
    kind: "answered",
    status: 200,
    text: JSON.stringify({
      skills: [listedSkill({ skillId: "cloud-visible-skill" })],
    }),
  });
  return harness;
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

function holdAdd(
  harness: TeamPageHarness,
  kind: "host_mcp_server" | "host_skill",
) {
  const held = Promise.withResolvers<void>();
  const reached = Promise.withResolvers<void>();
  harness.cloudResponses.set(
    `PUT /api/v3/environments/env-a/host-overrides/${localHostId}/${kind}`,
    async ({ body }) => {
      reached.resolve();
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
          .find({ mutationKey: hostOverrideMutationKeys.put() });
        expect(save?.state.status).toBe("success");
      });
    },
  };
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
    const save = holdAdd(harness, "host_mcp_server");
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
    const save = holdAdd(harness, "host_skill");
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
    await save.reached;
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
});

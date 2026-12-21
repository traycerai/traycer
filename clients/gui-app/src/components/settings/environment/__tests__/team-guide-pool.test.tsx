import "../../../../../__tests__/test-browser-apis";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EditorView } from "@uiw/react-codemirror";
import type { ReactNode } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { settleProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { TeamGuide } from "@/components/settings/environment/team-guide";
import {
  ConfigurationSourceContext,
  type ConfigurationSource,
} from "@/components/settings/environment/configuration-source";
import type { HostRpcRegistry } from "@/lib/host";
import { queryClient } from "@/lib/query-client";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  negotiateMethodsOn,
  reachableHost,
  teamEnvironments,
} from "./mcp-skills-test-support";
import {
  hostIdsOf,
  mountTeamPageOnPoolBuild,
  poolSource,
  requireTeamHostClient,
  resetTeamPageHarness,
} from "./team-configuration-test-support";

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => requireTeamHostClient(),
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => "user-me",
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === null
      ? null
      : requireTeamHostClient().createRequesterForHostId(hostId),
}));

beforeAll(() => {
  settleProcessHostRpcTierPlan(poolEntry);
});
afterEach(() => {
  cleanup();
  resetTeamPageHarness();
  resetNegotiatedManifests();
  queryClient.clear();
  useSelectionAuthorityStore.getState().reset();
  useSettingsEnvironmentPickStore.setState({ pick: null });
});

const VERSION = { major: 1, minor: 0 };
const UNSET_LINE =
  "Acme's agents use the default selection guide until someone saves one.";
const guideMethods = [
  "environment.configuration.guide.get",
  "environment.configuration.guide.set",
  "environment.configuration.guide.reset",
] as const;

function hostHas(hostId: string, methods: readonly string[]): void {
  negotiateMethodsOn(
    hostId,
    Object.fromEntries(methods.map((method) => [method, VERSION])),
  );
}

function guideEditor(): EditorView {
  const input = document.querySelector<HTMLElement>(
    "[data-testid='team-guide-input']",
  );
  if (input === null) throw new Error("guide editor not rendered");
  const view = EditorView.findFromDOM(input);
  if (view === null) throw new Error("no CodeMirror view");
  return view;
}

function replaceText(text: string): void {
  act(() => {
    const view = guideEditor();
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: text },
    });
  });
}

function handlers(options: {
  readonly hosts: readonly (typeof reachableHost)[];
  readonly get: MockHandlerMap<HostRpcRegistry>["environment.configuration.guide.get"];
  readonly set?: MockHandlerMap<HostRpcRegistry>["environment.configuration.guide.set"];
  readonly reset?: MockHandlerMap<HostRpcRegistry>["environment.configuration.guide.reset"];
}): MockHandlerMap<HostRpcRegistry> {
  return {
    "environment.configuration.guide.get": options.get,
    "environment.configuration.guide.set":
      options.set ?? (() => ({ outcome: "set" })),
    "environment.configuration.guide.reset":
      options.reset ?? (() => ({ outcome: "reset" })),
    "environment.host.list": () => ({ hosts: [...options.hosts] }),
    "environment.list": () => teamEnvironments,
  };
}

describe("TeamGuide on a pool build", () => {
  it("reads the unset revision and saves on the selected serving host", async () => {
    hostHas(POOL_HOST_ID, guideMethods);
    hostHas(reachableHost.hostId, guideMethods);
    const secondHost = {
      ...reachableHost,
      hostId: mockRemoteHostEntry.hostId,
      hostLabel: "Studio",
    };
    hostHas(secondHost.hostId, guideMethods);
    let saved: string | null = null;
    const harness = mountTeamPageOnPoolBuild(
      poolSource("editor"),
      handlers({
        hosts: [reachableHost, secondHost],
        get: () =>
          saved !== null
            ? { outcome: "ok", text: saved, revision: "rev-saved" }
            : { outcome: "unset", revision: "rev-empty" },
        set: ({ text }) => {
          saved = text;
          return { outcome: "set" };
        },
      }),
    );
    render(<TeamGuide />, { wrapper: harness.Wrapper });
    await userEvent.click(
      await screen.findByRole("button", { name: "Write one" }),
    );
    replaceText("Prefer sonnet");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(harness.paramsOf("environment.configuration.guide.set")).toEqual([
        {
          environmentId: "env-a",
          text: "Prefer sonnet",
          revision: "rev-empty",
        },
      ]),
    );
    await waitFor(() =>
      expect(hostIdsOf(harness, "environment.configuration.guide.get")).toEqual(
        [reachableHost.hostId, reachableHost.hostId],
      ),
    );
    expect(hostIdsOf(harness, "environment.configuration.guide.set")).toEqual([
      reachableHost.hostId,
    ]);
    await userEvent.click(
      screen.getByRole("combobox", { name: "Use another host" }),
    );
    await userEvent.click(
      within(await screen.findByRole("dialog")).getByText("Studio"),
    );
    await waitFor(() => {
      expect(guideEditor().state.doc.toString()).toBe("Prefer sonnet");
    });
    expect(
      hostIdsOf(harness, "environment.configuration.guide.get").at(-1),
    ).toBe(secondHost.hostId);
  });

  it("uses the host's separate set and reset capabilities", async () => {
    negotiateMethodsOn(POOL_HOST_ID, {});
    hostHas(reachableHost.hostId, [
      "environment.configuration.guide.get",
      "environment.configuration.guide.set",
    ]);
    const harness = mountTeamPageOnPoolBuild(
      poolSource("editor"),
      handlers({
        hosts: [reachableHost],
        get: () => ({
          outcome: "ok",
          text: "Prefer sonnet",
          revision: "rev-visible",
        }),
      }),
    );
    render(<TeamGuide />, { wrapper: harness.Wrapper });
    await screen.findByTestId("team-guide-input");
    expect(
      screen.getByTestId("team-guide-revert").hasAttribute("disabled"),
    ).toBe(true);
    replaceText("Prefer opus");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(harness.paramsOf("environment.configuration.guide.set")).toEqual([
        {
          environmentId: "env-a",
          text: "Prefer opus",
          revision: "rev-visible",
        },
      ]),
    );
    expect(hostIdsOf(harness, "environment.configuration.guide.reset")).toEqual(
      [],
    );
  });

  it("keeps the guide read-only when the serving host supports reset but not set", async () => {
    negotiateMethodsOn(POOL_HOST_ID, {});
    hostHas(reachableHost.hostId, [
      "environment.configuration.guide.get",
      "environment.configuration.guide.reset",
    ]);
    const harness = mountTeamPageOnPoolBuild(
      poolSource("editor"),
      handlers({
        hosts: [reachableHost],
        get: () => ({
          outcome: "ok",
          text: "Prefer sonnet",
          revision: "rev-reset",
        }),
      }),
    );
    render(<TeamGuide />, { wrapper: harness.Wrapper });
    expect(await screen.findByTestId("team-guide-read-only")).toBeTruthy();
    expect(screen.queryByTestId("team-guide-revert")).toBeNull();
    expect(hostIdsOf(harness, "environment.configuration.guide.set")).toEqual(
      [],
    );
    expect(hostIdsOf(harness, "environment.configuration.guide.reset")).toEqual(
      [],
    );
  });

  it("does not offer a picker when no eligible host is available", async () => {
    negotiateMethodsOn(POOL_HOST_ID, {});
    const harness = mountTeamPageOnPoolBuild(
      poolSource("editor"),
      handlers({
        hosts: [],
        get: () => ({ outcome: "not_served" }),
      }),
    );
    render(<TeamGuide />, { wrapper: harness.Wrapper });
    expect(
      await screen.findByText("The guide needs a host running Acme."),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Pick one." })).toBeNull();
    expect(hostIdsOf(harness, "environment.configuration.guide.get")).toEqual(
      [],
    );
  });

  it("shows a conflict, rereads the newer revision and resets on the same host", async () => {
    hostHas(POOL_HOST_ID, guideMethods);
    hostHas(reachableHost.hostId, guideMethods);
    let current = {
      text: "Original",
      revision: "rev-1",
    };
    const harness = mountTeamPageOnPoolBuild(
      poolSource("editor"),
      handlers({
        hosts: [reachableHost],
        get: () => ({ outcome: "ok", ...current }),
        set: () => {
          current = { text: "Changed elsewhere", revision: "rev-2" };
          return { outcome: "conflict" };
        },
        reset: () => {
          current = { text: "Generated default", revision: "rev-default" };
          return { outcome: "reset" };
        },
      }),
    );
    render(<TeamGuide />, { wrapper: harness.Wrapper });
    await screen.findByTestId("team-guide-input");
    replaceText("My change");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(
      await screen.findByText("Changed by another member a moment ago"),
    ).toBeTruthy();
    await waitFor(() => {
      expect(guideEditor().state.doc.toString()).toBe("Changed elsewhere");
    });
    expect(harness.paramsOf("environment.configuration.guide.set")).toEqual([
      { environmentId: "env-a", text: "My change", revision: "rev-1" },
    ]);
    await userEvent.click(await screen.findByTestId("team-guide-revert"));
    await userEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Reset to default",
      }),
    );
    await waitFor(() =>
      expect(harness.paramsOf("environment.configuration.guide.reset")).toEqual(
        [{ environmentId: "env-a" }],
      ),
    );
    await waitFor(() =>
      expect(guideEditor().state.doc.toString()).toBe("Generated default"),
    );
    expect(hostIdsOf(harness, "environment.configuration.guide.set")).toEqual([
      reachableHost.hostId,
    ]);
    expect(hostIdsOf(harness, "environment.configuration.guide.reset")).toEqual(
      [reachableHost.hostId],
    );
    expect(hostIdsOf(harness, "environment.configuration.guide.get")).toEqual([
      reachableHost.hostId,
      reachableHost.hostId,
      reachableHost.hostId,
    ]);
  });

  it("keeps an in-flight save bound to its original environment when the page switches", async () => {
    negotiateMethodsOn(POOL_HOST_ID, {});
    hostHas(reachableHost.hostId, [
      "environment.configuration.guide.get",
      "environment.configuration.guide.set",
    ]);
    const saveAnswer = Promise.withResolvers<{
      readonly outcome: "conflict";
    }>();
    const harness = mountTeamPageOnPoolBuild(
      poolSource("editor"),
      handlers({
        hosts: [reachableHost],
        get: (params) => ({
          outcome: "ok",
          text: params.environmentId,
          revision: `revision-${params.environmentId}`,
        }),
        set: () => saveAnswer.promise,
      }),
    );
    let source: ConfigurationSource = poolSource("editor");
    const Wrapper = (props: { readonly children: ReactNode }) => (
      <harness.Wrapper>
        <ConfigurationSourceContext.Provider value={source}>
          {props.children}
        </ConfigurationSourceContext.Provider>
      </harness.Wrapper>
    );
    const view = render(<TeamGuide />, { wrapper: Wrapper });
    await screen.findByTestId("team-guide-input");
    replaceText("Save to env-a");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(harness.paramsOf("environment.configuration.guide.set")).toEqual([
        {
          environmentId: "env-a",
          text: "Save to env-a",
          revision: "revision-env-a",
        },
      ]),
    );
    if (source.kind !== "pool")
      throw new Error("guide source must be a pool environment");
    source = { ...source, environmentId: "env-b", roomId: "room-b" };
    view.rerender(<TeamGuide />);
    await screen.findByTestId("team-guide-input");
    expect(guideEditor().state.doc.toString()).toBe("env-b");
    replaceText("Draft in env-b");
    const settled = Promise.withResolvers<void>();
    const unsubscribe = harness.queryClient
      .getMutationCache()
      .subscribe((event) => {
        if (event.type === "updated" && event.action.type === "success") {
          unsubscribe();
          settled.resolve();
        }
      });
    await act(async () => {
      saveAnswer.resolve({ outcome: "conflict" });
      await settled.promise;
    });
    expect(
      screen.queryByText("Changed by another member a moment ago"),
    ).toBeNull();
    expect(guideEditor().state.doc.toString()).toBe("Draft in env-b");
    expect(harness.paramsOf("environment.configuration.guide.set")).toEqual([
      {
        environmentId: "env-a",
        text: "Save to env-a",
        revision: "revision-env-a",
      },
    ]);
  });

  it("shows the host picker when the selected host does not serve the guide", async () => {
    negotiateMethodsOn(POOL_HOST_ID, {});
    hostHas(reachableHost.hostId, ["environment.configuration.guide.get"]);
    hostHas("host-b", ["environment.configuration.guide.get"]);
    const secondHost = {
      ...reachableHost,
      hostId: "host-b",
      hostLabel: "Studio",
    };
    let reads = 0;
    const harness = mountTeamPageOnPoolBuild(
      poolSource("editor"),
      handlers({
        hosts: [reachableHost, secondHost],
        get: () => {
          reads += 1;
          return reads === 1
            ? { outcome: "not_served" }
            : { outcome: "ok", text: "Studio guide", revision: "rev-studio" };
        },
      }),
    );
    render(<TeamGuide />, { wrapper: harness.Wrapper });
    const pick = await screen.findByRole("button", { name: "Pick one." });
    await userEvent.click(pick);
    const dialog = await screen.findByRole("dialog", {
      name: "Use another host",
    });
    await userEvent.click(within(dialog).getByText("Studio"));
    expect(
      (await screen.findByTestId("team-guide-read-only")).textContent,
    ).toContain("Studio guide");
    expect(hostIdsOf(harness, "environment.configuration.guide.get")).toEqual([
      reachableHost.hostId,
      "host-b",
    ]);
  });

  it("hides write controls from viewers of an unset guide", async () => {
    negotiateMethodsOn(POOL_HOST_ID, {});
    hostHas(reachableHost.hostId, guideMethods);
    const harness = mountTeamPageOnPoolBuild(
      poolSource("viewer"),
      handlers({
        hosts: [reachableHost],
        get: () => ({ outcome: "unset", revision: "rev-empty" }),
      }),
    );
    render(<TeamGuide />, { wrapper: harness.Wrapper });
    const line = await screen.findByText(UNSET_LINE);
    expect(line.getAttribute("role")).toBe("status");
    expect(screen.queryByRole("button", { name: "Write one" })).toBeNull();
    expect(hostIdsOf(harness, "environment.configuration.guide.get")).toEqual([
      reachableHost.hostId,
    ]);
  });
});

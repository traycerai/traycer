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
import { toast } from "sonner";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { settleProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { TeamGuide } from "@/components/settings/environment/team-guide";
import { environmentCloudQuery } from "@/hooks/environment/use-environment-cloud";
import {
  ConfigurationSourceContext,
  type ConfigurationSource,
} from "@/components/settings/environment/configuration-source";
import type { HostRpcRegistry } from "@/lib/host";
import { queryClient } from "@/lib/query-client";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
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
  type TeamPageHarness,
} from "./team-configuration-test-support";

const guideViewer = vi.hoisted(() => ({ id: "" }));
let viewerSequence = 0;

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => requireTeamHostClient(),
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => guideViewer.id,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === null
      ? null
      : requireTeamHostClient().createRequesterForHostId(hostId),
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), message: vi.fn() },
}));

beforeAll(() => {
  settleProcessHostRpcTierPlan(poolEntry);
});
beforeEach(() => {
  viewerSequence += 1;
  guideViewer.id = `guide-test-${viewerSequence}`;
});
afterEach(() => {
  cleanup();
  resetTeamPageHarness();
  resetNegotiatedManifests();
  queryClient.clear();
  useSelectionAuthorityStore.getState().reset();
  useSettingsEnvironmentPickStore.setState({ pick: null });
  vi.mocked(toast.error).mockClear();
});

const VERSION = { major: 1, minor: 0 };
const secondHost = {
  ...reachableHost,
  hostId: mockRemoteHostEntry.hostId,
  hostLabel: "Studio",
};
const GUIDE_GET_V11 = { major: 1, minor: 1 };
const UNSET_LINE =
  "Acme's agents use the default selection guide until someone saves one.";
const guideWrites = [
  "environment.configuration.guide.set",
  "environment.configuration.guide.reset",
] as const;

function hostHas(hostId: string, methods: readonly string[]): void {
  negotiateMethodsOn(
    hostId,
    Object.fromEntries(methods.map((method) => [method, VERSION])),
  );
}

function hostHasGuideV11(
  hostId: string,
  writes: readonly (typeof guideWrites)[number][],
): void {
  negotiateMethodsOn(hostId, {
    "environment.configuration.guide.get": GUIDE_GET_V11,
    ...Object.fromEntries(writes.map((method) => [method, VERSION])),
  });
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

async function confirmReset(): Promise<void> {
  await userEvent.click(await screen.findByTestId("team-guide-revert"));
  await userEvent.click(
    within(await screen.findByRole("dialog")).getByRole("button", {
      name: "Reset to default",
    }),
  );
}

function guideQueryKey(hostId: string, environmentId: string) {
  return [
    ...hostQueryKeys.method<
      HostRpcRegistry,
      "environment.configuration.guide.get"
    >(hostId, "environment.configuration.guide.get", { environmentId }),
    guideViewer.id,
  ];
}

async function refetchHostInventory(harness: TeamPageHarness): Promise<void> {
  await harness.queryClient.refetchQueries({
    queryKey: environmentCloudQuery(
      "environment.host.list",
      { environmentId: "env-a" },
      guideViewer.id,
      [],
    ).queryKey,
    exact: true,
  });
}

function guideRpcFailure(requestId: string, method: string): HostRpcError {
  return new HostRpcError({
    code: "RPC_ERROR",
    message: "The computer did not answer the guide request.",
    requestId,
    method,
    fatalDetails: null,
  });
}

function mutationSettlement(harness: TeamPageHarness, id: number | null) {
  const settled = Promise.withResolvers<"success" | "error">();
  const unsubscribe = harness.queryClient
    .getMutationCache()
    .subscribe((event) => {
      if (
        event.type !== "updated" ||
        (id !== null && event.mutation.mutationId !== id)
      )
        return;
      if (event.action.type === "error" || event.action.type === "success") {
        unsubscribe();
        settled.resolve(event.action.type);
      }
    });
  return settled.promise;
}

function nextAutomaticGuideRead(
  harness: TeamPageHarness,
  hostId: string,
  environmentId: string,
): Promise<void> {
  const query = harness.queryClient.getQueryCache().find({
    queryKey: guideQueryKey(hostId, environmentId),
    exact: true,
  });
  if (query === undefined) throw new Error("guide query was not mounted");
  const previousUpdates = query.state.dataUpdateCount;
  const settled = Promise.withResolvers<void>();
  const unsubscribe = harness.queryClient.getQueryCache().subscribe((event) => {
    if (
      event.type === "updated" &&
      event.query.queryHash === query.queryHash &&
      event.action.type === "success" &&
      event.action.manual !== true &&
      event.query.state.dataUpdateCount > previousUpdates
    ) {
      unsubscribe();
      settled.resolve();
    }
  });
  return settled.promise;
}

function retainFirstGuide(harness: TeamPageHarness): void {
  // The harness normally evicts a query as soon as the last observer leaves.
  harness.queryClient.setQueryDefaults(
    guideQueryKey(reachableHost.hostId, "env-a"),
    { gcTime: Infinity },
  );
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
  it("saves the current guide on its serving host and reads it on a second computer", async () => {
    hostHasGuideV11(POOL_HOST_ID, guideWrites);
    hostHasGuideV11(reachableHost.hostId, guideWrites);
    hostHasGuideV11(secondHost.hostId, guideWrites);
    let current = { text: "Generated default", revision: "rev-generated" };
    const harness = mountTeamPageOnPoolBuild(
      poolSource("editor"),
      handlers({
        hosts: [reachableHost, secondHost],
        get: () => ({ outcome: "ok", ...current }),
        set: (params) => {
          current = { text: params.text, revision: "rev-saved" };
          return { outcome: "set" };
        },
      }),
    );
    render(<TeamGuide />, { wrapper: harness.Wrapper });
    await screen.findByTestId("team-guide-input");
    replaceText("Prefer sonnet");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(harness.paramsOf("environment.configuration.guide.set")).toEqual([
        {
          environmentId: "env-a",
          text: "Prefer sonnet",
          revision: "rev-generated",
        },
      ]),
    );
    await waitFor(() =>
      expect(guideEditor().state.doc.toString()).toBe("Prefer sonnet"),
    );
    expect(hostIdsOf(harness, "environment.configuration.guide.get")).toEqual([
      reachableHost.hostId,
      reachableHost.hostId,
    ]);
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

  it("restores a remote computer's draft and base when it becomes reachable again", async () => {
    hostHasGuideV11(reachableHost.hostId, guideWrites);
    const hosts = [reachableHost];
    let current = { text: "Original guide", revision: "rev-A" };
    const harness = mountTeamPageOnPoolBuild(
      poolSource("editor"),
      handlers({
        hosts,
        get: () => ({ outcome: "ok", ...current }),
        set: () => ({ outcome: "conflict" }),
      }),
    );
    render(<TeamGuide />, { wrapper: harness.Wrapper });
    await screen.findByTestId("team-guide-input");
    replaceText("Local draft");

    hosts[0] = { ...reachableHost, reachable: false };
    await refetchHostInventory(harness);
    await screen.findByText("No host running Acme can be reached.");
    expect(screen.queryByTestId("team-guide-input")).toBeNull();

    current = { text: "Updated while away", revision: "rev-A2" };
    hosts[0] = reachableHost;
    await refetchHostInventory(harness);
    await screen.findByTestId("team-guide-input");
    expect(guideEditor().state.doc.toString()).toBe("Local draft");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Showing the saved guide.");
    expect(guideEditor().state.doc.toString()).toBe("Updated while away");
    expect(harness.paramsOf("environment.configuration.guide.set")).toEqual([
      { environmentId: "env-a", text: "Local draft", revision: "rev-A" },
    ]);
    expect(hostIdsOf(harness, "environment.configuration.guide.set")).toEqual([
      reachableHost.hostId,
    ]);
  });

  it("keeps A's draft across its temporary disconnect without showing or sending it on B", async () => {
    hostHasGuideV11(POOL_HOST_ID, guideWrites);
    hostHasGuideV11(reachableHost.hostId, guideWrites);
    hostHasGuideV11(secondHost.hostId, guideWrites);
    const unavailableA = { ...reachableHost, reachable: false };
    const hosts = [reachableHost];
    let current = { text: "A guide", revision: "rev-A" };
    const harness = mountTeamPageOnPoolBuild(
      poolSource("editor"),
      handlers({
        hosts,
        get: () => ({ outcome: "ok", ...current }),
        set: (params) => {
          if (params.text === "Draft written on B") {
            current = { text: "Draft written on B", revision: "rev-B2" };
            return { outcome: "set" };
          }
          return { outcome: "conflict" };
        },
      }),
    );
    retainFirstGuide(harness);
    render(<TeamGuide />, { wrapper: harness.Wrapper });
    await screen.findByTestId("team-guide-input");
    replaceText("Draft written on A");

    current = { text: "B guide", revision: "rev-B" };
    hosts.splice(0, hosts.length, unavailableA, secondHost);
    await refetchHostInventory(harness);
    await waitFor(() =>
      expect(guideEditor().state.doc.toString()).toBe("B guide"),
    );
    expect(
      screen.getByRole("button", { name: "Save" }).hasAttribute("disabled"),
    ).toBe(true);
    replaceText("Draft written on B");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(
        harness.queryClient.getQueryData(
          guideQueryKey(secondHost.hostId, "env-a"),
        ),
      ).toEqual({
        outcome: "ok",
        text: "Draft written on B",
        revision: "rev-B2",
      }),
    );

    current = { text: "A changed elsewhere", revision: "rev-A2" };
    hosts.splice(0, hosts.length, reachableHost);
    await refetchHostInventory(harness);
    await waitFor(() =>
      expect(guideEditor().state.doc.toString()).toBe("Draft written on A"),
    );
    await harness.queryClient.refetchQueries({
      queryKey: guideQueryKey(reachableHost.hostId, "env-a"),
      exact: true,
    });
    expect(guideEditor().state.doc.toString()).toBe("Draft written on A");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Changed by another member a moment ago");
    await screen.findByText("Showing the saved guide.");
    expect(harness.paramsOf("environment.configuration.guide.set")).toEqual([
      { environmentId: "env-a", text: "Draft written on B", revision: "rev-B" },
      { environmentId: "env-a", text: "Draft written on A", revision: "rev-A" },
    ]);
    expect(hostIdsOf(harness, "environment.configuration.guide.set")).toEqual([
      secondHost.hostId,
      reachableHost.hostId,
    ]);
    const guideHosts = hostIdsOf(
      harness,
      "environment.configuration.guide.get",
    );
    const bRead = guideHosts.indexOf(secondHost.hostId);
    const restoredARead = guideHosts.lastIndexOf(reachableHost.hostId);
    expect(bRead).toBeGreaterThanOrEqual(0);
    expect(restoredARead).toBeGreaterThan(bRead);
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

  it("keeps a dirty draft through a peer read, then shows the winner and restores the draft after conflict", async () => {
    hostHasGuideV11(POOL_HOST_ID, guideWrites);
    hostHasGuideV11(reachableHost.hostId, guideWrites);
    const peer = {
      outcome: "ok",
      text: "Changed elsewhere",
      revision: "rev-2",
    } as const;
    const held = Promise.withResolvers<typeof peer>();
    const started = Promise.withResolvers<void>();
    let initial = true;
    const harness = mountTeamPageOnPoolBuild(
      poolSource("editor"),
      handlers({
        hosts: [reachableHost],
        get: () => {
          if (initial) {
            initial = false;
            return { outcome: "ok", text: "Original", revision: "rev-1" };
          }
          started.resolve();
          return held.promise;
        },
        set: () => ({ outcome: "conflict" }),
      }),
    );
    render(<TeamGuide />, { wrapper: harness.Wrapper });
    await screen.findByTestId("team-guide-input");
    const editor = guideEditor();
    const refresh = harness.queryClient.refetchQueries({
      queryKey: guideQueryKey(reachableHost.hostId, "env-a"),
      exact: true,
    });
    await started.promise;
    replaceText("My change");
    await act(async () => {
      held.resolve(peer);
      await refresh;
    });
    expect(guideEditor()).toBe(editor);
    expect(guideEditor().state.doc.toString()).toBe("My change");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(
      await screen.findByText("Changed by another member a moment ago"),
    ).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByText("Showing the saved guide.")).toBeTruthy();
      expect(guideEditor().state.doc.toString()).toBe("Changed elsewhere");
    });
    await userEvent.click(
      screen.getByRole("button", { name: "Restore my draft" }),
    );
    expect(guideEditor().state.doc.toString()).toBe("My change");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    const accept = await screen.findByRole("button", {
      name: "Use saved guide",
    });
    expect(harness.paramsOf("environment.configuration.guide.set")).toEqual([
      { environmentId: "env-a", text: "My change", revision: "rev-1" },
      { environmentId: "env-a", text: "My change", revision: "rev-1" },
    ]);
    await userEvent.click(accept);
    expect(guideEditor().state.doc.toString()).toBe(peer.text);
    expect(
      screen.getByRole("button", { name: "Save" }).hasAttribute("disabled"),
    ).toBe(true);
  });

  it("keeps pool-enabled conflict reread and reset on the serving computer", async () => {
    hostHasGuideV11(POOL_HOST_ID, guideWrites);
    hostHasGuideV11(reachableHost.hostId, guideWrites);
    let current = { text: "Prefer sonnet", revision: "rev-1" };
    const harness = mountTeamPageOnPoolBuild(
      poolSource("editor"),
      handlers({
        hosts: [reachableHost],
        get: () => ({ outcome: "ok", ...current }),
        set: () => {
          current = { text: "Prefer opus", revision: "rev-2" };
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
    replaceText("Mine");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Changed by another member a moment ago");
    await waitFor(() =>
      expect(guideEditor().state.doc.toString()).toBe("Prefer opus"),
    );
    expect(harness.paramsOf("environment.configuration.guide.set")).toEqual([
      { environmentId: "env-a", text: "Mine", revision: "rev-1" },
    ]);
    await confirmReset();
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
    expect(
      hostIdsOf(harness, "environment.configuration.guide.get").every(
        (hostId) => hostId === reachableHost.hostId,
      ),
    ).toBe(true);
  });

  it("advances a saved draft after its held readback without losing later typing", async () => {
    hostHasGuideV11(POOL_HOST_ID, guideWrites);
    hostHasGuideV11(reachableHost.hostId, guideWrites);
    let current = { text: "Original", revision: "rev-A" };
    let holdReadback = false;
    const readbackStarted = Promise.withResolvers<void>();
    const readback = Promise.withResolvers<{
      readonly outcome: "ok";
      readonly text: string;
      readonly revision: string;
    }>();
    let saveCount = 0;
    const harness = mountTeamPageOnPoolBuild(
      poolSource("editor"),
      handlers({
        hosts: [reachableHost],
        get: () => {
          if (holdReadback) {
            holdReadback = false;
            readbackStarted.resolve();
            return readback.promise;
          }
          return { outcome: "ok", ...current };
        },
        set: (params) => {
          saveCount += 1;
          const revision = saveCount === 1 ? "rev-B" : "rev-C";
          current = { text: params.text, revision };
          holdReadback = saveCount === 1;
          return { outcome: "set" };
        },
      }),
    );
    render(<TeamGuide />, { wrapper: harness.Wrapper });
    await screen.findByTestId("team-guide-input");
    replaceText("B");
    const firstSaveSettled = mutationSettlement(harness, null);
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await readbackStarted.promise;
    expect(await firstSaveSettled).toBe("success");
    replaceText("C");
    expect(guideEditor().state.doc.toString()).toBe("C");
    await act(async () => {
      readback.resolve({ outcome: "ok", text: "B", revision: "rev-B" });
      await readback.promise;
    });
    expect(guideEditor().state.doc.toString()).toBe("C");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(harness.paramsOf("environment.configuration.guide.set")).toEqual([
        { environmentId: "env-a", text: "B", revision: "rev-A" },
        { environmentId: "env-a", text: "C", revision: "rev-B" },
      ]),
    );
  });

  it.each([false, true] as const)(
    "clears the confirmed draft when a failed Save read finishes during Reset (role loss %s)",
    async (loseRole) => {
      hostHasGuideV11(reachableHost.hostId, guideWrites);
      const failedSaveReadStarted = Promise.withResolvers<void>();
      const failedSaveRead = Promise.withResolvers<{
        readonly outcome: "ok";
        readonly text: string;
        readonly revision: string;
      }>();
      const resetReply = Promise.withResolvers<{ readonly outcome: "reset" }>();
      let holdFailedSaveRead = false;
      const harness = mountTeamPageOnPoolBuild(
        poolSource("editor"),
        handlers({
          hosts: [reachableHost],
          get: () => {
            if (holdFailedSaveRead) {
              holdFailedSaveRead = false;
              failedSaveReadStarted.resolve();
              return failedSaveRead.promise;
            }
            return { outcome: "ok", text: "A", revision: "rev-A" };
          },
          set: () => {
            holdFailedSaveRead = true;
            throw guideRpcFailure(
              "guide-save-did-not-commit",
              "environment.configuration.guide.set",
            );
          },
          reset: () => resetReply.promise,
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
      replaceText("B");
      const failedSave = mutationSettlement(harness, null);
      await userEvent.click(screen.getByRole("button", { name: "Save" }));
      await failedSaveReadStarted.promise;
      expect(await failedSave).toBe("error");
      replaceText("C");
      await confirmReset();
      await waitFor(() =>
        expect(
          harness.paramsOf("environment.configuration.guide.reset"),
        ).toEqual([{ environmentId: "env-a" }]),
      );
      if (loseRole) {
        if (source.kind !== "pool")
          throw new Error("guide source must be a pool environment");
        source = { ...source, effectiveRole: "viewer" };
        view.rerender(<TeamGuide />);
        await screen.findByTestId("team-guide-read-only");
      }

      const failedSaveReadSettled = nextAutomaticGuideRead(
        harness,
        reachableHost.hostId,
        "env-a",
      );
      await act(async () => {
        failedSaveRead.resolve({ outcome: "ok", text: "A", revision: "rev-A" });
        await failedSaveReadSettled;
      });
      const resetSettled = mutationSettlement(harness, null);
      const resetReadSettled = nextAutomaticGuideRead(
        harness,
        reachableHost.hostId,
        "env-a",
      );
      await act(async () => {
        resetReply.resolve({ outcome: "reset" });
        expect(await resetSettled).toBe("success");
        await resetReadSettled;
      });
      if (loseRole) {
        if (source.kind !== "pool")
          throw new Error("guide source must be a pool environment");
        source = { ...source, effectiveRole: "editor" };
        view.rerender(<TeamGuide />);
      }
      await screen.findByTestId("team-guide-input");
      expect(guideEditor().state.doc.toString()).toBe("A");
      expect(
        screen.getByRole("button", { name: "Save" }).hasAttribute("disabled"),
      ).toBe(true);
    },
  );

  it("keeps typing on A after returning from B while A's Reset is pending", async () => {
    hostHasGuideV11(reachableHost.hostId, guideWrites);
    hostHasGuideV11(secondHost.hostId, guideWrites);
    const hosts = [reachableHost, secondHost];
    let current = { text: "A guide", revision: "rev-A" };
    const resetReply = Promise.withResolvers<{ readonly outcome: "reset" }>();
    const harness = mountTeamPageOnPoolBuild(
      poolSource("editor"),
      handlers({
        hosts,
        get: () => ({ outcome: "ok", ...current }),
        reset: () => resetReply.promise,
      }),
    );
    render(<TeamGuide />, { wrapper: harness.Wrapper });
    await screen.findByTestId("team-guide-input");
    replaceText("Draft before Reset");
    await confirmReset();
    await waitFor(() =>
      expect(harness.paramsOf("environment.configuration.guide.reset")).toEqual(
        [{ environmentId: "env-a" }],
      ),
    );
    expect(screen.getByRole("dialog")).toBeTruthy();
    current = { text: "B guide", revision: "rev-B" };
    hosts.splice(
      0,
      hosts.length,
      { ...reachableHost, reachable: false },
      secondHost,
    );
    await refetchHostInventory(harness);
    await screen.findByTestId("team-guide-input");
    await waitFor(() =>
      expect(guideEditor().state.doc.toString()).toBe("B guide"),
    );

    current = { text: "A guide", revision: "rev-A" };
    hosts.splice(0, hosts.length, reachableHost);
    await refetchHostInventory(harness);
    await waitFor(() =>
      expect(guideEditor().state.doc.toString()).toBe("Draft before Reset"),
    );
    replaceText("Newer typing after return");

    const resetSettled = mutationSettlement(harness, null);
    const resetRead = nextAutomaticGuideRead(
      harness,
      reachableHost.hostId,
      "env-a",
    );
    await act(async () => {
      resetReply.resolve({ outcome: "reset" });
      expect(await resetSettled).toBe("success");
      await resetRead;
    });
    expect(guideEditor().state.doc.toString()).toBe(
      "Newer typing after return",
    );
    expect(
      screen.getByRole("button", { name: "Save" }).hasAttribute("disabled"),
    ).toBe(false);
    expect(harness.paramsOf("environment.configuration.guide.reset")).toEqual([
      { environmentId: "env-a" },
    ]);
  });

  it.each(["uncommitted save", "peer Reset after accepted B"] as const)(
    "reconciles newer typing against A after a held read for %s",
    async (scenario) => {
      hostHasGuideV11(reachableHost.hostId, guideWrites);
      const readbackStarted = Promise.withResolvers<void>();
      const readback = Promise.withResolvers<{
        readonly outcome: "ok";
        readonly text: string;
        readonly revision: string;
      }>();
      let current = { text: "A", revision: "rev-A" };
      let holdReadback = false;
      let saveCount = 0;
      const harness = mountTeamPageOnPoolBuild(
        poolSource("editor"),
        handlers({
          hosts: [reachableHost],
          get: () => {
            if (holdReadback) {
              holdReadback = false;
              readbackStarted.resolve();
              return readback.promise;
            }
            return { outcome: "ok", ...current };
          },
          set: (params) => {
            saveCount += 1;
            if (saveCount === 1) {
              holdReadback = true;
              if (scenario === "uncommitted save") {
                throw guideRpcFailure(
                  "save-did-not-commit",
                  "environment.configuration.guide.set",
                );
              }
              current = { text: params.text, revision: "rev-B" };
              return { outcome: "set" };
            }
            current = { text: params.text, revision: "rev-C" };
            return { outcome: "set" };
          },
        }),
      );
      render(<TeamGuide />, { wrapper: harness.Wrapper });
      await screen.findByTestId("team-guide-input");
      replaceText("B");
      const firstSaveSettled = mutationSettlement(harness, null);
      await userEvent.click(screen.getByRole("button", { name: "Save" }));
      await readbackStarted.promise;
      expect(await firstSaveSettled).toBe(
        scenario === "uncommitted save" ? "error" : "success",
      );
      if (scenario === "uncommitted save")
        expect(toast.error).toHaveBeenCalled();
      else current = { text: "A", revision: "rev-A" };
      replaceText("C");
      expect(guideEditor().state.doc.toString()).toBe("C");
      expect(
        screen.getByRole("button", { name: "Save" }).hasAttribute("disabled"),
      ).toBe(true);
      expect(harness.paramsOf("environment.configuration.guide.set")).toEqual([
        { environmentId: "env-a", text: "B", revision: "rev-A" },
      ]);
      await act(async () => {
        readback.resolve({ outcome: "ok", ...current });
        await readback.promise;
      });
      expect(guideEditor().state.doc.toString()).toBe("C");
      expect(
        screen.getByRole("button", { name: "Save" }).hasAttribute("disabled"),
      ).toBe(false);
      await userEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() =>
        expect(harness.paramsOf("environment.configuration.guide.set")).toEqual(
          [
            { environmentId: "env-a", text: "B", revision: "rev-A" },
            { environmentId: "env-a", text: "C", revision: "rev-A" },
          ],
        ),
      );
      await waitFor(() => {
        expect(guideEditor().state.doc.toString()).toBe("C");
        expect(
          harness.queryClient.getQueryData(
            guideQueryKey(reachableHost.hostId, "env-a"),
          ),
        ).toEqual({
          outcome: "ok",
          text: "C",
          revision: "rev-C",
        });
      });
    },
  );

  it("clears a draft after a confirmed reset even when the generated revision is unchanged", async () => {
    hostHasGuideV11(reachableHost.hostId, guideWrites);
    const generated = { text: "Generated default", revision: "same-revision" };
    const harness = mountTeamPageOnPoolBuild(
      poolSource("editor"),
      handlers({
        hosts: [reachableHost],
        get: () => ({ outcome: "ok", ...generated }),
        reset: () => ({ outcome: "reset" }),
      }),
    );
    render(<TeamGuide />, { wrapper: harness.Wrapper });
    await screen.findByTestId("team-guide-input");
    replaceText("Draft to discard");
    await confirmReset();
    await waitFor(() =>
      expect(harness.paramsOf("environment.configuration.guide.reset")).toEqual(
        [{ environmentId: "env-a" }],
      ),
    );
    await waitFor(() => {
      expect(guideEditor().state.doc.toString()).toBe(generated.text);
      expect(
        screen.getByRole("button", { name: "Save" }).hasAttribute("disabled"),
      ).toBe(true);
    });
  });

  it("keeps a draft when reset is refused", async () => {
    hostHasGuideV11(reachableHost.hostId, guideWrites);
    const harness = mountTeamPageOnPoolBuild(
      poolSource("editor"),
      handlers({
        hosts: [reachableHost],
        get: () => ({
          outcome: "ok",
          text: "Generated default",
          revision: "same-revision",
        }),
        reset: () => ({ outcome: "not_served" }),
      }),
    );
    render(<TeamGuide />, { wrapper: harness.Wrapper });
    await screen.findByTestId("team-guide-input");
    replaceText("Draft to keep");
    await confirmReset();
    expect(await screen.findByText("Couldn't reset the guide.")).toBeTruthy();
    expect(guideEditor().state.doc.toString()).toBe("Draft to keep");
    expect(harness.paramsOf("environment.configuration.guide.reset")).toEqual([
      { environmentId: "env-a" },
    ]);
  });

  it("clears a confirmed Reset after role loss before editor access returns", async () => {
    hostHasGuideV11(reachableHost.hostId, guideWrites);
    const resetAnswer = Promise.withResolvers<{ readonly outcome: "reset" }>();
    const harness = mountTeamPageOnPoolBuild(
      poolSource("editor"),
      handlers({
        hosts: [reachableHost],
        get: () => ({
          outcome: "ok",
          text: "Generated default",
          revision: "same-revision",
        }),
        reset: () => resetAnswer.promise,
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
    replaceText("Discarded draft");
    await confirmReset();
    await waitFor(() =>
      expect(harness.paramsOf("environment.configuration.guide.reset")).toEqual(
        [{ environmentId: "env-a" }],
      ),
    );
    if (source.kind !== "pool")
      throw new Error("guide source must be a pool environment");
    source = { ...source, effectiveRole: "viewer" };
    view.rerender(<TeamGuide />);
    await screen.findByTestId("team-guide-read-only");
    const resetSettled = mutationSettlement(harness, null);
    await act(async () => {
      resetAnswer.resolve({ outcome: "reset" });
      expect(await resetSettled).toBe("success");
    });
    source = { ...source, effectiveRole: "editor" };
    view.rerender(<TeamGuide />);
    await screen.findByTestId("team-guide-input");
    expect(guideEditor().state.doc.toString()).toBe("Generated default");
    expect(
      screen.getByRole("button", { name: "Save" }).hasAttribute("disabled"),
    ).toBe(true);
  });

  it.each(["role-loss", "method-removal"] as const)(
    "rechecks a queued reset after %s and preserves the refused draft",
    async (change) => {
      hostHasGuideV11(reachableHost.hostId, guideWrites);
      const firstReset = Promise.withResolvers<{ readonly outcome: "reset" }>();
      let resetCalls = 0;
      const harness = mountTeamPageOnPoolBuild(
        poolSource("editor"),
        handlers({
          hosts: [reachableHost],
          get: () => ({
            outcome: "ok",
            text: "Generated default",
            revision: "same-revision",
          }),
          reset: () => {
            resetCalls += 1;
            return resetCalls === 1 ? firstReset.promise : { outcome: "reset" };
          },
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
      await confirmReset();
      await waitFor(() => expect(resetCalls).toBe(1));

      view.rerender(null);
      view.rerender(<TeamGuide />);
      await screen.findByTestId("team-guide-input");
      replaceText("Draft to keep");
      await confirmReset();
      const pendingResets = await waitFor(() => {
        const pending = harness.queryClient
          .getMutationCache()
          .getAll()
          .filter((mutation) => mutation.state.status === "pending");
        expect(pending).toHaveLength(2);
        return pending;
      });
      expect(resetCalls).toBe(1);
      const secondResetId = pendingResets[1].mutationId;

      if (change === "role-loss") {
        if (source.kind !== "pool")
          throw new Error("guide source must be a pool environment");
        source = { ...source, effectiveRole: "viewer" };
        view.rerender(<TeamGuide />);
        await screen.findByTestId("team-guide-read-only");
      } else {
        negotiateMethodsOn(reachableHost.hostId, {
          "environment.configuration.guide.get": GUIDE_GET_V11,
          "environment.configuration.guide.set": VERSION,
        });
        view.rerender(<TeamGuide />);
        expect(
          screen.getByTestId("team-guide-revert").hasAttribute("disabled"),
        ).toBe(true);
      }

      const secondResetSettled = mutationSettlement(harness, secondResetId);
      await act(async () => {
        firstReset.resolve({ outcome: "reset" });
        expect(await secondResetSettled).toBe("error");
      });
      expect(resetCalls).toBe(1);
      expect(harness.paramsOf("environment.configuration.guide.reset")).toEqual(
        [{ environmentId: "env-a" }],
      );
      source = poolSource("editor");
      if (change === "method-removal")
        hostHasGuideV11(reachableHost.hostId, guideWrites);
      view.rerender(<TeamGuide />);
      await screen.findByTestId("team-guide-input");
      expect(guideEditor().state.doc.toString()).toBe("Draft to keep");
    },
  );

  it.each(["typed conflict", "RPC error"] as const)(
    "does not surface a late %s after switching to an equal-revision team guide",
    async (answer) => {
      negotiateMethodsOn(POOL_HOST_ID, {});
      hostHasGuideV11(reachableHost.hostId, [
        "environment.configuration.guide.set",
      ]);
      const saveAnswer = Promise.withResolvers<{
        readonly outcome: "conflict";
      }>();
      const harness = mountTeamPageOnPoolBuild(
        poolSource("editor"),
        handlers({
          hosts: [reachableHost],
          get: () => ({
            outcome: "ok",
            text: "Same guide",
            revision: "same-revision",
          }),
          set: () => saveAnswer.promise,
        }),
      );
      retainFirstGuide(harness);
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
      replaceText("Draft from env-a");
      await userEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() =>
        expect(harness.paramsOf("environment.configuration.guide.set")).toEqual(
          [
            {
              environmentId: "env-a",
              text: "Draft from env-a",
              revision: "same-revision",
            },
          ],
        ),
      );
      if (source.kind !== "pool")
        throw new Error("guide source must be a pool environment");
      source = { ...source, environmentId: "env-b", roomId: "room-b" };
      view.rerender(<TeamGuide />);
      await screen.findByTestId("team-guide-input");
      expect(guideEditor().state.doc.toString()).toBe("Same guide");
      replaceText("Draft in env-b");
      const settled = mutationSettlement(harness, null);
      await act(async () => {
        if (answer === "typed conflict")
          saveAnswer.resolve({ outcome: "conflict" });
        else {
          saveAnswer.reject(
            guideRpcFailure(
              "late-save-env-a",
              "environment.configuration.guide.set",
            ),
          );
        }
        expect(await settled).toBe(
          answer === "typed conflict" ? "success" : "error",
        );
      });
      expect(
        screen.queryByText("Changed by another member a moment ago"),
      ).toBeNull();
      expect(guideEditor().state.doc.toString()).toBe("Draft in env-b");
      expect(toast.error).not.toHaveBeenCalled();
      expect(
        harness.queryClient.getQueryState(
          guideQueryKey(reachableHost.hostId, "env-a"),
        )?.isInvalidated,
      ).toBe(true);
      expect(harness.paramsOf("environment.configuration.guide.set")).toEqual([
        {
          environmentId: "env-a",
          text: "Draft from env-a",
          revision: "same-revision",
        },
      ]);
    },
  );

  it("suppresses a late save error after switching computers with the same guide revision", async () => {
    negotiateMethodsOn(POOL_HOST_ID, {});
    hostHasGuideV11(reachableHost.hostId, [
      "environment.configuration.guide.set",
    ]);
    hostHasGuideV11(secondHost.hostId, ["environment.configuration.guide.set"]);
    const saveAnswer = Promise.withResolvers<never>();
    const harness = mountTeamPageOnPoolBuild(
      poolSource("editor"),
      handlers({
        hosts: [reachableHost, secondHost],
        get: () => ({
          outcome: "ok",
          text: "Same guide",
          revision: "same-revision",
        }),
        set: () => saveAnswer.promise,
      }),
    );
    retainFirstGuide(harness);
    render(<TeamGuide />, { wrapper: harness.Wrapper });
    await screen.findByTestId("team-guide-input");
    replaceText("Draft from host-a");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(harness.paramsOf("environment.configuration.guide.set")).toEqual([
        {
          environmentId: "env-a",
          text: "Draft from host-a",
          revision: "same-revision",
        },
      ]),
    );
    await userEvent.click(
      screen.getByRole("combobox", { name: "Use another host" }),
    );
    await userEvent.click(
      within(await screen.findByRole("dialog")).getByText("Studio"),
    );
    await screen.findByTestId("team-guide-input");
    expect(guideEditor().state.doc.toString()).toBe("Same guide");
    replaceText("Draft in Studio");
    const failed = mutationSettlement(harness, null);
    await act(async () => {
      saveAnswer.reject(
        guideRpcFailure(
          "late-save-host-a",
          "environment.configuration.guide.set",
        ),
      );
      expect(await failed).toBe("error");
    });
    expect(toast.error).not.toHaveBeenCalled();
    expect(guideEditor().state.doc.toString()).toBe("Draft in Studio");
    expect(
      harness.queryClient.getQueryState(
        guideQueryKey(reachableHost.hostId, "env-a"),
      )?.isInvalidated,
    ).toBe(true);
    expect(hostIdsOf(harness, "environment.configuration.guide.set")).toEqual([
      reachableHost.hostId,
    ]);
  });

  it.each([
    "while on B",
    "after returning to A",
    "after editing A again",
  ] as const)(
    "keeps a delayed conflict with the edit that sent it when it arrives %s",
    async (timing) => {
      hostHasGuideV11(POOL_HOST_ID, guideWrites);
      hostHasGuideV11(reachableHost.hostId, guideWrites);
      hostHasGuideV11(secondHost.hostId, guideWrites);
      const initial = { text: "A guide", revision: "rev-A" };
      const other = { text: "B guide", revision: "rev-B" };
      const winner = { text: "Winner A", revision: "rev-A2" };
      let current = initial;
      const reply = Promise.withResolvers<{ readonly outcome: "conflict" }>();
      const harness = mountTeamPageOnPoolBuild(
        poolSource("editor"),
        handlers({
          hosts: [reachableHost, secondHost],
          get: () => ({ outcome: "ok", ...current }),
          set: () => reply.promise,
        }),
      );
      retainFirstGuide(harness);
      const pick = async (label: string): Promise<void> => {
        await userEvent.click(
          screen.getByRole("combobox", { name: "Use another host" }),
        );
        await userEvent.click(
          within(await screen.findByRole("dialog")).getByText(label),
        );
      };
      const deliverConflict = async (activeHost: string): Promise<void> => {
        const settled = mutationSettlement(harness, null);
        const read = nextAutomaticGuideRead(harness, activeHost, "env-a");
        await act(async () => {
          reply.resolve({ outcome: "conflict" });
          expect(await settled).toBe("success");
          await read;
        });
      };

      render(<TeamGuide />, { wrapper: harness.Wrapper });
      await screen.findByTestId("team-guide-input");
      replaceText("Draft sent from A");
      await userEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() =>
        expect(harness.paramsOf("environment.configuration.guide.set")).toEqual(
          [
            {
              environmentId: "env-a",
              text: "Draft sent from A",
              revision: "rev-A",
            },
          ],
        ),
      );

      current = other;
      await pick("Studio");
      await waitFor(() =>
        expect(guideEditor().state.doc.toString()).toBe(other.text),
      );
      replaceText("B's draft");
      if (timing === "while on B") {
        await deliverConflict(secondHost.hostId);
        expect(guideEditor().state.doc.toString()).toBe("B's draft");
        expect(
          screen.queryByText("Changed by another member a moment ago"),
        ).toBeNull();
      }

      current = timing === "while on B" ? winner : initial;
      await pick("Mac mini");
      if (timing !== "while on B") {
        await waitFor(() =>
          expect(guideEditor().state.doc.toString()).toBe("Draft sent from A"),
        );
        if (timing === "after editing A again") replaceText("Newer edit on A");
        current = winner;
        await deliverConflict(reachableHost.hostId);
      }
      if (timing === "after editing A again") {
        expect(guideEditor().state.doc.toString()).toBe("Newer edit on A");
        expect(
          screen.queryByText("Changed by another member a moment ago"),
        ).toBeNull();
        expect(
          screen.queryByRole("button", { name: "Restore my draft" }),
        ).toBeNull();
        expect(
          screen.getByRole("button", { name: "Save" }).hasAttribute("disabled"),
        ).toBe(false);
      } else {
        await screen.findByText("Changed by another member a moment ago");
        await screen.findByText("Showing the saved guide.");
        expect(guideEditor().state.doc.toString()).toBe(winner.text);
        expect(
          screen.getByRole("button", { name: "Use saved guide" }),
        ).toBeTruthy();
        await userEvent.click(
          screen.getByRole("button", { name: "Restore my draft" }),
        );
        expect(guideEditor().state.doc.toString()).toBe("Draft sent from A");
      }

      current = other;
      await pick("Studio");
      await waitFor(() =>
        expect(guideEditor().state.doc.toString()).toBe("B's draft"),
      );
      expect(
        screen.queryByText("Changed by another member a moment ago"),
      ).toBeNull();
      expect(hostIdsOf(harness, "environment.configuration.guide.set")).toEqual(
        [reachableHost.hostId],
      );
    },
  );

  it("rereads a committed guide after its save reply is lost", async () => {
    hostHasGuideV11(reachableHost.hostId, [
      "environment.configuration.guide.set",
    ]);
    let current = { text: "Original", revision: "rev-A" };
    let saves = 0;
    const harness = mountTeamPageOnPoolBuild(
      poolSource("editor"),
      handlers({
        hosts: [reachableHost],
        get: () => ({ outcome: "ok", ...current }),
        set: (params) => {
          saves += 1;
          current = {
            text: params.text,
            revision: saves === 1 ? "rev-B" : "rev-C",
          };
          if (saves === 1) {
            throw guideRpcFailure(
              "lost-save-response",
              "environment.configuration.guide.set",
            );
          }
          return { outcome: "set" };
        },
      }),
    );
    render(<TeamGuide />, { wrapper: harness.Wrapper });
    await screen.findByTestId("team-guide-input");
    replaceText("Committed before reply loss");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    await waitFor(() =>
      expect(guideEditor().state.doc.toString()).toBe(
        "Committed before reply loss",
      ),
    );
    await waitFor(() =>
      expect(
        harness.queryClient.getQueryData(
          guideQueryKey(reachableHost.hostId, "env-a"),
        ),
      ).toEqual({
        outcome: "ok",
        text: "Committed before reply loss",
        revision: "rev-B",
      }),
    );
    expect(harness.paramsOf("environment.configuration.guide.set")).toEqual([
      {
        environmentId: "env-a",
        text: "Committed before reply loss",
        revision: "rev-A",
      },
    ]);
    expect(hostIdsOf(harness, "environment.configuration.guide.get")).toEqual([
      reachableHost.hostId,
      reachableHost.hostId,
    ]);
    replaceText("C after lost reply");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(harness.paramsOf("environment.configuration.guide.set")).toEqual([
        {
          environmentId: "env-a",
          text: "Committed before reply loss",
          revision: "rev-A",
        },
        {
          environmentId: "env-a",
          text: "C after lost reply",
          revision: "rev-B",
        },
      ]),
    );
  });

  it("shows the host picker when the selected host does not serve the guide", async () => {
    negotiateMethodsOn(POOL_HOST_ID, {});
    hostHasGuideV11(reachableHost.hostId, []);
    hostHasGuideV11(secondHost.hostId, []);
    let reads = 0;
    const harness = mountTeamPageOnPoolBuild(
      poolSource("editor"),
      handlers({
        hosts: [reachableHost, secondHost],
        get: () => {
          reads += 1;
          return reads === 1
            ? { outcome: "not_served" }
            : {
                outcome: "ok",
                text: "Generated default",
                revision: "rev-generated",
              };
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
    ).toContain("Generated default");
    expect(hostIdsOf(harness, "environment.configuration.guide.get")).toEqual([
      reachableHost.hostId,
      secondHost.hostId,
    ]);
  });

  it("retries a failed guide read on the selected computer", async () => {
    hostHasGuideV11(reachableHost.hostId, []);
    let failed = true;
    const harness = mountTeamPageOnPoolBuild(
      poolSource("editor"),
      handlers({
        hosts: [reachableHost],
        get: () => {
          if (failed) {
            failed = false;
            throw guideRpcFailure(
              "guide-read-failed",
              "environment.configuration.guide.get",
            );
          }
          return {
            outcome: "ok",
            text: "Generated default",
            revision: "rev-generated",
          };
        },
      }),
    );
    render(<TeamGuide />, { wrapper: harness.Wrapper });
    expect(
      await screen.findByText("Couldn't read Acme's selection guide."),
    ).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(
      (await screen.findByTestId("team-guide-read-only")).textContent,
    ).toContain("Generated default");
    expect(hostIdsOf(harness, "environment.configuration.guide.get")).toEqual([
      reachableHost.hostId,
      reachableHost.hostId,
    ]);
  });

  it("uses the unset revision when an editor writes a first guide on a 1.1 peer", async () => {
    hostHasGuideV11(reachableHost.hostId, guideWrites);
    const harness = mountTeamPageOnPoolBuild(
      poolSource("editor"),
      handlers({
        hosts: [reachableHost],
        get: () => ({ outcome: "unset", revision: "rev-empty" }),
      }),
    );
    render(<TeamGuide />, { wrapper: harness.Wrapper });
    await userEvent.click(
      await screen.findByRole("button", { name: "Write one" }),
    );
    expect(guideEditor().state.doc.toString()).toBe("");
    replaceText("First guide");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(harness.paramsOf("environment.configuration.guide.set")).toEqual([
        { environmentId: "env-a", text: "First guide", revision: "rev-empty" },
      ]),
    );
  });

  it("hides write controls from viewers of an unset guide", async () => {
    negotiateMethodsOn(POOL_HOST_ID, {});
    hostHasGuideV11(reachableHost.hostId, guideWrites);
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

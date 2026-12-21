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
import { GUIDE_WRITE_TIMEOUT_MS } from "@/hooks/environment/team/use-guide-query";
import { READ_BOUND_MS } from "@/hooks/environment/team/use-bounded-read";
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
  it("cancels a stalled initial Guide read at the read bound so Retry makes a new request", async () => {
    hostHasGuideV11(reachableHost.hostId, guideWrites);
    const started = Promise.withResolvers<void>();
    const held = Promise.withResolvers<{ readonly outcome: "not_served" }>();
    let first = true;
    const harness = mountTeamPageOnPoolBuild(
      poolSource("editor"),
      handlers({
        hosts: [reachableHost],
        get: () => {
          if (!first)
            return { outcome: "ok", text: "Available now", revision: "rev-A" };
          first = false;
          started.resolve();
          return held.promise;
        },
      }),
    );
    vi.useFakeTimers({
      shouldAdvanceTime: true,
      toFake: ["setTimeout", "clearTimeout"],
    });
    try {
      render(<TeamGuide />, { wrapper: harness.Wrapper });
      await started.promise;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(READ_BOUND_MS);
      });
      expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
      expect(
        harness.queryClient.getQueryState(
          guideQueryKey(reachableHost.hostId, "env-a"),
        )?.fetchStatus,
      ).toBe("idle");
    } finally {
      vi.useRealTimers();
    }
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByTestId("team-guide-input");
    expect(guideEditor().state.doc.toString()).toBe("Available now");
    expect(hostIdsOf(harness, "environment.configuration.guide.get")).toEqual([
      reachableHost.hostId,
      reachableHost.hostId,
    ]);
    held.resolve({ outcome: "not_served" });
  });

  it.each(["Save", "Reset"] as const)(
    "bounds a stalled %s and its read independently, drops the old revision and recovers on Retry",
    async (action) => {
      hostHasGuideV11(reachableHost.hostId, guideWrites);
      const sent = Promise.withResolvers<void>();
      const write = Promise.withResolvers<never>();
      const read = Promise.withResolvers<never>();
      let reads = 0;
      const dispatch = () => {
        sent.resolve();
        return write.promise;
      };
      const harness = mountTeamPageOnPoolBuild(
        poolSource("editor"),
        handlers({
          hosts: [reachableHost],
          get: () => {
            reads += 1;
            if (reads === 2) return read.promise;
            return { outcome: "ok", text: "Default", revision: "rev-A" };
          },
          set: dispatch,
          reset: dispatch,
        }),
      );
      render(<TeamGuide />, { wrapper: harness.Wrapper });
      await screen.findByTestId("team-guide-input");
      replaceText("Unsaved");
      if (action === "Reset")
        await userEvent.click(screen.getByTestId("team-guide-revert"));
      const button =
        action === "Save"
          ? screen.getByRole("button", { name: "Save" })
          : within(await screen.findByRole("dialog")).getByRole("button", {
              name: "Reset to default",
            });
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        await act(async () => {
          button.click();
          await sent.promise;
        });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(GUIDE_WRITE_TIMEOUT_MS - 1);
        });
        expect(reads).toBe(1);
        expect(guideEditor().state.readOnly).toBe(true);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1);
        });
        expect(reads).toBe(2);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(READ_BOUND_MS - 1);
        });
        expect(guideEditor().state.readOnly).toBe(true);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1);
        });
        expect(
          harness.queryClient.getQueryData(
            guideQueryKey(reachableHost.hostId, "env-a"),
          ),
        ).toBeUndefined();
        expect(screen.queryByTestId("team-guide-input")).toBeNull();
        expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
        expect(
          screen.getByText(
            action === "Save"
              ? "Couldn't save the guide."
              : "Couldn't reset the guide.",
          ),
        ).toBeTruthy();
      } finally {
        vi.useRealTimers();
        write.reject(
          guideRpcFailure(
            "late-write",
            action === "Save"
              ? "environment.configuration.guide.set"
              : "environment.configuration.guide.reset",
          ),
        );
        read.reject(
          guideRpcFailure("late-read", "environment.configuration.guide.get"),
        );
      }
      await userEvent.click(screen.getByRole("button", { name: "Retry" }));
      await screen.findByTestId("team-guide-input");
      expect(guideEditor().state.doc.toString()).toBe("Unsaved");
      expect(guideEditor().state.readOnly).toBe(false);
      expect(reads).toBe(3);
      expect(toast.error).not.toHaveBeenCalled();
    },
  );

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
    await screen.findByText("Showing the current guide");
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
    await screen.findByText("The guide changed since you started editing");
    await screen.findByText("Showing the current guide");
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

  it("keeps a dirty draft through a peer read and lets the user use the winner after conflict", async () => {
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
      await screen.findByText("The guide changed since you started editing"),
    ).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByText("Showing the current guide")).toBeTruthy();
      expect(guideEditor().state.doc.toString()).toBe("Changed elsewhere");
    });
    const accept = await screen.findByRole("button", {
      name: "Use current guide",
    });
    expect(harness.paramsOf("environment.configuration.guide.set")).toEqual([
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
    await screen.findByText("The guide changed since you started editing");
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

  it.each(["saved B", "uncommitted", "peer Reset to A"] as const)(
    "sends one Save on a double press and stays read-only through the forced read for %s",
    async (outcome) => {
      hostHasGuideV11(reachableHost.hostId, guideWrites);
      let current = { text: "Original", revision: "rev-A" };
      const setStarted = Promise.withResolvers<void>();
      const setAnswer = Promise.withResolvers<{ readonly outcome: "set" }>();
      const readbackStarted = Promise.withResolvers<void>();
      const readback = Promise.withResolvers<{
        readonly outcome: "ok";
        readonly text: string;
        readonly revision: string;
      }>();
      let holdReadback = false;
      let setCalls = 0;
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
            setCalls += 1;
            if (setCalls > 1) {
              current = { text: params.text, revision: "rev-C" };
              return { outcome: "set" };
            }
            setStarted.resolve();
            return setAnswer.promise;
          },
        }),
      );
      render(<TeamGuide />, { wrapper: harness.Wrapper });
      await screen.findByTestId("team-guide-input");
      replaceText("Saved once");
      const settled = mutationSettlement(harness, null);
      const save = screen.getByRole("button", { name: "Save" });
      act(() => {
        save.click();
        save.click();
      });
      await setStarted.promise;
      expect(setCalls).toBe(1);
      expect(harness.paramsOf("environment.configuration.guide.set")).toEqual([
        { environmentId: "env-a", text: "Saved once", revision: "rev-A" },
      ]);

      const shell = document.querySelector<HTMLElement>(
        "[data-agent-selection-guide-editor-shell]",
      );
      expect(shell?.getAttribute("aria-disabled")).toBe("true");
      expect(
        screen.getByRole("button", { name: "Save" }).hasAttribute("disabled"),
      ).toBe(true);
      expect(
        screen.getByTestId("team-guide-revert").hasAttribute("disabled"),
      ).toBe(true);

      const readSettled = nextAutomaticGuideRead(
        harness,
        reachableHost.hostId,
        "env-a",
      );
      holdReadback = true;
      if (outcome === "saved B")
        current = { text: "Saved once", revision: "rev-B" };
      await act(async () => {
        if (outcome === "uncommitted")
          setAnswer.reject(
            guideRpcFailure(
              "uncommitted",
              "environment.configuration.guide.set",
            ),
          );
        else setAnswer.resolve({ outcome: "set" });
        expect(await settled).toBe(
          outcome === "uncommitted" ? "error" : "success",
        );
        await readbackStarted.promise;
      });
      expect(shell?.getAttribute("aria-disabled")).toBe("true");
      expect(
        screen.getByRole("button", { name: "Save" }).hasAttribute("disabled"),
      ).toBe(true);
      expect(
        screen.getByTestId("team-guide-revert").hasAttribute("disabled"),
      ).toBe(true);
      expect(guideEditor().state.readOnly).toBe(true);
      await act(async () => {
        readback.resolve({
          outcome: "ok",
          text: current.text,
          revision: current.revision,
        });
        await readSettled;
      });
      await waitFor(() => expect(guideEditor().state.readOnly).toBe(false));
      expect(guideEditor().state.doc.toString()).toBe("Saved once");
      expect(
        screen.getByRole("button", { name: "Save" }).hasAttribute("disabled"),
      ).toBe(outcome === "saved B");
      expect(setCalls).toBe(1);
      expect(hostIdsOf(harness, "environment.configuration.guide.get")).toEqual(
        [reachableHost.hostId, reachableHost.hostId],
      );
      replaceText("Next edit");
      await userEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() =>
        expect(harness.paramsOf("environment.configuration.guide.set")).toEqual(
          [
            { environmentId: "env-a", text: "Saved once", revision: "rev-A" },
            {
              environmentId: "env-a",
              text: "Next edit",
              revision: outcome === "saved B" ? "rev-B" : "rev-A",
            },
          ],
        ),
      );
    },
  );

  it("reads the sending environment after a switch while keeping the other team's guide untouched", async () => {
    hostHasGuideV11(reachableHost.hostId, guideWrites);
    let source: ConfigurationSource = poolSource("editor");
    let currentA = { text: "A guide", revision: "rev-A" };
    const setStarted = Promise.withResolvers<void>();
    const setAnswer = Promise.withResolvers<{ readonly outcome: "set" }>();
    const readbackStarted = Promise.withResolvers<void>();
    const readback = Promise.withResolvers<{
      readonly outcome: "ok";
      readonly text: string;
      readonly revision: string;
    }>();
    const getEnvironments: string[] = [];
    let holdReadback = false;
    const harness = mountTeamPageOnPoolBuild(
      poolSource("editor"),
      handlers({
        hosts: [reachableHost],
        get: (params) => {
          getEnvironments.push(params.environmentId);
          if (holdReadback && params.environmentId === "env-a") {
            holdReadback = false;
            readbackStarted.resolve();
            return readback.promise;
          }
          return params.environmentId === "env-a"
            ? { outcome: "ok", ...currentA }
            : {
                outcome: "ok",
                text: "Other team's guide",
                revision: "other-rev",
              };
        },
        set: () => {
          setStarted.resolve();
          return setAnswer.promise;
        },
      }),
    );
    const Wrapper = (props: { readonly children: ReactNode }) => (
      <harness.Wrapper>
        <ConfigurationSourceContext.Provider value={source}>
          {props.children}
        </ConfigurationSourceContext.Provider>
      </harness.Wrapper>
    );
    retainFirstGuide(harness);
    const otherKey = guideQueryKey(reachableHost.hostId, "env-other");
    harness.queryClient.setQueryDefaults(otherKey, { gcTime: Infinity });
    harness.queryClient.setQueryData(otherKey, {
      outcome: "ok",
      text: "Unrelated team guide",
      revision: "unrelated-rev",
    });
    const otherUpdates =
      harness.queryClient.getQueryState(otherKey)?.dataUpdateCount;
    const view = render(<TeamGuide />, { wrapper: Wrapper });
    await screen.findByTestId("team-guide-input");
    replaceText("Saved on A");
    const settled = mutationSettlement(harness, null);
    const forcedRead = nextAutomaticGuideRead(
      harness,
      reachableHost.hostId,
      "env-a",
    );
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await setStarted.promise;
    if (source.kind !== "pool")
      throw new Error("guide source must be a pool environment");
    source = { ...source, environmentId: "env-b", roomId: "room-b" };
    view.rerender(<TeamGuide />);
    await waitFor(() =>
      expect(guideEditor().state.doc.toString()).toBe("Other team's guide"),
    );
    expect(
      document
        .querySelector("[data-agent-selection-guide-editor-shell]")
        ?.getAttribute("aria-disabled"),
    ).toBe("true");
    expect(
      screen.getByRole("button", { name: "Save" }).hasAttribute("disabled"),
    ).toBe(true);

    currentA = { text: "Saved on A", revision: "rev-A2" };
    holdReadback = true;
    await act(async () => {
      setAnswer.resolve({ outcome: "set" });
      expect(await settled).toBe("success");
      await readbackStarted.promise;
    });
    await act(async () => {
      readback.resolve({ outcome: "ok", ...currentA });
      await forcedRead;
    });
    await waitFor(() =>
      expect(
        harness.queryClient.getQueryData(
          guideQueryKey(reachableHost.hostId, "env-a"),
        ),
      ).toEqual({
        outcome: "ok",
        text: "Saved on A",
        revision: "rev-A2",
      }),
    );
    expect(guideEditor().state.doc.toString()).toBe("Other team's guide");
    expect(
      harness.queryClient.getQueryData(
        guideQueryKey(reachableHost.hostId, "env-b"),
      ),
    ).toEqual({
      outcome: "ok",
      text: "Other team's guide",
      revision: "other-rev",
    });
    expect(harness.queryClient.getQueryState(otherKey)?.dataUpdateCount).toBe(
      otherUpdates,
    );
    expect(getEnvironments).toEqual(["env-a", "env-b", "env-a"]);
    expect(harness.paramsOf("environment.configuration.guide.set")).toEqual([
      { environmentId: "env-a", text: "Saved on A", revision: "rev-A" },
    ]);
  });

  it("drops the stale guide after a failed reread, then Retry shows the latest revision", async () => {
    hostHasGuideV11(reachableHost.hostId, guideWrites);
    let read = 0;
    let save = 0;
    const harness = mountTeamPageOnPoolBuild(
      poolSource("editor"),
      handlers({
        hosts: [reachableHost],
        get: () => {
          read += 1;
          if (read === 1)
            return { outcome: "ok", text: "A guide", revision: "rev-A" };
          if (read === 2) {
            throw guideRpcFailure(
              "forced-guide-read-failed",
              "environment.configuration.guide.get",
            );
          }
          return save === 1
            ? { outcome: "ok", text: "B guide", revision: "rev-B" }
            : { outcome: "ok", text: "Draft D", revision: "rev-D" };
        },
        set: () => {
          save += 1;
          return save === 1 ? { outcome: "conflict" } : { outcome: "set" };
        },
      }),
    );
    render(<TeamGuide />, { wrapper: harness.Wrapper });
    await screen.findByTestId("team-guide-input");
    replaceText("Draft D");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(
      await screen.findByText("Couldn't read Acme's selection guide."),
    ).toBeTruthy();
    expect(screen.queryByTestId("team-guide-input")).toBeNull();
    expect(
      harness.queryClient.getQueryData(
        guideQueryKey(reachableHost.hostId, "env-a"),
      ),
    ).toBeUndefined();
    expect(toast.error).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByText("Showing the current guide");
    await waitFor(() =>
      expect(guideEditor().state.doc.toString()).toBe("B guide"),
    );
    expect(
      screen.getByText("The guide changed since you started editing"),
    ).toBeTruthy();
    await userEvent.click(
      screen.getByRole("button", { name: "Restore my draft" }),
    );
    expect(guideEditor().state.doc.toString()).toBe("Draft D");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(harness.paramsOf("environment.configuration.guide.set")).toEqual([
        { environmentId: "env-a", text: "Draft D", revision: "rev-A" },
        { environmentId: "env-a", text: "Draft D", revision: "rev-B" },
      ]),
    );
    expect(save).toBe(2);
  });

  it.each(["reply received", "reply lost"] as const)(
    "retires the matching draft after Retry before a peer update (Save %s)",
    async (reply) => {
      hostHasGuideV11(reachableHost.hostId, guideWrites);
      let current = { text: "A guide", revision: "rev-A" };
      let failNextRead = false;
      let saveCount = 0;
      const harness = mountTeamPageOnPoolBuild(
        poolSource("editor"),
        handlers({
          hosts: [reachableHost],
          get: () => {
            if (failNextRead) {
              failNextRead = false;
              throw guideRpcFailure(
                "committed-guide-reread-failed",
                "environment.configuration.guide.get",
              );
            }
            return { outcome: "ok", ...current };
          },
          set: (params) => {
            saveCount += 1;
            current = {
              text: params.text,
              revision: saveCount === 1 ? "rev-B" : "rev-D",
            };
            if (saveCount === 1) {
              failNextRead = true;
              if (reply === "reply lost") {
                throw guideRpcFailure(
                  "committed-guide-save-reply-lost",
                  "environment.configuration.guide.set",
                );
              }
            }
            return { outcome: "set" };
          },
        }),
      );
      render(<TeamGuide />, { wrapper: harness.Wrapper });
      await screen.findByTestId("team-guide-input");
      replaceText("B guide");
      await userEvent.click(screen.getByRole("button", { name: "Save" }));
      expect(
        await screen.findByText("Couldn't read Acme's selection guide."),
      ).toBeTruthy();
      expect(
        harness.queryClient.getQueryData(
          guideQueryKey(reachableHost.hostId, "env-a"),
        ),
      ).toBeUndefined();

      await userEvent.click(screen.getByRole("button", { name: "Retry" }));
      await waitFor(() => {
        expect(guideEditor().state.doc.toString()).toBe("B guide");
        expect(
          screen.getByRole("button", { name: "Save" }).hasAttribute("disabled"),
        ).toBe(true);
      });
      expect(
        harness.queryClient.getQueryData(
          guideQueryKey(reachableHost.hostId, "env-a"),
        ),
      ).toEqual({
        outcome: "ok",
        text: "B guide",
        revision: "rev-B",
      });

      current = { text: "Peer C", revision: "rev-C" };
      await act(async () => {
        await harness.queryClient.refetchQueries({
          queryKey: guideQueryKey(reachableHost.hostId, "env-a"),
          exact: true,
        });
      });
      await waitFor(() =>
        expect(guideEditor().state.doc.toString()).toBe("Peer C"),
      );
      expect(
        screen.getByRole("button", { name: "Save" }).hasAttribute("disabled"),
      ).toBe(true);

      replaceText("D guide");
      await userEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() =>
        expect(harness.paramsOf("environment.configuration.guide.set")).toEqual(
          [
            { environmentId: "env-a", text: "B guide", revision: "rev-A" },
            { environmentId: "env-a", text: "D guide", revision: "rev-C" },
          ],
        ),
      );
      await waitFor(() =>
        expect(
          harness.queryClient.getQueryData(
            guideQueryKey(reachableHost.hostId, "env-a"),
          ),
        ).toEqual({
          outcome: "ok",
          text: "D guide",
          revision: "rev-D",
        }),
      );
    },
  );

  it("restores D on the displayed hash when a deleted guide regenerates from A to B without a peer save", async () => {
    hostHasGuideV11(reachableHost.hostId, guideWrites);
    let current = { text: "Generated default A", revision: "hash-A" };
    const stored: string[] = [];
    const harness = mountTeamPageOnPoolBuild(
      poolSource("editor"),
      handlers({
        hosts: [reachableHost],
        get: () => ({ outcome: "ok", ...current }),
        set: (params) => {
          if (params.revision !== current.revision)
            return { outcome: "conflict" };
          stored.push(params.text);
          current = { text: params.text, revision: "hash-D" };
          return { outcome: "set" };
        },
      }),
    );
    render(<TeamGuide />, { wrapper: harness.Wrapper });
    await screen.findByTestId("team-guide-input");
    replaceText("Distinct draft D");
    // A deletion leaves the read generated locally until an explicit save.
    current = { text: "Generated default B", revision: "hash-B" };
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("The guide changed since you started editing");
    await waitFor(() =>
      expect(guideEditor().state.doc.toString()).toBe("Generated default B"),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Restore my draft" }),
    );
    expect(guideEditor().state.doc.toString()).toBe("Distinct draft D");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(harness.paramsOf("environment.configuration.guide.set")).toEqual([
        {
          environmentId: "env-a",
          text: "Distinct draft D",
          revision: "hash-A",
        },
        {
          environmentId: "env-a",
          text: "Distinct draft D",
          revision: "hash-B",
        },
      ]),
    );
    expect(guideEditor().state.doc.toString()).toBe("Distinct draft D");
    await waitFor(() => expect(guideEditor().state.readOnly).toBe(false));
    expect(stored).toEqual(["Distinct draft D"]);
    expect(
      harness.queryClient.getQueryData(
        guideQueryKey(reachableHost.hostId, "env-a"),
      ),
    ).toEqual({
      outcome: "ok",
      text: "Distinct draft D",
      revision: "hash-D",
    });
    expect(
      screen.getByRole("button", { name: "Save" }).hasAttribute("disabled"),
    ).toBe(true);
  });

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
    "rereads the original team after a late %s, keeping its feedback off the selected team",
    async (answer) => {
      hostHasGuideV11(reachableHost.hostId, guideWrites);
      const reply = Promise.withResolvers<{ readonly outcome: "conflict" }>();
      const initial = {
        outcome: "ok",
        text: "Same guide",
        revision: "same-revision",
      } as const;
      let changed = false;
      const harness = mountTeamPageOnPoolBuild(
        poolSource("editor"),
        handlers({
          hosts: [reachableHost],
          get: ({ environmentId }) =>
            changed && environmentId === "env-a"
              ? { outcome: "ok", text: "Team A winner", revision: "rev-A2" }
              : initial,
          set: () => reply.promise,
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
      replaceText("Draft from env-a");
      await userEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() =>
        expect(harness.paramsOf("environment.configuration.guide.set")).toEqual(
          [
            {
              environmentId: "env-a",
              text: "Draft from env-a",
              revision: initial.revision,
            },
          ],
        ),
      );
      if (source.kind !== "pool") throw new Error("Expected a team");
      source = { ...source, environmentId: "env-b", roomId: "room-b" };
      view.rerender(<TeamGuide />);
      await waitFor(() =>
        expect(guideEditor().state.doc.toString()).toBe(initial.text),
      );
      expect(guideEditor().state.readOnly).toBe(true);
      changed = answer === "typed conflict";
      if (changed) reply.resolve({ outcome: "conflict" });
      else
        reply.reject(
          guideRpcFailure(
            "late-save-env-a",
            "environment.configuration.guide.set",
          ),
        );
      await waitFor(() => expect(guideEditor().state.readOnly).toBe(false));
      expect(harness.paramsOf("environment.configuration.guide.get")).toEqual([
        { environmentId: "env-a" },
        { environmentId: "env-b" },
        { environmentId: "env-a" },
      ]);
      expect(
        screen.queryByText("The guide changed since you started editing"),
      ).toBeNull();
      expect(screen.queryByText("Couldn't save the guide.")).toBeNull();
      expect(toast.error).not.toHaveBeenCalled();
      replaceText("Draft in env-b");
      source = poolSource("editor");
      view.rerender(<TeamGuide />);
      if (changed) {
        await screen.findByText("Showing the current guide");
        expect(guideEditor().state.doc.toString()).toBe("Team A winner");
      } else {
        await screen.findByText("Couldn't save the guide.");
        await screen.findByTestId("team-guide-input");
        expect(guideEditor().state.doc.toString()).toBe("Draft from env-a");
      }
    },
  );

  it.each(["on B", "back on A", "during readback", "error on B"] as const)(
    "holds both computers and routes the write outcome to A for %s",
    async (timing) => {
      hostHasGuideV11(POOL_HOST_ID, guideWrites);
      hostHasGuideV11(reachableHost.hostId, guideWrites);
      hostHasGuideV11(secondHost.hostId, guideWrites);
      const initial = {
        outcome: "ok",
        text: "Same guide",
        revision: "rev-1",
      } as const;
      const winner = {
        outcome: "ok",
        text: "Winner A",
        revision: "rev-2",
      } as const;
      const reply = Promise.withResolvers<{ readonly outcome: "conflict" }>();
      const readStarted = Promise.withResolvers<void>();
      const read = Promise.withResolvers<typeof winner | typeof initial>();
      let changed = false;
      const harness: TeamPageHarness = mountTeamPageOnPoolBuild(
        poolSource("editor"),
        handlers({
          hosts: [reachableHost, secondHost],
          get: () => {
            if (
              !changed ||
              hostIdsOf(harness, "environment.configuration.guide.get").at(
                -1,
              ) === secondHost.hostId
            )
              return initial;
            readStarted.resolve();
            return read.promise;
          },
          set: () => reply.promise,
        }),
      );
      const pick = async (label: string, expectedText: string) => {
        await userEvent.click(
          screen.getByRole("combobox", { name: "Use another host" }),
        );
        await userEvent.click(
          within(await screen.findByRole("dialog")).getByText(label),
        );
        await waitFor(() =>
          expect(guideEditor().state.doc.toString()).toBe(expectedText),
        );
      };
      const expectLocked = () => {
        expect(guideEditor().state.readOnly).toBe(true);
        expect(
          screen.getByRole("button", { name: "Save" }).hasAttribute("disabled"),
        ).toBe(true);
        expect(
          screen.getByTestId("team-guide-revert").hasAttribute("disabled"),
        ).toBe(true);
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
              revision: initial.revision,
            },
          ],
        ),
      );
      if (timing !== "during readback") {
        await pick("Studio", initial.text);
        expectLocked();
        if (timing === "on B" || timing === "error on B") {
          await waitFor(() =>
            expect(
              harness.queryClient.getQueryState(
                guideQueryKey(reachableHost.hostId, "env-a"),
              ),
            ).toBeUndefined(),
          );
        } else {
          await pick("Mac mini", "Draft sent from A");
          expectLocked();
        }
      }
      const before = hostIdsOf(harness, "environment.configuration.guide.get");
      changed = true;
      await act(async () => {
        if (timing === "error on B")
          reply.reject(
            guideRpcFailure("lost-on-A", "environment.configuration.guide.set"),
          );
        else reply.resolve({ outcome: "conflict" });
        await readStarted.promise;
      });
      expect(hostIdsOf(harness, "environment.configuration.guide.get")).toEqual(
        [...before, reachableHost.hostId],
      );
      expectLocked();
      if (timing === "during readback") {
        await pick("Studio", initial.text);
        expectLocked();
      }
      read.resolve(timing === "error on B" ? initial : winner);
      if (timing !== "back on A") {
        await waitFor(() => expect(guideEditor().state.readOnly).toBe(false));
        expect(
          screen.queryByText("The guide changed since you started editing"),
        ).toBeNull();
        expect(guideEditor().state.doc.toString()).toBe(initial.text);
        replaceText("B's draft");
        expect(screen.queryByText("Couldn't save the guide.")).toBeNull();
        expect(toast.error).not.toHaveBeenCalled();
        await pick(
          "Mac mini",
          timing === "error on B" ? "Draft sent from A" : winner.text,
        );
      }
      if (timing === "error on B") {
        await screen.findByText("Couldn't save the guide.");
      } else {
        await screen.findByText("The guide changed since you started editing");
        await screen.findByText("Showing the current guide");
        await waitFor(() =>
          expect(guideEditor().state.doc.toString()).toBe(winner.text),
        );
        await userEvent.click(
          screen.getByRole("button", { name: "Restore my draft" }),
        );
      }
      expect(guideEditor().state.doc.toString()).toBe("Draft sent from A");
      if (timing !== "back on A") await pick("Studio", "B's draft");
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
    await screen.findByText("Couldn't save the guide.");
    expect(toast.error).not.toHaveBeenCalled();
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

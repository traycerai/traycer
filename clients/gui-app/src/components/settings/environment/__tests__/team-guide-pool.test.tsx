import "../../../../../__tests__/test-browser-apis";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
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
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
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

/**
 * The guide in a build with a pool: Traycer cloud answers for it, whether or
 * not a computer of the team is running. The editor itself is covered in
 * `team-guide-viewing-host.test.tsx`, on a build where a computer answers.
 */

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
  guideViewer.id = `guide-pool-test-${viewerSequence}`;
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

const GET = "environment.configuration.guide.get";
const SET = "environment.configuration.guide.set";
const RESET = "environment.configuration.guide.reset";
const UNSET_LINE =
  "Acme's agents use the default selection guide until someone saves one.";

function poolServesGuide(writes: readonly (typeof SET | typeof RESET)[]): void {
  negotiateMethodsOn(POOL_HOST_ID, {
    [GET]: { major: 1, minor: 1 },
    ...Object.fromEntries(
      writes.map((method) => [method, { major: 1, minor: 0 }]),
    ),
  });
}

function mount(options: {
  readonly role: "editor" | "viewer";
  readonly hosts: readonly (typeof reachableHost)[];
  readonly get: MockHandlerMap<HostRpcRegistry>[typeof GET];
  readonly set?: MockHandlerMap<HostRpcRegistry>[typeof SET];
}) {
  return mountTeamPageOnPoolBuild(poolSource(options.role), {
    [GET]: options.get,
    [SET]: options.set ?? (() => ({ outcome: "set" })),
    [RESET]: () => ({ outcome: "reset" }),
    "environment.host.list": () => ({ hosts: [...options.hosts] }),
    "environment.list": () => teamEnvironments,
  });
}

function guideEditor(): EditorView {
  const input = document.querySelector<HTMLElement>(
    "[data-testid='team-guide-input']",
  );
  const view = input === null ? null : EditorView.findFromDOM(input);
  if (view === null) throw new Error("guide editor not rendered");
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

const saveButton = () => screen.getByRole("button", { name: "Save" });

describe("TeamGuide on a pool build", () => {
  it.each([
    ["no computer of the team", []],
    ["a team computer that can't be reached", [false]],
    ["a team computer running", [true]],
  ] as const)(
    "reads, saves once and reads again through the pool with %s",
    async (_name, reachable) => {
      poolServesGuide([SET, RESET]);
      let current = { text: "Prefer sonnet", revision: "rev-1" };
      const harness = mount({
        role: "editor",
        hosts: reachable.map((value) => ({
          ...reachableHost,
          reachable: value,
        })),
        get: () => ({ outcome: "ok", ...current }),
        set: ({ text }) => {
          current = { text, revision: "rev-2" };
          return { outcome: "set" };
        },
      });
      render(<TeamGuide />, { wrapper: harness.Wrapper });
      await screen.findByTestId("team-guide-input");
      expect(guideEditor().state.doc.toString()).toBe("Prefer sonnet");
      replaceText("Prefer opus");
      act(() => {
        saveButton().click();
        saveButton().click();
      });
      await waitFor(() =>
        expect(hostIdsOf(harness, GET)).toEqual([POOL_HOST_ID, POOL_HOST_ID]),
      );
      await waitFor(() => expect(guideEditor().state.readOnly).toBe(false));
      expect(guideEditor().state.doc.toString()).toBe("Prefer opus");
      expect(harness.paramsOf(SET)).toEqual([
        { environmentId: "env-a", text: "Prefer opus", revision: "rev-1" },
      ]);
      expect(hostIdsOf(harness, SET)).toEqual([POOL_HOST_ID]);
      expect(screen.queryByText(/The guide needs a host/)).toBeNull();
      expect(screen.queryByText(/as reported by/)).toBeNull();
    },
  );

  it("writes the first guide against the unset revision with no computer of the team", async () => {
    poolServesGuide([SET, RESET]);
    const harness = mount({
      role: "editor",
      hosts: [],
      get: () => ({ outcome: "unset", revision: "rev-empty" }),
    });
    render(<TeamGuide />, { wrapper: harness.Wrapper });
    await screen.findByText(UNSET_LINE);
    await userEvent.click(screen.getByRole("button", { name: "Write one" }));
    replaceText("First guide");
    await userEvent.click(saveButton());
    await waitFor(() =>
      expect(harness.paramsOf(SET)).toEqual([
        { environmentId: "env-a", text: "First guide", revision: "rev-empty" },
      ]),
    );
  });

  it("shows a member who may only read that no guide is saved, with no way to write one", async () => {
    poolServesGuide([SET, RESET]);
    const harness = mount({
      role: "viewer",
      hosts: [],
      get: () => ({ outcome: "unset", revision: "rev-empty" }),
    });
    render(<TeamGuide />, { wrapper: harness.Wrapper });
    await screen.findByText(UNSET_LINE);
    expect(screen.queryByRole("button", { name: "Write one" })).toBeNull();
  });

  it("keeps the draft when someone else saved first", async () => {
    poolServesGuide([SET, RESET]);
    let current = { text: "Original", revision: "rev-1" };
    const harness = mount({
      role: "editor",
      hosts: [],
      get: () => ({ outcome: "ok", ...current }),
      set: () => {
        current = { text: "Theirs", revision: "rev-2" };
        return { outcome: "conflict" };
      },
    });
    render(<TeamGuide />, { wrapper: harness.Wrapper });
    await screen.findByTestId("team-guide-input");
    replaceText("Mine");
    await userEvent.click(saveButton());
    await screen.findByText("Showing the current guide");
    await waitFor(() =>
      expect(guideEditor().state.doc.toString()).toBe("Theirs"),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Restore my draft" }),
    );
    expect(guideEditor().state.doc.toString()).toBe("Mine");
  });

  it("shows a late failed save on its own team only, with no toast over another", async () => {
    poolServesGuide([SET, RESET]);
    const reply = Promise.withResolvers<{ readonly outcome: "set" }>();
    const harness = mount({
      role: "editor",
      hosts: [],
      get: () => ({ outcome: "ok", text: "Same guide", revision: "rev-1" }),
      set: () => reply.promise,
    });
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
    await userEvent.click(saveButton());
    await waitFor(() => expect(harness.paramsOf(SET)).toHaveLength(1));

    if (source.kind !== "pool") throw new Error("Expected a team");
    source = { ...source, environmentId: "env-b", roomId: "room-b" };
    view.rerender(<TeamGuide />);
    await waitFor(() =>
      expect(guideEditor().state.doc.toString()).toBe("Same guide"),
    );
    // One write at a time, also across teams.
    expect(guideEditor().state.readOnly).toBe(true);
    reply.reject(
      new HostRpcError({
        code: "RPC_ERROR",
        message: "The save did not finish.",
        requestId: "late-save-env-a",
        method: SET,
        fatalDetails: null,
      }),
    );
    await waitFor(() => expect(guideEditor().state.readOnly).toBe(false));
    expect(screen.queryByText("Couldn't save the guide.")).toBeNull();
    expect(toast.error).not.toHaveBeenCalled();

    source = poolSource("editor");
    view.rerender(<TeamGuide />);
    await screen.findByText("Couldn't save the guide.");
    await screen.findByTestId("team-guide-input");
    expect(guideEditor().state.doc.toString()).toBe("Draft from env-a");
  });

  it("keeps the guide readable while the pool does not take saves", async () => {
    poolServesGuide([]);
    const harness = mount({
      role: "editor",
      hosts: [reachableHost],
      get: () => ({ outcome: "ok", text: "Prefer sonnet", revision: "rev-1" }),
    });
    render(<TeamGuide />, { wrapper: harness.Wrapper });
    expect(
      (await screen.findByTestId("team-guide-read-only")).textContent,
    ).toContain("Prefer sonnet");
    expect(screen.queryByTestId("team-guide-revert")).toBeNull();
  });
});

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
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostRpcError } from "@traycer/protocol/host-transport/remote/rpc-types";
import {
  type EnvironmentHostListResponseV12,
  type EnvironmentHostRecordV12,
  type EnvironmentPreviewLocalFactsResponse,
} from "@traycer/protocol/host/environment/contracts";
import { invalidateEnvironmentReads } from "@/hooks/environment/use-environment-cloud";
import { TeamGuide } from "@/components/settings/environment/team-guide";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { negotiateMethods } from "./mcp-skills-test-support";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import {
  answerTeamHostList,
  authnAnswer,
  mountTeamPage,
  mountTeamPageNegotiating,
  hostIdsOf,
  personalPoolSource,
  poolSource,
  requireTeamEnvironmentAuthnBinding,
  requireTeamHostClient,
  resetTeamPageHarness,
} from "./team-configuration-test-support";

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => requireTeamHostClient(),
  useHostBinding: () => requireTeamEnvironmentAuthnBinding(),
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
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), message: vi.fn() },
}));

afterEach(() => {
  vi.mocked(toast.error).mockClear();
  cleanup();
  resetTeamPageHarness();
  resetNegotiatedManifests();
  useSettingsEnvironmentPickStore.setState({ pick: null });
  useSelectionAuthorityStore.getState().reset();
});

const host: EnvironmentHostRecordV12 = {
  hostId: mockLocalHostEntry.hostId,
  hostLabel: "Mac mini",
  hostPlatform: "darwin",
  enrolledByUserId: "u-1",
  kind: "personal",
  boundAt: 1,
  reachable: true,
  lastReportedAt: 1,
  hasLocalRow: false,
  applied: [],
};

const environmentList = {
  environments: [
    {
      environmentId: "env-a",
      ownerKind: "organization" as const,
      ownerId: "team-a",
      roomId: "room-a",
      label: "Acme",
      effectiveRole: "admin" as const,
      kind: "team" as const,
      hostCount: 1,
      providerHandle: "handle-a",
    },
    {
      environmentId: "env-personal",
      ownerKind: "user" as const,
      ownerId: "user-me",
      roomId: "room-personal",
      label: "Me",
      effectiveRole: "owner" as const,
      kind: "personal" as const,
      hostCount: 1,
      providerHandle: null,
    },
  ],
};

describe("TeamGuide", () => {
  const guideHandlers = (
    state: { text: string; revision: string },
    handlers: { onSet?: () => { outcome: "set" | "conflict" | "not_served" } },
  ) =>
    ({
      "environment.host.list": () => ({ hosts: [host] }),
      "environment.list": () => environmentList,
      "environment.configuration.guide.get": () => ({
        outcome: "ok" as const,
        ...state,
      }),
      "environment.configuration.guide.set": () =>
        handlers.onSet?.() ?? { outcome: "set" as const },
    }) as const;

  // A build with no pool: the window's host serves the guide and advertises its writes.
  beforeEach(() => {
    negotiateMethods({
      "environment.configuration.guide.set": { major: 1, minor: 0 },
      "environment.configuration.guide.reset": { major: 1, minor: 0 },
    });
  });

  function editorOf(): HTMLElement {
    const element = document.querySelector<HTMLElement>(
      "[data-testid='team-guide-input']",
    );
    if (element === null) throw new Error("guide editor not rendered");
    return element;
  }
  function replaceText(text: string): void {
    act(() => {
      const view = EditorView.findFromDOM(editorOf());
      if (view === null) throw new Error("no CodeMirror view");
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: text },
      });
    });
  }

  it("says the guide needs a host, exactly, when a build with no pool's host does not serve the team's room", async () => {
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.host.list": () => ({ hosts: [host] }),
      "environment.list": () => environmentList,
      "environment.configuration.guide.get": () => ({ outcome: "not_served" }),
    });
    render(<TeamGuide />, { wrapper: harness.Wrapper });

    await waitFor(() => {
      // One host, and it is the one being read: there is nothing to switch
      // to, so the opening is the whole line and no verb is offered.
      expect(screen.getByRole("status").textContent).toBe(
        "The guide needs a host running Acme.",
      );
    });
    expect(harness.paramsOf("environment.configuration.guide.get")).toEqual([
      { environmentId: "env-a" },
    ]);
  });

  it.each([
    [
      "a team",
      poolSource("editor"),
      "This replaces Acme's selection guide with the default for every member. Changes anyone made to it are lost.",
    ],
    [
      "Personal",
      personalPoolSource(),
      "This replaces your selection guide with the default on every computer and sandbox running Personal. Your changes to it are lost.",
    ],
  ])(
    "confirms a guide reset for %s in that configuration's words",
    async (_name, source, sentence) => {
      const harness = mountTeamPage(
        source,
        guideHandlers({ text: "Prefer sonnet", revision: "rev-1" }, {}),
      );
      render(<TeamGuide />, { wrapper: harness.Wrapper });

      await userEvent.click(await screen.findByTestId("team-guide-revert"));
      const dialog = await screen.findByRole("dialog");
      expect(
        within(dialog).getByText("Reset to default instructions?"),
      ).toBeTruthy();
      await waitFor(() => {
        expect(within(dialog).getByText(sentence)).toBeTruthy();
      });
      expect(
        within(dialog).getByRole("button", { name: "Reset to default" }),
      ).toBeTruthy();
    },
  );

  it("gives a viewer the guide text with no editor verbs", async () => {
    const harness = mountTeamPage(
      poolSource("viewer"),
      guideHandlers({ text: "Prefer sonnet", revision: "rev-1" }, {}),
    );
    render(<TeamGuide />, { wrapper: harness.Wrapper });

    await waitFor(() => {
      expect(
        document.querySelector("[data-testid='team-guide-read-only']"),
      ).not.toBeNull();
    });
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(screen.queryByTestId("team-guide-revert")).toBeNull();
    expect(
      document.querySelector("[data-testid='team-guide-input']"),
    ).toBeNull();
  });

  it("quotes the opaque revision on set, and a conflict rereads the current text beside the conflict line", async () => {
    let state = { text: "Prefer sonnet", revision: "rev-opaque-1" };
    const harness = mountTeamPage(poolSource("editor"), {
      ...guideHandlers(state, {}),
      "environment.configuration.guide.get": () => ({
        outcome: "ok" as const,
        ...state,
      }),
      "environment.configuration.guide.set": () => {
        state = { text: "Prefer opus", revision: "rev-opaque-2" };
        return { outcome: "conflict" };
      },
    });
    render(<TeamGuide />, { wrapper: harness.Wrapper });

    await waitFor(() => {
      expect(
        document.querySelector("[data-testid='team-guide-input']"),
      ).not.toBeNull();
    });
    replaceText("Mine");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(harness.paramsOf("environment.configuration.guide.set")).toEqual([
      { environmentId: "env-a", text: "Mine", revision: "rev-opaque-1" },
    ]);
    expect(
      await screen.findByText("Changed by another member a moment ago"),
    ).toBeTruthy();
    await waitFor(() => {
      const view = EditorView.findFromDOM(editorOf());
      expect(view?.state.doc.toString()).toBe("Prefer opus");
    });
  });

  it("says the guide could not be saved when the host answers not_served", async () => {
    const harness = mountTeamPage(poolSource("editor"), {
      ...guideHandlers(
        { text: "Prefer sonnet", revision: "rev-1" },
        { onSet: () => ({ outcome: "not_served" }) },
      ),
    });
    render(<TeamGuide />, { wrapper: harness.Wrapper });

    await waitFor(() => {
      expect(
        document.querySelector("[data-testid='team-guide-input']"),
      ).not.toBeNull();
    });
    replaceText("Mine");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));

    expect((await screen.findByRole("status")).textContent).toBe(
      "Couldn't save the guide.",
    );
    expect(harness.paramsOf("environment.configuration.guide.set")).toEqual([
      { environmentId: "env-a", text: "Mine", revision: "rev-1" },
    ]);
  });

  it("says the guide could not be reset and closes the confirmation when the host answers not_served", async () => {
    const harness = mountTeamPage(poolSource("editor"), {
      ...guideHandlers({ text: "Prefer sonnet", revision: "rev-1" }, {}),
      "environment.configuration.guide.reset": () => ({
        outcome: "not_served",
      }),
    });
    render(<TeamGuide />, { wrapper: harness.Wrapper });

    await userEvent.click(await screen.findByTestId("team-guide-revert"));
    await userEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Reset to default",
      }),
    );

    expect((await screen.findByRole("status")).textContent).toBe(
      "Couldn't reset the guide.",
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
  });
});

describe("TeamPlans' unlink sheet when authn answers the host list again", () => {
  async function openUnlinkNamingMacMini() {
    // The turns running on the plan are counted by the window's own computer,
    // which authn's host list names Mac mini.
    useSelectionAuthorityStore.setState({
      effectiveHostId: mockLocalHostEntry.hostId,
    });
    const harness = mountTeamPage(poolSource("admin"), {
      "environment.plans.list": () => ({
        plans: [
          {
            profileId: "prof-1",
            bindingVersion: 7,
            harness: "claude",
            status: "linked" as const,
            linkedBy: { name: "Ada", you: false },
          },
        ],
      }),
      "environment.list": () => environmentList,
      "environment.secrets.list": () => ({ secrets: [], removed: [] }),
      "environment.configuration.items": () => ({ items: [] }),
      "environment.host.list": () => ({ hosts: [host] }),
      "environment.previewLocalFacts": () => ({
        activeTurns: 2,
        terminals: null,
      }),
    });
    render(<TeamPlans providerId="claude-code" />, {
      wrapper: harness.Wrapper,
    });
    const card = await screen.findByRole("region", { name: "Plans" });
    await userEvent.click(within(card).getByRole("button", { name: "Unlink" }));
    const dialog = await screen.findByRole("dialog");
    await waitFor(() =>
      expect(within(dialog).getByText(/On Mac mini only\./)).toBeTruthy(),
    );
    return { harness, dialog };
  }

  it.each([
    ["a 403 environment_action_forbidden", 403, "environment_action_forbidden"],
    ["a 404 environment_not_found", 404, "environment_not_found"],
  ])(
    "calls the serving host by no name after %s",
    async (_label, status, code) => {
      const { harness, dialog } = await openUnlinkNamingMacMini();

      answerTeamHostList(harness, "env-a", authnAnswer(status, { code }));
      await act(() =>
        invalidateEnvironmentReads(harness.queryClient, [
          "environment.host.list",
        ]),
      );

      await waitFor(() =>
        expect(
          within(dialog).getByText(/On the serving host only\./),
        ).toBeTruthy(),
      );
      expect(within(dialog).queryByText(/Mac mini/)).toBeNull();
    },
  );

  it("still names the serving host through a 503", async () => {
    const { harness, dialog } = await openUnlinkNamingMacMini();

    answerTeamHostList(
      harness,
      "env-a",
      authnAnswer(503, { error: "temporarily unavailable" }),
    );
    await act(() =>
      invalidateEnvironmentReads(harness.queryClient, [
        "environment.host.list",
      ]),
    );

    expect(within(dialog).getByText(/On Mac mini only\./)).toBeTruthy();
  });
});

import { vi as vitest } from "vitest";

const toasts = vitest.hoisted(() => ({
  success: vitest.fn(),
  info: vitest.fn(),
}));
vitest.mock("sonner", async (importOriginal) => ({
  ...(await importOriginal<typeof import("sonner")>()),
  toast: {
    success: toasts.success,
    info: toasts.info,
    warning: vitest.fn(),
    error: vitest.fn(),
    message: vitest.fn(),
    dismiss: vitest.fn(),
  },
}));

vitest.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => "u-admin",
}));

const openLinkMock = vitest.hoisted(() =>
  vitest.fn<(url: string, kind: string, event: object | null) => Promise<void>>(
    () => Promise.resolve(),
  ),
);
vitest.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => openLinkMock,
}));

import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ReactNode } from "react";
import type { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import type {
  EnvironmentMembersInviteResponse,
  EnvironmentMembersRemovePreviewResponse,
  EnvironmentMembersRemoveResponse,
  EnvironmentMembersResponseV12,
  EnvironmentMembersSetRoleResponse,
} from "@traycer/protocol/host/environment/contracts";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  mountTeamPage,
  resetTeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { reachableHost } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import {
  DASHBOARD_ORIGIN,
  dashboardRunnerHost,
} from "@/components/settings/host-scope/__tests__/host-access-test-support";
import { MembersView } from "@/components/settings/members/members-view";
import type {
  MembersDetailsSubject,
  MembersInviteOutcome,
  MembersListMember,
  MembersRemoveOutcome,
  MembersSetRoleOutcome,
  TeamRole,
} from "@/components/settings/members/types";
import {
  useEnvironmentMembersWrites,
  type EnvironmentMembersWrites,
} from "@/hooks/environment/use-environment-members-writes";
import type { HostRpcRegistry } from "@/lib/host";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { setMobileApp, setMobileAppPlatform } from "@/lib/mobile-app";
import type { IAppStorefrontHost } from "@traycer-clients/shared/platform/runner-host";
import {
  BUYING_CASES,
  SAYS_OF_BUYING,
  enterBuyingCase,
  leaveBuyingCase,
  FakeAppStorefront,
} from "../../../../../__tests__/buying-cases";

/** The App Store account of the next drawn view's shell. */
let appStorefront: IAppStorefrontHost | null = null;

afterEach(() => {
  cleanup();
  openLinkMock.mockReset();
  resetTeamPageHarness();
  useSelectionAuthorityStore.getState().reset();
  toasts.success.mockReset();
  toasts.info.mockReset();
  appStorefront = null;
  leaveBuyingCase();
});

function member(
  userId: string,
  displayName: string,
  role: TeamRole,
  overrides: Partial<MembersListMember>,
): MembersListMember {
  return {
    userId,
    displayName,
    email: `${userId}@acme.test`,
    effectiveRole: role,
    linkedPlan: false,
    inviteState: "accepted",
    invitedAddress: null,
    ...overrides,
  };
}

const ADMIN = member("u-admin", "Ada", "admin", {});
const SECOND_ADMIN = member("u-admin2", "Grace", "admin", {});
const EDITOR = member("u-editor", "Priya", "editor", { linkedPlan: true });
const PENDING = member("u-pending", "", "viewer", {
  inviteState: "pending",
  invitedAddress: "new@acme.test",
  email: null,
  displayName: null,
});

/** What the host answers `environment.members.removePreview` with. */
const PREVIEW: EnvironmentMembersRemovePreviewResponse = {
  activeTurns: 2,
  terminals: 1,
  localHostId: "host-local",
  sharedSignIns: ["github"],
  paidSandboxes: [],
  linkedPlan: null,
};

type PreviewAnswer = (
  userId: string,
) =>
  | EnvironmentMembersRemovePreviewResponse
  | Promise<EnvironmentMembersRemovePreviewResponse>;

/**
 * Stands in for the page's Details entry, which the view is handed rather than
 * owning: a trigger whose panel is open state of its own. That state is the
 * point — a case can tell a pick the view withdrew from an entry the view
 * remounted, which looks identical from the outside until the drawer someone
 * just opened disappears with it.
 */
function DetailsEntry(props: { readonly subjectKey: string }): ReactNode {
  const [open, setOpen] = useState(false);
  const key = props.subjectKey.length === 0 ? "notice" : props.subjectKey;
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Details
      </button>
      {open ? <span data-testid={`details-open-${key}`}>Open</span> : null}
    </>
  );
}

function membersRead(
  members: readonly MembersListMember[],
  legacyRoleNoticeSeenAt: number | null,
): EnvironmentMembersResponseV12 {
  return {
    members: members.map((entry) => ({ ...entry, avatarUrl: null })),
    nextCursor: null,
    legacyRoleNoticeSeenAt,
    legacyMembers: [],
  };
}

function renderView(options: {
  readonly viewerRole: TeamRole;
  readonly members: readonly MembersListMember[];
  readonly currentUserId: string;
  readonly legacyRoleNoticeSeenAt: number | null;
  readonly removeOutcome: MembersRemoveOutcome;
  readonly setRoleOutcome: MembersSetRoleOutcome;
  readonly preview: PreviewAnswer;
}): {
  readonly onSetRole: Mock<
    (input: {
      userId: string;
      role: TeamRole;
    }) => Promise<MembersSetRoleOutcome>
  >;
  readonly onRemove: Mock<
    (input: { userId: string }) => Promise<MembersRemoveOutcome>
  >;
  readonly onNoticeSeen: Mock<() => void>;
  readonly onRetryMembers: Mock<() => void>;
  /** The real client the view reads through, for settling assertions. */
  readonly queryClient: QueryClient;
  /** Draws the same mounted page for a team of this id and name. */
  readonly showTeam: (environmentId: string, teamName: string) => void;
} {
  useSelectionAuthorityStore.setState({
    effectiveHostId: mockLocalHostEntry.hostId,
    servingPeer: { kind: "computer", hostId: mockLocalHostEntry.hostId },
  });
  const harness = mountTeamPage(
    { kind: "host" },
    {
      "environment.members": () =>
        membersRead(options.members, options.legacyRoleNoticeSeenAt),
      "environment.host.list": () => ({
        hosts: [{ ...reachableHost, hostId: mockLocalHostEntry.hostId }],
      }),
      "environment.members.removePreview": (params) =>
        options.preview(params.userId),
    },
  );
  const onSetRole = vi.fn((_input: { userId: string; role: TeamRole }) =>
    Promise.resolve(options.setRoleOutcome),
  );
  const onRemove = vi.fn((_input: { userId: string }) =>
    Promise.resolve(options.removeOutcome),
  );
  const onNoticeSeen = vi.fn(() => undefined);
  const onRetryMembers = vi.fn(() => undefined);
  const rowDetails = (subject: MembersDetailsSubject): ReactNode => (
    <DetailsEntry subjectKey={subject.key} />
  );
  const shell = dashboardRunnerHost();
  // The mock shell declares no storefront of its own.
  Object.assign(shell, { appStorefront });
  const page = (environmentId: string, teamName: string): ReactNode => (
    <harness.Wrapper>
      <RunnerHostContext.Provider value={shell}>
        <MembersView
          environmentId={environmentId}
          teamName={teamName}
          teamHandle="acme"
          currentUserId={options.currentUserId}
          viewerRole={options.viewerRole}
          membersRead="ready"
          members={options.members}
          legacyMembers={["Priya"]}
          legacyRoleNoticeSeenAt={options.legacyRoleNoticeSeenAt}
          rowDetails={rowDetails}
          onRetryMembers={onRetryMembers}
          onInvite={(): Promise<MembersInviteOutcome> =>
            Promise.resolve({ outcome: "sent", seatDelta: null })
          }
          onSetRole={onSetRole}
          onRemove={onRemove}
          invitePending={false}
          setRolePending={false}
          removePending={false}
          hostLabel={(hostId) =>
            hostId === mockLocalHostEntry.hostId ? "This Mac" : null
          }
          onNoticeSeen={onNoticeSeen}
        />
      </RunnerHostContext.Provider>
    </harness.Wrapper>
  );
  const drawn = render(page("env-1", "Acme"));
  return {
    onSetRole,
    onRemove,
    onNoticeSeen,
    onRetryMembers,
    queryClient: harness.queryClient,
    showTeam: (environmentId, teamName) =>
      drawn.rerender(page(environmentId, teamName)),
  };
}

const BASE = {
  currentUserId: "u-admin",
  legacyRoleNoticeSeenAt: 1,
  removeOutcome: { outcome: "removed" } satisfies MembersRemoveOutcome,
  setRoleOutcome: { outcome: "changed" } satisfies MembersSetRoleOutcome,
  preview: (): EnvironmentMembersRemovePreviewResponse => PREVIEW,
};

function rowOf(userId: string): HTMLElement {
  const row = screen
    .getAllByTestId("members-row")
    .find((candidate) => candidate.dataset.memberId === userId);
  if (row === undefined) throw new Error(`no row for ${userId}`);
  return row;
}

interface DeferredPreviews {
  readonly answer: PreviewAnswer;
  readonly resolve: (
    userId: string,
    preview: EnvironmentMembersRemovePreviewResponse,
  ) => void;
  readonly delivered: (userId: string) => boolean;
}

/**
 * Previews the test answers by hand, one per member. `delivered` says the
 * answer has left the host boundary, so a case that expects an answer to
 * change nothing can wait for it before asserting that nothing changed.
 */
function deferredPreviews(): DeferredPreviews {
  const answers = new Map<
    string,
    Promise<EnvironmentMembersRemovePreviewResponse>
  >();
  const pending = new Map<
    string,
    (preview: EnvironmentMembersRemovePreviewResponse) => void
  >();
  const delivered = new Set<string>();
  return {
    answer: (userId) => {
      const existing = answers.get(userId);
      if (existing !== undefined) return existing;
      // Both consume the member's held answer without replacing its resolver.
      const answer = new Promise<EnvironmentMembersRemovePreviewResponse>(
        (resolve) => {
          pending.set(userId, resolve);
        },
      ).then((preview) => {
        delivered.add(userId);
        return preview;
      });
      answers.set(userId, answer);
      return answer;
    },
    resolve: (userId, preview) => {
      const settle = pending.get(userId);
      if (settle === undefined) throw new Error(`no preview for ${userId}`);
      act(() => {
        settle(preview);
      });
    },
    delivered: (userId) => delivered.has(userId),
  };
}

describe("MembersView", () => {
  it("keeps the invite form mounted for its closing animation", async () => {
    const user = userEvent.setup();
    const computed = window.getComputedStyle.bind(window);
    using _styles = vi
      .spyOn(window, "getComputedStyle")
      .mockImplementation((element, pseudo) => {
        const style = computed(element, pseudo);
        Object.defineProperty(style, "animationName", {
          configurable: true,
          get: () =>
            element.getAttribute("data-state") === "closed"
              ? "closing"
              : "none",
        });
        return style;
      });
    renderView({ ...BASE, viewerRole: "admin", members: [ADMIN, EDITOR] });
    await user.click(screen.getByRole("button", { name: "Invite" }));
    const email = await screen.findByTestId("members-invite-email");
    await user.keyboard("{Escape}");
    expect(email.closest('[data-state="closed"]')?.isConnected).toBe(true);
  });

  it("shows an admin the header, seats link, Invite, role selects and Remove", () => {
    renderView({
      ...BASE,
      viewerRole: "admin",
      members: [ADMIN, SECOND_ADMIN, EDITOR, PENDING],
    });
    expect(
      screen.getByText(
        "Who is in Acme and what each person can change. Seats and allowances are on the dashboard.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /Manage seats and allowances/ }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Invite" })).toBeTruthy();
    expect(
      screen.getByRole("combobox", { name: "Role for Priya" }),
    ).toBeTruthy();
    expect(
      screen.getByText("linked a Claude plan", { exact: false }),
    ).toBeTruthy();
    expect(screen.getByText("new@acme.test")).toBeTruthy();
    expect(
      screen.getAllByRole("button", { name: "Remove" }).length,
    ).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Revoke" })).toBeTruthy();
  });

  it("shows a Viewer row and offers Viewer in the role picker", async () => {
    const user = userEvent.setup();
    const viewer = member("u-viewer", "Sam", "viewer", {
      email: "sam@acme.test",
    });
    renderView({
      ...BASE,
      viewerRole: "admin",
      members: [ADMIN, EDITOR, viewer],
    });
    const row = rowOf("u-viewer");
    expect(
      within(row).getByRole("combobox", { name: "Role for Sam" }),
    ).toBeTruthy();
    expect(within(row).getByText("Viewer")).toBeTruthy();
    await user.click(
      within(rowOf("u-editor")).getByRole("combobox", {
        name: "Role for Priya",
      }),
    );
    expect(await screen.findByRole("option", { name: "Viewer" })).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(
      within(rowOf("u-editor")).getByRole("combobox", {
        name: "Role for Priya",
      }),
    ).toBeTruthy();
  });

  it.each([
    ["Editor", "editor"],
    ["Viewer", "viewer"],
  ] as const)(
    "shows a %s seat no membership mutation controls and a pending summary",
    (_label, viewerRole) => {
      renderView({
        ...BASE,
        viewerRole,
        currentUserId: "u-editor",
        members: [ADMIN, EDITOR, PENDING],
      });
      expect(screen.queryByRole("button", { name: "Invite" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Revoke" })).toBeNull();
      expect(screen.queryByRole("combobox")).toBeNull();
      expect(screen.queryByText("new@acme.test")).toBeNull();
      const summary = screen.getByTestId("members-pending-summary");
      expect(within(summary).getByText("Invited · 1 pending")).toBeTruthy();
    },
  );

  it("refuses the last admin with the remedy, no role select and no Remove", () => {
    renderView({ ...BASE, viewerRole: "admin", members: [ADMIN, EDITOR] });
    const adminRow = screen
      .getAllByTestId("members-row")
      .find((row) => row.getAttribute("data-member-id") === "u-admin");
    if (adminRow === undefined) throw new Error("admin row missing");
    expect(
      within(adminRow).getByText(/Promote another admin first\./i),
    ).toBeTruthy();
    expect(within(adminRow).queryByRole("combobox")).toBeNull();
    expect(
      within(adminRow).queryByRole("button", { name: "Remove" }),
    ).toBeNull();
  });

  it("names the remedy when Remove answers plan_required", async () => {
    const user = userEvent.setup();
    renderView({
      ...BASE,
      viewerRole: "admin",
      members: [ADMIN, EDITOR],
      removeOutcome: { outcome: "plan_required" },
    });
    await user.click(screen.getByRole("button", { name: "Remove" }));
    await user.click(await screen.findByTestId("members-remove-confirm"));
    const banner = await screen.findByTestId("members-banner");
    expect(banner.textContent).toContain(
      "Acme has no plan. Add one on the dashboard.",
    );
    await user.keyboard("{Escape}");
    await user.click(screen.getByTestId("members-plan-required-link"));
    expect(openLinkMock).toHaveBeenCalledTimes(1);
    expect(openLinkMock.mock.calls[0]?.[0]).toBe(
      `${DASHBOARD_ORIGIN}/team/acme/billing`,
    );
  });

  it("shows the remove preview without a clock and closes on a pending removal", async () => {
    const user = userEvent.setup();
    const { onRemove } = renderView({
      ...BASE,
      viewerRole: "admin",
      members: [ADMIN, EDITOR],
    });
    await user.click(screen.getByRole("button", { name: "Remove" }));
    const dialog = await screen.findByTestId("members-remove-preview-table");
    const text =
      dialog.closest("[data-testid='members-remove-preview']")?.textContent ??
      "";
    expect(text).toContain("2 turns and 1 terminal on This Mac");
    expect(text).not.toContain("within a minute");
    expect(text).not.toContain("next turn");
    expect(text).not.toContain("after 30 days");
    await user.click(screen.getByTestId("members-remove-confirm"));
    await waitFor(() =>
      expect(onRemove).toHaveBeenCalledWith({ userId: "u-editor" }),
    );
    await waitFor(() =>
      expect(screen.queryByTestId("members-remove-preview")).toBeNull(),
    );
  });

  it("omits the activity line when the host reports null counts", async () => {
    const user = userEvent.setup();
    renderView({
      ...BASE,
      viewerRole: "admin",
      members: [ADMIN, EDITOR],
      preview: () => ({
        ...PREVIEW,
        activeTurns: null,
        terminals: null,
        localHostId: null,
      }),
    });
    await user.click(screen.getByRole("button", { name: "Remove" }));
    const table = await screen.findByTestId("members-remove-preview-table");
    expect(table.textContent).not.toMatch(/\d+ turns?/);
  });

  it("shows the legacy notice to an admin without reporting it seen, until Dismiss", async () => {
    const user = userEvent.setup();
    const { onNoticeSeen } = renderView({
      ...BASE,
      viewerRole: "admin",
      legacyRoleNoticeSeenAt: null,
      members: [ADMIN, EDITOR],
    });
    expect(screen.getByTestId("members-legacy-notice").textContent).toContain(
      "Priya can now edit.",
    );
    expect(onNoticeSeen).not.toHaveBeenCalled();

    await user.click(screen.getByTestId("members-legacy-notice-dismiss"));

    expect(onNoticeSeen).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("members-legacy-notice")).toBeNull();
  });

  it("tags the member the notice names by name, else by email, and asks a nameless row to retry", async () => {
    const user = userEvent.setup();
    const emailOnly = member("u-mail", "", "viewer", {
      displayName: null,
      email: "mail@acme.test",
    });
    const unloaded = member("u-ghost", "", "viewer", {
      displayName: null,
      email: null,
    });
    const { onRetryMembers } = renderView({
      ...BASE,
      viewerRole: "admin",
      members: [ADMIN, EDITOR, emailOnly, unloaded],
    });
    expect(within(rowOf("u-editor")).getByText("gained editing")).toBeTruthy();
    expect(within(rowOf("u-mail")).getByText("mail@acme.test")).toBeTruthy();
    expect(within(rowOf("u-mail")).queryByText("gained editing")).toBeNull();

    await user.click(
      within(rowOf("u-ghost")).getByRole("button", { name: "Retry" }),
    );
    expect(onRetryMembers).toHaveBeenCalledTimes(1);
  });

  it("does not show the legacy notice to a non-admin", () => {
    const { onNoticeSeen } = renderView({
      ...BASE,
      viewerRole: "editor",
      currentUserId: "u-editor",
      legacyRoleNoticeSeenAt: null,
      members: [ADMIN, EDITOR],
    });
    expect(screen.queryByTestId("members-legacy-notice")).toBeNull();
    expect(onNoticeSeen).not.toHaveBeenCalled();
  });
});

describe("MembersView demotion", () => {
  it("confirms an admin's demotion to editor before writing it", async () => {
    const user = userEvent.setup();
    const { onSetRole } = renderView({
      ...BASE,
      viewerRole: "admin",
      members: [ADMIN, SECOND_ADMIN, EDITOR],
    });
    await user.click(screen.getByRole("combobox", { name: "Role for Grace" }));
    await user.click(await screen.findByRole("option", { name: "Editor" }));

    expect(
      await screen.findByText("Change Grace's role in Acme to editor?"),
    ).toBeTruthy();
    expect(screen.getByTestId("members-demotion-loss").textContent).toBe(
      "Grace can no longer invite people or change roles.",
    );
    expect(screen.getByTestId("members-demotion-confirm").textContent).toBe(
      "Change to editor",
    );
    expect(onSetRole).not.toHaveBeenCalled();

    await user.click(screen.getByTestId("members-demotion-confirm"));
    await waitFor(() =>
      expect(onSetRole).toHaveBeenCalledWith({
        userId: "u-admin2",
        role: "editor",
      }),
    );
  });

  it("confirms an editor's demotion to Viewer with the read-only copy", async () => {
    const user = userEvent.setup();
    const { onSetRole } = renderView({
      ...BASE,
      viewerRole: "admin",
      members: [ADMIN, EDITOR],
    });
    await user.click(screen.getByRole("combobox", { name: "Role for Priya" }));
    await user.click(await screen.findByRole("option", { name: "Viewer" }));

    expect(
      await screen.findByText("Change Priya's role in Acme to viewer?"),
    ).toBeTruthy();
    expect(screen.getByTestId("members-demotion-loss").textContent).toBe(
      "Priya can no longer change Acme's settings. They can still see them.",
    );
    expect(screen.getByTestId("members-demotion-confirm").textContent).toBe(
      "Change to viewer",
    );
    expect(onSetRole).not.toHaveBeenCalled();

    await user.click(screen.getByTestId("members-demotion-confirm"));
    await waitFor(() =>
      expect(onSetRole).toHaveBeenCalledWith({
        userId: "u-editor",
        role: "viewer",
      }),
    );
  });

  it("writes a promotion straight through, with no confirm", async () => {
    const user = userEvent.setup();
    const { onSetRole } = renderView({
      ...BASE,
      viewerRole: "admin",
      members: [ADMIN, SECOND_ADMIN, EDITOR],
    });
    await user.click(screen.getByRole("combobox", { name: "Role for Priya" }));
    await user.click(await screen.findByRole("option", { name: "Admin" }));

    await waitFor(() =>
      expect(onSetRole).toHaveBeenCalledWith({
        userId: "u-editor",
        role: "admin",
      }),
    );
    expect(screen.queryByTestId("members-demotion-preview")).toBeNull();
  });
});

/**
 * What the accessible description says at the one moment it is announced.
 * Radix reads `aria-describedby` when focus enters the dialog and the node is
 * not a live region, so a consequence written into it after that is one a
 * screen reader is never told: the question has to be whole when the dialog
 * arrives, not merely by the time it settles. Hence the observer — a reading
 * taken afterwards passes whatever order the sentences were written in.
 */
function describedAtFirstAppearance(): {
  readonly text: () => string | null;
  readonly stop: () => void;
} {
  let first: string | null = null;
  const read = (): void => {
    if (first !== null) return;
    const dialog = document.querySelector(
      '[data-testid="members-demotion-preview"]',
    );
    if (dialog === null) return;
    const describedBy = dialog.getAttribute("aria-describedby");
    first =
      describedBy === null
        ? ""
        : (document.getElementById(describedBy)?.textContent ?? "");
  };
  const observer = new MutationObserver(read);
  observer.observe(document.body, {
    attributes: true,
    childList: true,
    subtree: true,
  });
  return { text: () => first, stop: () => observer.disconnect() };
}

describe("MembersView demotion announcement", () => {
  it("has the whole consequence in the description the moment the dialog appears", async () => {
    const user = userEvent.setup();
    const appearance = describedAtFirstAppearance();
    renderView({
      ...BASE,
      viewerRole: "admin",
      members: [ADMIN, SECOND_ADMIN, EDITOR],
    });
    await user.click(screen.getByRole("combobox", { name: "Role for Grace" }));
    await user.click(await screen.findByRole("option", { name: "Editor" }));

    let described: string | null = null;
    try {
      await screen.findByTestId("members-demotion-preview");
      described = appearance.text();
    } finally {
      // Bounded whatever happens above: an observer left on `document.body`
      // outlives this case and reads the next one's dialogs.
      appearance.stop();
    }
    expect(described).toBe(
      "Grace can no longer invite people or change roles.",
    );
  });
});

describe("MembersView removal toast", () => {
  it("says the member is no longer in the team, by name", async () => {
    const user = userEvent.setup();
    renderView({ ...BASE, viewerRole: "admin", members: [ADMIN, EDITOR] });
    await user.click(screen.getByRole("button", { name: "Remove" }));
    await user.click(await screen.findByTestId("members-remove-confirm"));

    await waitFor(() =>
      expect(toasts.success).toHaveBeenCalledWith("Member removed", {
        description: "Priya is no longer in Acme.",
      }),
    );
  });

  it("stays silent when the removal is refused", async () => {
    const user = userEvent.setup();
    renderView({
      ...BASE,
      viewerRole: "admin",
      members: [ADMIN, EDITOR],
      removeOutcome: { outcome: "plan_required" },
    });
    await user.click(screen.getByRole("button", { name: "Remove" }));
    await user.click(await screen.findByTestId("members-remove-confirm"));

    await screen.findByTestId("members-banner");
    expect(toasts.success).not.toHaveBeenCalled();
  });

  it("stays silent when an invitation is revoked, which removes no member", async () => {
    const user = userEvent.setup();
    renderView({
      ...BASE,
      viewerRole: "admin",
      members: [ADMIN, EDITOR, PENDING],
    });
    await user.click(screen.getByRole("button", { name: "Revoke" }));
    await user.click(await screen.findByTestId("members-revoke-confirm"));

    await waitFor(() =>
      expect(screen.queryByTestId("members-revoke-dialog")).toBeNull(),
    );
    expect(toasts.success).not.toHaveBeenCalled();
  });
});

describe("MembersView preview completions", () => {
  it("ignores a closed dialog's late preview for another member, and removes the member it names", async () => {
    const user = userEvent.setup();
    const previews = deferredPreviews();
    const { onRemove } = renderView({
      ...BASE,
      viewerRole: "admin",
      members: [ADMIN, SECOND_ADMIN, EDITOR],
      preview: previews.answer,
    });

    await user.click(
      within(rowOf("u-editor")).getByRole("button", { name: "Remove" }),
    );
    await user.click(await screen.findByRole("button", { name: "Cancel" }));
    await user.click(
      within(rowOf("u-admin2")).getByRole("button", { name: "Remove" }),
    );
    previews.resolve("u-editor", {
      ...PREVIEW,
      paidSandboxes: [{ name: "priya-box", startedBy: "Priya" }],
    });

    const dialog = await screen.findByTestId("members-remove-preview");
    expect(dialog.textContent).toContain(
      "Remove Grace (u-admin2@acme.test) from Acme",
    );
    expect(dialog.textContent).not.toContain("priya-box");
    expect(
      within(dialog).getByTestId<HTMLButtonElement>("members-remove-confirm")
        .disabled,
    ).toBe(true);

    await waitFor(() => {
      expect(() => {
        previews.resolve("u-admin2", PREVIEW);
      }).not.toThrow();
    });
    await within(dialog).findByTestId("members-remove-preview-table");
    expect(dialog.textContent).not.toContain("priya-box");
    await user.click(within(dialog).getByTestId("members-remove-confirm"));
    await waitFor(() =>
      expect(onRemove).toHaveBeenCalledWith({ userId: "u-admin2" }),
    );
  });
});

describe("MembersView pending writes", () => {
  /** A host answer the test holds until it settles it. */
  function heldAnswer<Response>(): {
    readonly answer: () => Promise<Response>;
    readonly settle: (response: Response) => Promise<void>;
  } {
    const release: { current: ((response: Response) => void) | null } = {
      current: null,
    };
    return {
      answer: () =>
        new Promise((resolve) => {
          release.current = resolve;
        }),
      settle: async (response) => {
        const settle = release.current;
        if (settle === null) throw new Error("no request held");
        await act(async () => {
          settle(response);
          await Promise.resolve();
        });
      },
    };
  }

  /**
   * The view wired to the real writes, as the page wires it, beside a button
   * that sends a write outside the view: whatever the view shows as pending
   * can only come from the request itself.
   */
  function renderWired(options: {
    readonly members: readonly MembersListMember[];
    readonly handlers: MockHandlerMap<HostRpcRegistry>;
    readonly send: (writes: EnvironmentMembersWrites) => void;
  }): void {
    const harness = mountTeamPage(
      { kind: "host" },
      {
        "environment.members": () => membersRead(options.members, 1),
        "environment.members.removePreview": () => PREVIEW,
        ...options.handlers,
      },
    );
    function Wired(): ReactNode {
      const writes = useEnvironmentMembersWrites("env-1");
      return (
        <>
          <button type="button" onClick={() => options.send(writes)}>
            Send elsewhere
          </button>
          <MembersView
            environmentId="env-1"
            teamName="Acme"
            teamHandle="acme"
            currentUserId="u-admin"
            viewerRole="admin"
            membersRead="ready"
            members={options.members}
            legacyMembers={[]}
            legacyRoleNoticeSeenAt={1}
            rowDetails={() => null}
            onRetryMembers={() => undefined}
            onInvite={writes.invite}
            onSetRole={writes.setRole}
            onRemove={writes.remove}
            invitePending={writes.inviteMutation.isPending}
            setRolePending={writes.setRoleMutation.isPending}
            removePending={writes.removeMutation.isPending}
            hostLabel={() => null}
            onNoticeSeen={() => undefined}
          />
        </>
      );
    }
    render(
      <harness.Wrapper>
        <RunnerHostContext.Provider value={dashboardRunnerHost()}>
          <Wired />
        </RunnerHostContext.Provider>
      </harness.Wrapper>,
    );
  }

  it("holds Send invite while an invite request is pending, and frees it once the host answers", async () => {
    const user = userEvent.setup();
    const host = heldAnswer<EnvironmentMembersInviteResponse>();
    renderWired({
      members: [ADMIN, EDITOR],
      handlers: { "environment.members.invite": host.answer },
      send: (writes) => {
        void writes.invite({ email: "other@acme.test", role: "editor" });
      },
    });
    await user.click(screen.getByRole("button", { name: "Send elsewhere" }));
    await user.click(screen.getByRole("button", { name: "Invite" }));
    await user.type(
      await screen.findByTestId("members-invite-email"),
      "new@acme.test",
    );
    const submit = screen.getByTestId<HTMLButtonElement>(
      "members-invite-submit",
    );
    await waitFor(() => expect(submit.disabled).toBe(true));
    await host.settle({ outcome: "sent", seatDelta: null });
    await waitFor(() => expect(submit.disabled).toBe(false));
  });

  it("does not let a closed invite result replace the next opening's form", async () => {
    const user = userEvent.setup();
    const host = heldAnswer<EnvironmentMembersInviteResponse>();
    renderWired({
      members: [ADMIN, EDITOR],
      handlers: { "environment.members.invite": host.answer },
      send: () => undefined,
    });
    await user.click(screen.getByRole("button", { name: "Invite" }));
    await user.type(
      await screen.findByTestId("members-invite-email"),
      "first@acme.test",
    );
    await user.click(screen.getByTestId("members-invite-submit"));
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Invite" }));
    const nextEmail = await screen.findByTestId("members-invite-email");
    await user.type(nextEmail, "next@acme.test");

    await host.settle({ outcome: "sent", seatDelta: null });

    expect(screen.getByDisplayValue("next@acme.test")).toBe(nextEmail);
    expect(screen.getByTestId("members-invite-submit")).toBeTruthy();
  });

  it("holds Remove while a remove request is pending, and frees it once the host answers", async () => {
    const user = userEvent.setup();
    const host = heldAnswer<EnvironmentMembersRemoveResponse>();
    renderWired({
      members: [ADMIN, SECOND_ADMIN, EDITOR],
      handlers: { "environment.members.remove": host.answer },
      send: (writes) => {
        void writes.remove({ userId: "u-admin2" });
      },
    });
    await user.click(screen.getByRole("button", { name: "Send elsewhere" }));
    const editorRow = screen
      .getAllByTestId("members-row")
      .find((row) => row.getAttribute("data-member-id") === "u-editor");
    if (editorRow === undefined) throw new Error("editor row missing");
    await user.click(within(editorRow).getByRole("button", { name: "Remove" }));
    await screen.findByTestId("members-remove-preview-table");
    const confirm = screen.getByTestId<HTMLButtonElement>(
      "members-remove-confirm",
    );
    await waitFor(() => expect(confirm.disabled).toBe(true));
    await host.settle({ outcome: "revoked" });
    await waitFor(() => expect(confirm.disabled).toBe(false));
  });

  it("holds the demotion while a role change is pending, and frees it once the host answers", async () => {
    const user = userEvent.setup();
    const host = heldAnswer<EnvironmentMembersSetRoleResponse>();
    renderWired({
      members: [ADMIN, SECOND_ADMIN, EDITOR],
      handlers: { "environment.members.setRole": host.answer },
      send: (writes) => {
        void writes.setRole({ userId: "u-editor", role: "admin" });
      },
    });
    await user.click(screen.getByRole("button", { name: "Send elsewhere" }));
    await user.click(screen.getByRole("combobox", { name: "Role for Grace" }));
    await user.click(await screen.findByRole("option", { name: "Editor" }));
    await screen.findByTestId("members-demotion-loss");
    const confirm = screen.getByTestId<HTMLButtonElement>(
      "members-demotion-confirm",
    );
    await waitFor(() => expect(confirm.disabled).toBe(true));
    await host.settle({ outcome: "changed" });
    await waitFor(() => expect(confirm.disabled).toBe(false));
  });
});

describe("MembersView where buying may not be offered", () => {
  it.each(BUYING_CASES)(
    "names the dashboard and leads to it on $name only as that place may",
    async (buyingCase) => {
      appStorefront = enterBuyingCase(buyingCase);
      const user = userEvent.setup();
      renderView({
        ...BASE,
        viewerRole: "admin",
        members: [ADMIN, SECOND_ADMIN],
        removeOutcome: { outcome: "plan_required" },
      });
      const lead = "Who is in Acme and what each person can change.";

      expect(
        screen.getByText(
          buyingCase.offer === "nothing"
            ? lead
            : `${lead} Seats and allowances are on the dashboard.`,
        ),
      ).toBeTruthy();
      if (buyingCase.offer === "link") {
        await user.click(
          screen.getByRole("button", { name: /Manage seats and allowances/ }),
        );
        expect(openLinkMock).toHaveBeenLastCalledWith(
          `${DASHBOARD_ORIGIN}/team/acme/seat-management`,
          "account",
          expect.anything(),
        );
      } else {
        expect(screen.queryByTestId("members-seats-link")).toBeNull();
      }
      if (buyingCase.offer === "nothing") {
        expect(document.body.textContent).not.toMatch(SAYS_OF_BUYING);
      }

      await user.click(
        within(rowOf("u-admin2")).getByRole("button", { name: "Remove" }),
      );
      await user.click(await screen.findByTestId("members-remove-confirm"));
      const banner = await screen.findByTestId("members-banner");

      // The cause itself names the plan the team lacks.
      expect(banner.textContent).toContain("Acme has no plan.");
      expect(banner.textContent.includes("dashboard")).toBe(
        buyingCase.offer !== "nothing",
      );
      expect(screen.queryByTestId("members-plan-required-link") === null).toBe(
        buyingCase.offer !== "link",
      );
    },
  );

  it.each(BUYING_CASES)(
    "refuses a role change for want of a plan on $name in that place's words",
    async (buyingCase) => {
      appStorefront = enterBuyingCase(buyingCase);
      const user = userEvent.setup();
      renderView({
        ...BASE,
        viewerRole: "admin",
        members: [ADMIN, SECOND_ADMIN],
        setRoleOutcome: { outcome: "plan_required" },
      });
      await user.click(
        screen.getByRole("combobox", { name: "Role for Grace" }),
      );
      await user.click(await screen.findByRole("option", { name: "Editor" }));
      await user.click(await screen.findByTestId("members-demotion-confirm"));

      const line = await screen.findByTestId("members-demotion-refusal");
      expect(line.textContent).toBe(
        buyingCase.offer === "nothing"
          ? "Acme has no plan."
          : "Acme has no plan. Add one on the dashboard.",
      );
      expect(screen.queryByTestId("members-plan-required-link") === null).toBe(
        buyingCase.offer !== "link",
      );
    },
  );

  it("rewords a refused Remove on screen when the App Store account moves", async () => {
    setMobileApp(true);
    setMobileAppPlatform("ios");
    const storefront = new FakeAppStorefront("USA");
    appStorefront = storefront;
    const user = userEvent.setup();
    renderView({
      ...BASE,
      viewerRole: "admin",
      members: [ADMIN, SECOND_ADMIN],
      removeOutcome: { outcome: "plan_required" },
    });
    await user.click(
      within(rowOf("u-admin2")).getByRole("button", { name: "Remove" }),
    );
    await user.click(await screen.findByTestId("members-remove-confirm"));
    const line = await screen.findByTestId("members-remove-refusal");
    const banner = screen.getByTestId("members-banner");
    const expectWords = (said: string, leads: boolean): void => {
      expect(line.textContent).toBe(said);
      expect(banner.querySelector("p")?.textContent).toBe(said);
      expect(screen.queryByTestId("members-plan-required-link") !== null).toBe(
        leads,
      );
    };
    const withDashboard = "Acme has no plan. Add one on the dashboard.";
    expectWords(withDashboard, true);

    act(() => storefront.change("DEU"));
    expectWords("Acme has no plan.", false);

    act(() => storefront.change("USA"));
    expectWords(withDashboard, true);
  });

  it("words a refusal on screen with the team's present name", async () => {
    appStorefront = enterBuyingCase({
      name: "iPhone, another store",
      offer: "nothing",
      platform: "ios",
      website: false,
      country: "DEU",
    });
    const user = userEvent.setup();
    const { showTeam } = renderView({
      ...BASE,
      viewerRole: "admin",
      members: [ADMIN, SECOND_ADMIN],
      removeOutcome: { outcome: "plan_required" },
    });
    await user.click(
      within(rowOf("u-admin2")).getByRole("button", { name: "Remove" }),
    );
    await user.click(await screen.findByTestId("members-remove-confirm"));
    const line = await screen.findByTestId("members-remove-refusal");

    showTeam("env-1", "Globex");

    expect(line.textContent).toBe("Globex has no plan.");
    expect(
      screen.getByTestId("members-banner").querySelector("p")?.textContent,
    ).toBe("Globex has no plan.");
  });
});

describe("MembersView refusal banner", () => {
  it("stays with the team the refused write was about", async () => {
    const user = userEvent.setup();
    const { showTeam } = renderView({
      ...BASE,
      viewerRole: "admin",
      members: [ADMIN, SECOND_ADMIN],
      setRoleOutcome: { outcome: "failed" },
    });
    await user.click(screen.getByRole("combobox", { name: "Role for Grace" }));
    await user.click(await screen.findByRole("option", { name: "Editor" }));
    await user.click(await screen.findByTestId("members-demotion-confirm"));
    const said = (await screen.findByTestId("members-banner")).textContent;

    showTeam("env-2", "Globex");
    expect(screen.queryByTestId("members-banner")).toBeNull();

    showTeam("env-1", "Acme");
    expect(screen.getByTestId("members-banner").textContent).toBe(said);
  });
});

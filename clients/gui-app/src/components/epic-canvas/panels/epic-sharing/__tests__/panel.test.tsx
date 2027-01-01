import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";
import type {
  EpicCollaboratorView,
  EpicCollaboratorsView,
  EpicTeamCollaboratorView,
} from "@/hooks/epics/use-epic-collaborators-query";
import type { PermissionRole } from "@/lib/epic-collaborator-roles";
import { stubImmediateImage } from "@/__tests__/immediate-avatar-image";
import { TooltipProvider } from "@/components/ui/tooltip";
import { expectScrollableDialogLayout } from "@/components/ui/__tests__/dialog-scroll-layout-assertions";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useTaskMoveDialogStore } from "@/stores/task-move/task-move-dialog-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";

interface TestState {
  sessionHostId: string;
  role: PermissionRole | null;
  collaborators: EpicCollaboratorsView;
  shareableTeams: ReadonlyArray<{
    readonly teamId: string;
    readonly slug: string;
    readonly avatarUrl: string | null;
  }>;
  grantAccess: {
    readonly mutate: Mock;
    isPending: boolean;
    variables: unknown;
  };
  batchUpdateRoles: {
    readonly mutate: Mock;
    isPending: boolean;
    variables: unknown;
  };
  revokeCollaborator: {
    readonly mutate: Mock;
    isPending: boolean;
    variables: unknown;
  };
  sendInvites: {
    readonly mutateAsync: Mock;
    isPending: boolean;
  };
  collaboratorsQuery: {
    isFetching: boolean;
    isError: boolean;
    dataUpdatedAt: number;
    readonly refetch: Mock;
  };
  sharingDefaultSupported: boolean;
  privacyHierarchyHost: boolean;
  sharingDefault: "private" | "task" | undefined;
  sharingInFlight: boolean;
  setSharingDefault: {
    readonly mutate: Mock;
    isPending: boolean;
  };
  ownCloudChats: ReadonlyArray<{
    readonly visibility: "private" | "task";
    readonly isOwnedByViewer: boolean;
  }>;
  cloudChatListSuccess: boolean;
  moveAvailable: boolean | null;
  moveTeams: {
    readonly targets: ReadonlyArray<{
      readonly teamId: string;
      readonly environmentId: string;
      readonly name: string;
    }>;
    readonly adminOf: ReadonlySet<string>;
  };
  moveAvailabilityAsked: Array<string | null>;
  cloudChatListError: boolean;
  environmentDirectory: {
    readonly environments: ReadonlyArray<{
      readonly environmentId: string;
      readonly label: string;
      readonly ownerId: string;
      readonly ownerKind: "organization" | "user";
    }>;
    readonly isError: boolean;
  };
  environmentDirectoryAsked: Array<boolean>;
  environmentMembers: {
    readonly isError: boolean;
    readonly isPending: boolean;
    readonly members: ReadonlyArray<{
      readonly effectiveRole: "admin" | "editor";
      readonly inviteState: "accepted" | "pending" | null;
    }>;
  };
  environmentMembersAsked: Array<string | null>;
}

const testState = vi.hoisted<TestState>(() => ({
  sessionHostId: "epic-host",
  role: "owner",
  collaborators: { directUsers: [], ownerTeam: null, teams: [], flatRows: [] },
  shareableTeams: [],
  grantAccess: { mutate: vi.fn(), isPending: false, variables: undefined },
  batchUpdateRoles: { mutate: vi.fn(), isPending: false, variables: undefined },
  revokeCollaborator: {
    mutate: vi.fn(),
    isPending: false,
    variables: undefined,
  },
  sendInvites: { mutateAsync: vi.fn(), isPending: false },
  collaboratorsQuery: {
    isFetching: false,
    isError: false,
    dataUpdatedAt: 0,
    refetch: vi.fn(),
  },
  sharingDefaultSupported: false,
  privacyHierarchyHost: false,
  sharingDefault: undefined,
  sharingInFlight: false,
  setSharingDefault: { mutate: vi.fn(), isPending: false },
  ownCloudChats: [],
  cloudChatListSuccess: true,
  moveAvailable: false,
  moveTeams: { targets: [], adminOf: new Set() },
  moveAvailabilityAsked: [],
  cloudChatListError: false,
  environmentDirectory: { environments: [], isError: false },
  environmentDirectoryAsked: [],
  environmentMembers: { isError: false, isPending: false, members: [] },
  environmentMembersAsked: [],
}));

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), dismiss: vi.fn() },
}));

vi.mock("@/lib/epic-selectors", () => ({
  useEpicPermissionRole: () => testState.role,
}));

// Captures the client the controller hands the list query, so the suite can
// say WHICH host the panel reads on - the two client mocks below answer
// different ids for exactly this reason.
const collaboratorsQueryClientIds = vi.hoisted(
  () => [] as Array<string | null>,
);

vi.mock("@/hooks/epics/use-epic-collaborators-query", () => ({
  EPIC_COLLABORATORS_OPEN_REFRESH_MS: 5 * 60_000,
  useEpicCollaboratorsQuery: (
    _epicId: string,
    options: {
      readonly client: { getActiveHostId: () => string | null } | null;
    },
  ) => ({
    ...(
      collaboratorsQueryClientIds.push(
        options.client?.getActiveHostId() ?? null,
      ),
      {}
    ),
    data: testState.collaborators,
    error: null,
    isError: testState.collaboratorsQuery.isError,
    isFetching: testState.collaboratorsQuery.isFetching,
    isLoading: false,
    query: {
      dataUpdatedAt: testState.collaboratorsQuery.dataUpdatedAt,
      refetch: testState.collaboratorsQuery.refetch,
    },
  }),
}));

vi.mock("@/hooks/epic/use-epic-collaborator-mutations", () => ({
  useEpicGrantAccess: () => testState.grantAccess,
  useEpicBatchUpdateRoles: () => testState.batchUpdateRoles,
  useEpicRevokeCollaborator: () => testState.revokeCollaborator,
}));

vi.mock("@/hooks/epic/use-epic-send-queued-invites-mutation", () => ({
  useEpicSendQueuedInvites: () => testState.sendInvites,
}));

vi.mock("@/hooks/epic/use-epic-shareable-teams", () => ({
  useEpicShareableTeams: () => testState.shareableTeams,
}));

vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: (enabled: boolean) => {
    testState.environmentDirectoryAsked.push(enabled);
    return {
      data: { environments: testState.environmentDirectory.environments },
      isError: testState.environmentDirectory.isError,
    };
  },
}));

vi.mock("@/hooks/environment/use-environment-members-list", () => ({
  useEnvironmentMembersList: (environmentId: string | null) => {
    testState.environmentMembersAsked.push(environmentId);
    return testState.environmentMembers;
  },
}));

vi.mock("@/hooks/epic/use-chat-sharing-support", () => ({
  useChatSharingDefaultSupported: () => testState.sharingDefaultSupported,
  useCloudChatVisibilitySupported: () => false,
  useChatPrivacyHierarchyHost: () => testState.privacyHierarchyHost,
}));

vi.mock("@/hooks/epic/use-epic-chat-visibility-mutations", () => ({
  useEpicSetChatSharingDefault: () => testState.setSharingDefault,
  useEpicSetCloudChatVisibility: () => ({
    mutate: vi.fn(),
    isPending: false,
  }),
}));

vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/chats/use-cloud-chat-queries")
    >();
  return {
    ...actual,
    useCloudChatList: () =>
      testState.cloudChatListSuccess || testState.cloudChatListError
        ? {
            data: {
              chats: testState.ownCloudChats,
              ...(testState.sharingDefault === undefined
                ? {}
                : { sharingDefault: testState.sharingDefault }),
            },
            isEnabled: true,
            isSuccess: testState.cloudChatListSuccess,
            isError: testState.cloudChatListError,
          }
        : {
            data: undefined,
            isEnabled: true,
            isSuccess: false,
            isError: false,
          },
    useCloudChatViewerId: () => "user-1",
  };
});

vi.mock("@/lib/host/runtime", () => ({
  useHostClient: () => ({ getActiveHostId: () => "active-host" }),
  // The SPINE, a separate export.
  useHostRuntimeClient: () => ({ getActiveHostId: () => "active-host" }),
}));

vi.mock("@/hooks/task-move/use-task-move-calls", () => ({
  useTaskMoveAvailable: (taskId: string | null) => {
    testState.moveAvailabilityAsked.push(taskId);
    return testState.moveAvailable;
  },
}));
vi.mock("@/hooks/task-move/use-task-move-teams", () => ({
  useTaskMoveTeams: () => ({ ...testState.moveTeams, known: true }),
}));

vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => ({
    getActiveHostId: () => testState.sessionHostId,
  }),
}));

vi.mock("@/lib/chats/chat-sharing-inflight", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/chats/chat-sharing-inflight")>();
  return {
    ...actual,
    useChatSharingInFlight: () => testState.sharingInFlight,
  };
});

import { SharingPanel } from "../panel";
import { parseInviteIdentifier, validateInviteInput } from "@/lib/epic-invites";

const DIRECT_USER: EpicCollaboratorView = {
  accessSource: "direct-user",
  displayName: "Anurag Sharma",
  email: "anurag@example.com",
  handle: "anurag",
  avatarUrl: null,
  key: "user-1",
  teamId: null,
  teamName: null,
  role: "owner",
  userId: "user-1",
};

const DIRECT_EDITOR: EpicCollaboratorView = {
  accessSource: "direct-user",
  displayName: "Editor User",
  email: "editor@example.com",
  handle: "editor",
  avatarUrl: null,
  key: "user-2",
  teamId: null,
  teamName: null,
  role: "editor",
  userId: "user-2",
};

const SHARED_TEAM: EpicTeamCollaboratorView = {
  key: "team-team-1",
  teamId: "team-1",
  teamName: "traycerai",
  role: "editor",
  members: [
    {
      accessSource: "team",
      displayName: "Team Member",
      email: "member@example.com",
      handle: "member",
      avatarUrl: null,
      key: "team-team-1-user-2",
      teamId: "team-1",
      teamName: "traycerai",
      role: "editor",
      userId: "user-2",
    },
  ],
};

// The team whose environment owns the task: its members are owners through it.
const OWNER_TEAM: EpicTeamCollaboratorView = {
  key: "team-team-owner",
  teamId: "team-owner",
  teamName: "Acme Bots",
  role: "owner",
  members: [
    {
      accessSource: "team",
      displayName: "Bot Maker",
      email: "maker@example.com",
      handle: "maker",
      avatarUrl: null,
      key: "team-team-owner-user-3",
      teamId: "team-owner",
      teamName: "Acme Bots",
      role: "owner",
      userId: "user-3",
    },
    {
      accessSource: "team",
      displayName: "Bot Tester",
      email: "tester@example.com",
      handle: "tester",
      avatarUrl: null,
      key: "team-team-owner-user-4",
      teamId: "team-owner",
      teamName: "Acme Bots",
      role: "owner",
      userId: "user-4",
    },
  ],
};

function resetTestState(): void {
  testState.sessionHostId = "epic-host";
  testState.role = "owner";
  testState.collaborators = {
    directUsers: [],
    ownerTeam: null,
    teams: [],
    flatRows: [],
  };
  testState.shareableTeams = [];
  testState.grantAccess = {
    mutate: vi.fn(),
    isPending: false,
    variables: undefined,
  };
  testState.batchUpdateRoles = {
    mutate: vi.fn(),
    isPending: false,
    variables: undefined,
  };
  testState.revokeCollaborator = {
    mutate: vi.fn(),
    isPending: false,
    variables: undefined,
  };
  testState.sendInvites = { mutateAsync: vi.fn(), isPending: false };
  testState.collaboratorsQuery = {
    isFetching: false,
    isError: false,
    dataUpdatedAt: 0,
    refetch: vi.fn(),
  };
  testState.sharingDefaultSupported = false;
  testState.privacyHierarchyHost = false;
  testState.sharingDefault = undefined;
  testState.sharingInFlight = false;
  testState.setSharingDefault = { mutate: vi.fn(), isPending: false };
  testState.ownCloudChats = [];
  testState.cloudChatListSuccess = true;
  testState.moveAvailable = false;
  testState.moveTeams = { targets: [], adminOf: new Set() };
  testState.moveAvailabilityAsked = [];
  useTaskMoveDialogStore.setState(
    useTaskMoveDialogStore.getInitialState(),
    true,
  );
  testState.cloudChatListError = false;
  testState.environmentDirectory = { environments: [], isError: false };
  testState.environmentDirectoryAsked = [];
  testState.environmentMembers = {
    isError: false,
    isPending: false,
    members: [],
  };
  testState.environmentMembersAsked = [];
}

function renderSharingPanel() {
  return render(<SharingPanel epicId="epic-1" sidebarTabId={null} />, {
    wrapper: TooltipProvider,
  });
}

describe("SharingPanel invite parsing", () => {
  it("classifies emails and GitHub handles with extension parity", () => {
    expect(parseInviteIdentifier("sharm@gmail.com")).toEqual({
      identifier: "sharm@gmail.com",
      identifierType: "email",
    });
    expect(parseInviteIdentifier("asjnfakjsnf")).toEqual({
      identifier: "asjnfakjsnf",
      identifierType: "github_handle",
    });
    expect(parseInviteIdentifier("@asjnfakjsnf")).toEqual({
      identifier: "asjnfakjsnf",
      identifierType: "github_handle",
    });
  });

  it("blocks duplicate queued identifiers by normalized type and value", () => {
    const parsedInvite = parseInviteIdentifier("@asjnfakjsnf");
    expect(
      validateInviteInput({
        parsedInvite,
        queuedInvites: [
          {
            identifier: "asjnfakjsnf",
            identifierType: "github_handle",
            role: "editor",
          },
        ],
        isInvitePending: false,
      }),
    ).toEqual({
      inputError: "Already in the invite queue.",
      canAddInvite: false,
    });
  });
});

describe("<SharingPanel />", () => {
  beforeEach(() => {
    resetTestState();
    // `isOwner` / `canInvitePeople` now AND the cloud-capability verdict with
    // the role. `useAuthStore` is module-scope Zustand defaulting to
    // `signed-out`, and a write here does not reliably survive a
    // `HostRuntimeProvider` mount - so this must be staged before render, not
    // between render and assertion.
    useAuthStore.setState({ status: "signed-in" });
  });

  afterEach(() => {
    cleanup();
    useSelectionAuthorityStore.getState().reset();
    vi.unstubAllGlobals();
    // Zustand stores are module scope, so an auth status staged here outlives
    // this file inside the same worker.
    useAuthStore.setState({ status: "signed-out" });
  });

  it("draws each person with the app's one person avatar", async () => {
    stubImmediateImage();
    const pictured = {
      ...DIRECT_EDITOR,
      avatarUrl: "https://example.com/editor.png",
    };
    testState.collaborators = {
      directUsers: [DIRECT_USER, pictured],
      ownerTeam: null,
      teams: [],
      flatRows: [DIRECT_USER, pictured],
    };

    renderSharingPanel();

    const [initialsRow, pictureRow] = screen.getAllByTestId("epic-sharing-row");
    expect(within(initialsRow).getByTestId("person-avatar").textContent).toBe(
      "AS",
    );
    const avatar = within(pictureRow).getByTestId("person-avatar");
    await waitFor(() => {
      expect(avatar.querySelector("img")?.getAttribute("src")).toBe(
        "https://example.com/editor.png",
      );
    });
  });

  it("queues email and GitHub chips with the batch invite label", async () => {
    testState.sendInvites.mutateAsync.mockResolvedValue({
      succeededInviteKeys: new Set<string>(),
      succeededNewInvites: [],
      succeededReInvites: [],
      missedInvites: [],
      unlistedInvites: [],
      failedInvites: [],
    });
    renderSharingPanel();

    const input = screen.getByTestId("invite-identifier-input");
    expect(screen.queryByTestId("invite-identifier-helper-slot")).toBeNull();
    fireEvent.change(input, { target: { value: "sharm@gmail.com" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.queryByTestId("github-handle-invite-info")).toBeNull();
    fireEvent.change(input, { target: { value: "@asjnfakjsnf" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(screen.getAllByTestId("invite-queue-item")).toHaveLength(2);
    expect(screen.getByTestId("github-handle-invite-info")).toBeTruthy();
    expect(screen.getByText("sharm@gmail.com")).toBeTruthy();
    expect(screen.getByText("@asjnfakjsnf")).toBeTruthy();
    expect(screen.getByTestId("invite-send-button").textContent).toContain(
      "Invite 2 people",
    );

    fireEvent.click(screen.getByTestId("invite-send-button"));

    await waitFor(() => {
      expect(testState.sendInvites.mutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          epicId: "epic-1",
          queuedInvites: [
            {
              identifier: "sharm@gmail.com",
              identifierType: "email",
              role: "editor",
            },
            {
              identifier: "asjnfakjsnf",
              identifierType: "github_handle",
              role: "editor",
            },
          ],
        }),
      );
    });
  });

  it("reads the collaborator list on the EPIC SESSION's client, not the app-wide one", () => {
    // The list must use the same host as grant, revoke and role writes.
    // Distinct mock IDs expose an app-wide read.
    collaboratorsQueryClientIds.length = 0;
    renderSharingPanel();
    expect(collaboratorsQueryClientIds.length).toBeGreaterThan(0);
    expect(new Set(collaboratorsQueryClientIds)).toEqual(
      new Set(["epic-host"]),
    );
  });

  it("keeps the task-session Sharing controls working on a cold pool", () => {
    testState.sessionHostId = POOL_HOST_ID;
    mountTestSelectionAuthority({ hosts: [] });
    const secondOwner = {
      ...DIRECT_EDITOR,
      role: "owner",
    } satisfies EpicCollaboratorView;
    testState.collaborators = {
      directUsers: [DIRECT_USER, secondOwner],
      ownerTeam: null,
      teams: [SHARED_TEAM],
      flatRows: [DIRECT_USER, secondOwner, ...SHARED_TEAM.members],
    };
    testState.shareableTeams = [
      { teamId: "team-2", slug: "platform", avatarUrl: null },
    ];
    collaboratorsQueryClientIds.length = 0;
    renderSharingPanel();

    fireEvent.click(screen.getByTestId("epic-sharing-refresh-button"));
    expect(new Set(collaboratorsQueryClientIds)).toEqual(
      new Set([POOL_HOST_ID]),
    );
    expect(testState.collaboratorsQuery.refetch).toHaveBeenCalledOnce();

    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Change role for Editor User" }),
      { button: 0 },
    );
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Editor" }));
    expect(testState.batchUpdateRoles.mutate).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByTestId("team-share-button"));
    expect(testState.grantAccess.mutate).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByTestId("team-revoke-button"));
    fireEvent.click(screen.getByTestId("confirm-action"));
    expect(testState.revokeCollaborator.mutate).toHaveBeenCalledOnce();
  });

  it("renders direct people separately from shared and unshared teams", () => {
    testState.collaborators = {
      directUsers: [DIRECT_USER],
      ownerTeam: null,
      teams: [SHARED_TEAM],
      flatRows: [DIRECT_USER, ...SHARED_TEAM.members],
    };
    testState.shareableTeams = [
      { teamId: "team-1", slug: "traycerai", avatarUrl: null },
      { teamId: "team-2", slug: "platform", avatarUrl: null },
    ];

    renderSharingPanel();

    expect(
      screen.getByTestId("epic-sharing-people-list").textContent,
    ).toContain("Anurag Sharma");
    expect(screen.getByTestId("epic-sharing-teams-list").textContent).toContain(
      "traycerai",
    );
    expect(screen.getByTestId("epic-sharing-teams-list").textContent).toContain(
      "platform",
    );
    expect(screen.getAllByTestId("team-share-button")).toHaveLength(1);
    expect(screen.getAllByTestId("team-revoke-button")).toHaveLength(1);
  });

  it("shows team access read-only when the reader holds no role", () => {
    testState.role = null;
    testState.collaborators = {
      directUsers: [DIRECT_USER],
      ownerTeam: null,
      teams: [SHARED_TEAM],
      flatRows: [DIRECT_USER, ...SHARED_TEAM.members],
    };
    testState.shareableTeams = [
      { teamId: "team-1", slug: "traycerai", avatarUrl: null },
      { teamId: "team-2", slug: "platform", avatarUrl: null },
    ];

    renderSharingPanel();

    expect(screen.queryByTestId("invite-card")).toBeNull();
    expect(screen.queryByTestId("team-share-button")).toBeNull();
    expect(screen.queryByTestId("team-revoke-button")).toBeNull();
    expect(screen.getByTestId("team-role-badge").textContent).toContain(
      "Editor",
    );
    expect(
      screen.getByTestId("epic-sharing-teams-list").textContent,
    ).not.toContain("platform");
  });

  it("hides the teams section when non-owners have no shared teams", () => {
    testState.role = null;
    testState.shareableTeams = [
      { teamId: "team-2", slug: "platform", avatarUrl: null },
    ];

    renderSharingPanel();

    expect(screen.queryByText("Teams")).toBeNull();
    expect(screen.queryByTestId("epic-sharing-teams-list")).toBeNull();
  });

  it("lets editors invite people without team management controls", () => {
    testState.role = "editor";
    testState.shareableTeams = [
      { teamId: "team-2", slug: "platform", avatarUrl: null },
    ];

    renderSharingPanel();

    expect(screen.getByTestId("invite-card")).toBeTruthy();
    expect(screen.queryByText("platform")).toBeNull();
    expect(screen.queryByTestId("team-share-button")).toBeNull();
  });

  it.each(["owner", null] as const)(
    "shows a team-owned task's owning team as a control-free Owner row for the %s role",
    (role) => {
      testState.role = role;
      testState.collaborators = {
        directUsers: [],
        ownerTeam: OWNER_TEAM,
        teams: [],
        flatRows: [...OWNER_TEAM.members],
      };

      renderSharingPanel();

      const row = screen.getByTestId("epic-sharing-owner-team-row");
      expect(row.getAttribute("data-team-id")).toBe("team-owner");
      expect(row.textContent).toContain("Acme Bots");
      expect(row.textContent).toContain("Owner · 2 active members");
      expect(
        screen.getByTestId("epic-sharing-owner-team-role").textContent,
      ).toBe("Team");
      // Nobody is demoted or removed on a task the team owns.
      expect(within(row).queryAllByRole("button")).toEqual([]);
      expect(screen.queryByText("No direct collaborators yet.")).toBeNull();
    },
  );

  it("fills an older owner-team placeholder from the viewer directory and excludes a pending admin invite", () => {
    const teamId = "team-owner-private-id";
    const environmentId = "environment-owner";
    testState.collaborators = {
      directUsers: [],
      ownerTeam: {
        ...OWNER_TEAM,
        teamId,
        teamName: teamId,
        members: [],
      },
      teams: [],
      flatRows: [],
    };
    testState.environmentDirectory = {
      isError: false,
      environments: [
        {
          environmentId,
          label: "Acme Bots",
          ownerId: teamId,
          ownerKind: "organization",
        },
      ],
    };
    testState.environmentMembers = {
      isError: false,
      isPending: false,
      members: [
        { effectiveRole: "admin", inviteState: "accepted" },
        { effectiveRole: "admin", inviteState: "pending" },
      ],
    };

    renderSharingPanel();

    const row = screen.getByTestId("epic-sharing-owner-team-row");
    expect(testState.collaborators.ownerTeam).not.toHaveProperty(
      "teamMembersAvailable",
    );
    expect(testState.environmentDirectoryAsked).toContain(true);
    expect(testState.environmentMembersAsked).toContain(environmentId);
    expect(row.textContent).toContain("Acme Bots");
    expect(row.textContent).toContain("Owner · 1 active member");
    expect(row.textContent).not.toContain(teamId);
  });

  it("uses generic owner copy when the viewer directory cannot identify the owning team", () => {
    const teamId = "team-owner-private-id";
    testState.collaborators = {
      directUsers: [],
      ownerTeam: {
        ...OWNER_TEAM,
        teamId,
        teamName: teamId,
        members: [],
        teamMembersAvailable: false,
      },
      teams: [],
      flatRows: [],
    };

    renderSharingPanel();

    const row = screen.getByTestId("epic-sharing-owner-team-row");
    expect(row.textContent).toContain("Team");
    expect(row.textContent).toContain("Owner");
    expect(row.textContent).not.toContain("active member");
    expect(row.textContent).not.toContain(teamId);
    expect(testState.environmentMembersAsked).toContain(null);
  });

  it("keeps the empty member message when the collaborator response confirms an empty team", () => {
    testState.collaborators = {
      directUsers: [],
      ownerTeam: {
        ...OWNER_TEAM,
        teamMembersAvailable: true,
        members: [],
      },
      teams: [],
      flatRows: [],
    };

    renderSharingPanel();

    const row = screen.getByTestId("epic-sharing-owner-team-row");
    expect(row.textContent).toContain("No active members listed");
    expect(testState.environmentDirectoryAsked).toEqual([]);
  });

  it("hides invites, team sharing and the agent privacy switch on a team environment's task", () => {
    testState.collaborators = {
      directUsers: [],
      ownerTeam: OWNER_TEAM,
      teams: [],
      flatRows: [...OWNER_TEAM.members],
    };
    testState.sharingDefaultSupported = true;
    testState.shareableTeams = [
      { teamId: "team-owner", slug: "acme-bots", avatarUrl: null },
      { teamId: "team-2", slug: "platform", avatarUrl: null },
    ];

    renderSharingPanel();

    expect(screen.queryByTestId("invite-card")).toBeNull();
    expect(screen.queryByTestId("team-share-button")).toBeNull();
    expect(screen.queryByTestId("epic-sharing-my-agents-section")).toBeNull();
    expect(
      screen.getByTestId("epic-sharing-owner-team-row").textContent,
    ).toContain("Acme Bots");
  });

  it("hides the Teams section when the owning team is the only shareable one", () => {
    testState.collaborators = {
      directUsers: [],
      ownerTeam: OWNER_TEAM,
      teams: [],
      flatRows: [...OWNER_TEAM.members],
    };
    testState.shareableTeams = [
      { teamId: "team-owner", slug: "acme-bots", avatarUrl: null },
    ];

    renderSharingPanel();

    expect(screen.queryByTestId("team-share-button")).toBeNull();
    expect(screen.queryByText("Teams")).toBeNull();
  });

  it("renders no owner-team row for a person-owned task", () => {
    testState.collaborators = {
      directUsers: [DIRECT_USER],
      ownerTeam: null,
      teams: [],
      flatRows: [DIRECT_USER],
    };

    renderSharingPanel();

    expect(screen.queryByTestId("epic-sharing-owner-team-row")).toBeNull();
    expect(
      screen.getByTestId("epic-sharing-people-list").textContent,
    ).toContain("Anurag Sharma");
  });

  it("shows an agent spinner while sharing a team", () => {
    testState.shareableTeams = [
      { teamId: "team-2", slug: "platform", avatarUrl: null },
    ];

    renderSharingPanel();
    fireEvent.click(screen.getByTestId("team-share-button"));

    expect(screen.getByTestId("team-share-button").textContent).toContain(
      "Share",
    );
    expect(testState.grantAccess.mutate).toHaveBeenCalledWith(
      {
        epicId: "epic-1",
        input: {
          kind: "team",
          teamId: "team-2",
          role: "editor",
        },
      },
      expect.objectContaining({}),
    );
    expect(screen.getByTestId("team-share-spinner")).toBeTruthy();
  });

  it("shows the last-updated time and refreshes collaborators on demand", () => {
    testState.collaboratorsQuery = {
      isFetching: false,
      isError: false,
      dataUpdatedAt: Date.now(),
      refetch: vi.fn(),
    };

    renderSharingPanel();

    expect(screen.getByText(/^Updated/)).toBeTruthy();

    fireEvent.click(screen.getByTestId("epic-sharing-refresh-button"));

    expect(testState.collaboratorsQuery.refetch).toHaveBeenCalledTimes(1);
  });

  it("keeps a same-key error and refresh action without showing retained rows", () => {
    testState.collaborators = {
      directUsers: [DIRECT_EDITOR],
      ownerTeam: null,
      teams: [],
      flatRows: [DIRECT_EDITOR],
    };
    const panel = <SharingPanel epicId="epic-1" sidebarTabId={null} />;
    const { rerender } = render(panel, { wrapper: TooltipProvider });
    expect(
      within(screen.getByTestId("epic-sharing-people-list")).getByText(
        "Editor User",
      ),
    ).not.toBeNull();

    testState.collaboratorsQuery.isError = true;
    rerender(<SharingPanel epicId="epic-1" sidebarTabId={null} />);

    expect(screen.getAllByTestId("epic-sharing-error")).toContainEqual(
      expect.objectContaining({ textContent: "Couldn't load collaborators." }),
    );
    expect(screen.queryByTestId("epic-sharing-people-list")).toBeNull();
    const refresh = screen.getByRole("button", {
      name: "Refresh collaborators",
    });
    expect(refresh.hasAttribute("disabled")).toBe(false);
    fireEvent.click(refresh);
    expect(testState.collaboratorsQuery.refetch).toHaveBeenCalledTimes(1);
  });

  it("shows the standard agent spinner while collaborators are refreshing", () => {
    testState.collaboratorsQuery = {
      isFetching: true,
      isError: false,
      dataUpdatedAt: Date.now(),
      refetch: vi.fn(),
    };

    renderSharingPanel();

    expect(
      screen
        .getByTestId("epic-sharing-refresh-button")
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(
      screen.getByTestId("epic-sharing-refresh-spinner").className,
    ).toContain("font-mono");
  });

  it("shows a shared team's role as a fixed badge, with no role control", () => {
    testState.collaborators = {
      directUsers: [DIRECT_USER, DIRECT_EDITOR],
      ownerTeam: null,
      teams: [SHARED_TEAM],
      flatRows: [DIRECT_USER, DIRECT_EDITOR, ...SHARED_TEAM.members],
    };
    testState.shareableTeams = [
      { teamId: "team-1", slug: "traycerai", avatarUrl: null },
      { teamId: "team-2", slug: "platform", avatarUrl: null },
    ];

    renderSharingPanel();

    const teams = screen.getByTestId("epic-sharing-teams-list");
    expect(within(teams).getByTestId("team-role-badge").textContent).toBe(
      "Editor",
    );
    expect(screen.queryByTestId("team-role-select")).toBeNull();
    expect(screen.queryByTestId("team-pending-role-select")).toBeNull();
  });

  it("resolves a legacy shared-team placeholder from the viewer directory and counts accepted seats", () => {
    const teamId = "team-shared-private-id";
    const environmentId = "environment-shared";
    const legacySharedTeam: EpicTeamCollaboratorView = {
      ...SHARED_TEAM,
      teamId,
      teamName: teamId,
      members: [],
    };
    testState.collaborators = {
      directUsers: [DIRECT_USER],
      ownerTeam: null,
      teams: [legacySharedTeam],
      flatRows: [DIRECT_USER],
    };
    testState.environmentDirectory = {
      isError: false,
      environments: [
        {
          environmentId,
          label: "Acme Research",
          ownerId: teamId,
          ownerKind: "organization",
        },
      ],
    };
    testState.environmentMembers = {
      isError: false,
      isPending: false,
      members: [
        { effectiveRole: "admin", inviteState: "accepted" },
        { effectiveRole: "admin", inviteState: "pending" },
      ],
    };

    renderSharingPanel();

    const teams = screen.getByTestId("epic-sharing-teams-list");
    const row = within(teams).getByTestId("team-access-row");
    expect(screen.queryByTestId("epic-sharing-owner-team-row")).toBeNull();
    expect(testState.environmentDirectoryAsked).toContain(true);
    expect(testState.environmentMembersAsked).toContain(environmentId);
    expect(row.textContent).toContain("Acme Research");
    expect(row.textContent).toContain("1 active member");
    expect(row.textContent).not.toContain(teamId);
  });

  it("uses Team without a member claim for an unresolved shared-team placeholder and keeps owner removal available", () => {
    const teamId = "team-shared-private-id";
    testState.collaborators = {
      directUsers: [DIRECT_USER],
      ownerTeam: null,
      teams: [
        {
          ...SHARED_TEAM,
          teamId,
          teamName: teamId,
          members: [],
        },
      ],
      flatRows: [DIRECT_USER],
    };

    renderSharingPanel();

    const row = within(
      screen.getByTestId("epic-sharing-teams-list"),
    ).getByTestId("team-access-row");
    expect(row.textContent).toContain("Team");
    expect(row.textContent).not.toContain(teamId);
    expect(row.textContent).not.toContain("active member");
    expect(row.textContent).not.toContain("No active members listed");
    expect(testState.environmentMembersAsked).toContain(null);

    fireEvent.click(screen.getByRole("button", { name: "Remove Team" }));
    expect(screen.getByText("Remove Team?")).toBeTruthy();
    expect(screen.queryByText(teamId)).toBeNull();
    fireEvent.click(screen.getByTestId("confirm-action"));
    expect(testState.revokeCollaborator.mutate).toHaveBeenCalledWith(
      { epicId: "epic-1", input: { kind: "team", teamId } },
      expect.any(Object),
    );
  });

  it.each([{}, { teamMembersAvailable: false }])(
    "keeps a named shared team when its member list is unavailable %o",
    (availability) => {
      testState.collaborators = {
        directUsers: [DIRECT_USER],
        ownerTeam: null,
        teams: [
          {
            ...SHARED_TEAM,
            teamName: "Acme Research",
            members: [],
            ...availability,
          },
        ],
        flatRows: [DIRECT_USER],
      };

      renderSharingPanel();

      const row = within(
        screen.getByTestId("epic-sharing-teams-list"),
      ).getByTestId("team-access-row");
      expect(row.textContent).toContain("Acme Research");
      expect(row.textContent).not.toContain("0 active members");
      expect(row.textContent).not.toContain("No active members listed");
    },
  );

  it("shows an editor row as a badge, since there is no second role to move it to", () => {
    testState.collaborators = {
      directUsers: [DIRECT_USER, DIRECT_EDITOR],
      ownerTeam: null,
      teams: [],
      flatRows: [DIRECT_USER, DIRECT_EDITOR],
    };

    renderSharingPanel();

    expect(screen.getByTestId("collaborator-role-badge").textContent).toBe(
      "Editor",
    );
    expect(screen.queryByTestId("collaborator-role-select")).toBeNull();
  });

  it("offers an owner row only the editor role to move to, and no view-only role", () => {
    const secondOwner: EpicCollaboratorView = {
      ...DIRECT_USER,
      displayName: "Second Owner",
      email: "second@example.com",
      handle: "second",
      key: "user-4",
      userId: "user-4",
    };
    testState.collaborators = {
      directUsers: [DIRECT_USER, secondOwner],
      ownerTeam: null,
      teams: [],
      flatRows: [DIRECT_USER, secondOwner],
    };

    renderSharingPanel();

    fireEvent.pointerDown(
      screen.getAllByTestId("collaborator-role-select")[0],
      {
        button: 0,
      },
    );

    const options = screen.getAllByRole("menuitemradio");
    expect(options.map((option) => option.textContent)).toEqual(["Editor"]);
  });

  // `isOwner` and `canInvitePeople` now AND the role with the cloud
  // capability verdict. An `unverified` session holds an owner ROLE but no
  // verdict, and every owner-only affordance must go inert on that split, not
  // just the invite card.
  it("keeps owner controls inert when the session is unverified", () => {
    useAuthStore.setState({ status: "unverified" });
    testState.collaborators = {
      directUsers: [DIRECT_USER],
      ownerTeam: null,
      teams: [SHARED_TEAM],
      flatRows: [DIRECT_USER, ...SHARED_TEAM.members],
    };
    testState.shareableTeams = [
      { teamId: "team-1", slug: "traycerai", avatarUrl: null },
      { teamId: "team-2", slug: "platform", avatarUrl: null },
    ];

    renderSharingPanel();

    expect(screen.queryByTestId("invite-card")).toBeNull();
    expect(screen.queryByTestId("team-share-button")).toBeNull();
    expect(screen.queryByTestId("team-revoke-button")).toBeNull();
    expect(screen.queryByTestId("collaborator-revoke-button")).toBeNull();
  });

  // This fixture has no cached data. Check both directions because
  // the unknown message could appear alongside a false zero count.
  it("says access can't be checked instead of claiming zero collaborators or no teams, when unverified", () => {
    useAuthStore.setState({ status: "unverified" });
    renderSharingPanel();

    expect(
      screen.getByText(
        "Collaborators can't be checked until your sign-in is confirmed.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Team access can't be checked until your sign-in is confirmed.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/people have direct access/)).toBeNull();
    expect(screen.queryByText("No direct collaborators yet.")).toBeNull();
    expect(screen.queryByText("No teams available.")).toBeNull();
    expect(screen.queryByText(/^0 /)).toBeNull();
  });

  // The revoke dialog and refresh outlive the render that opened them -
  // `readCloudAuthorizedNow()` exists precisely because the verdict can be
  // withdrawn while a confirm dialog sits open with a human in it, and a
  // render-time-only assertion would never reach that re-read.
  it("refuses the revoke confirm and the manual refresh once the session goes unverified after the dialog opened", () => {
    // `DIRECT_USER` alone is the LAST owner, whose own revoke control is
    // disabled - use the editor row instead so the click actually opens the
    // dialog.
    testState.collaborators = {
      directUsers: [DIRECT_USER, DIRECT_EDITOR],
      ownerTeam: null,
      teams: [],
      flatRows: [DIRECT_USER, DIRECT_EDITOR],
    };

    renderSharingPanel();

    const editorRevokeButton = screen.getByRole("button", {
      name: "Remove Editor User",
    });
    fireEvent.click(editorRevokeButton);
    expect(screen.getByTestId("confirm-destructive-dialog")).toBeTruthy();

    useAuthStore.setState({ status: "unverified" });

    fireEvent.click(screen.getByTestId("confirm-action"));
    expect(testState.revokeCollaborator.mutate).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("epic-sharing-refresh-button"));
    expect(testState.collaboratorsQuery.refetch).not.toHaveBeenCalled();
  });
});

describe("<SharingPanel /> My agents", () => {
  beforeEach(() => {
    resetTestState();
    // `isOwner` / `canInvitePeople` now AND the cloud-capability verdict with
    // the role. `useAuthStore` is module-scope Zustand defaulting to
    // `signed-out`, and a write here does not reliably survive a
    // `HostRuntimeProvider` mount - so this must be staged before render, not
    // between render and assertion.
    useAuthStore.setState({ status: "signed-in" });
  });

  afterEach(() => {
    cleanup();
    // Zustand stores are module scope, so an auth status staged here outlives
    // this file inside the same worker.
    useAuthStore.setState({ status: "signed-out" });
  });

  it("hides the section when the host does not advertise the RPC", () => {
    renderSharingPanel();
    expect(screen.queryByTestId("epic-sharing-my-agents-section")).toBeNull();
  });

  it("keeps the switch inert until the cloud chat list has answered", () => {
    // The confirm copy counts the chats about to be exposed and the request
    // always applies to existing rows - so an unanswered list must not be
    // able to arm the toggle with a count of zero.
    testState.sharingDefaultSupported = true;
    testState.cloudChatListSuccess = false;
    testState.ownCloudChats = [
      { visibility: "private", isOwnedByViewer: true },
    ];

    renderSharingPanel();

    const toggle = screen.getByTestId("epic-sharing-my-agents-switch");
    expect(toggle.hasAttribute("disabled")).toBe(true);
    fireEvent.click(toggle);
    expect(screen.queryByTestId("epic-sharing-my-agents-confirm")).toBeNull();
  });

  it("keeps the switch inert once the session is unverified, even with a retained successful list", () => {
    // The list's last success survives a demotion, but the master toggle is a
    // cloud write via the Epic session client and needs live authorization.
    testState.sharingDefaultSupported = true;
    testState.ownCloudChats = [
      { visibility: "private", isOwnedByViewer: true },
    ];
    useAuthStore.setState({ status: "unverified" });

    renderSharingPanel();

    const toggle = screen.getByTestId("epic-sharing-my-agents-switch");
    expect(toggle.hasAttribute("disabled")).toBe(true);
    fireEvent.click(toggle);
    expect(screen.queryByTestId("epic-sharing-my-agents-confirm")).toBeNull();
    expect(testState.setSharingDefault.mutate).not.toHaveBeenCalled();
  });

  it("refuses the confirm once the session goes unverified after the dialog opened", () => {
    testState.sharingDefaultSupported = true;
    testState.ownCloudChats = [
      { visibility: "private", isOwnedByViewer: true },
    ];

    renderSharingPanel();

    fireEvent.click(screen.getByTestId("epic-sharing-my-agents-switch"));
    expect(screen.getByTestId("epic-sharing-my-agents-confirm")).toBeTruthy();
    act(() => {
      useAuthStore.setState({ status: "unverified" });
    });
    fireEvent.click(
      screen.getByTestId("epic-sharing-my-agents-confirm-action"),
    );
    expect(testState.setSharingDefault.mutate).not.toHaveBeenCalled();
  });

  describe("the Share my agents hint", () => {
    async function hintText(): Promise<string> {
      renderSharingPanel();
      act(() => {
        screen.getByTestId("epic-sharing-my-agents-hint").focus();
      });
      const tooltip = await screen.findByRole("tooltip");
      return tooltip.textContent;
    }

    it("describes bots, threads and workers when the host gate holds and the list states a sharing default", async () => {
      testState.sharingDefaultSupported = true;
      testState.privacyHierarchyHost = true;
      testState.sharingDefault = "task";

      expect(await hintText()).toContain("including their threads and workers");
    });

    it.each([
      {
        why: "the host is below the hierarchy versions",
        host: false,
        sharingDefault: "task" as const,
      },
      {
        why: "the list states no sharing default",
        host: true,
        sharingDefault: undefined,
      },
    ])("keeps today's hint when $why", async ({ host, sharingDefault }) => {
      testState.sharingDefaultSupported = true;
      testState.privacyHierarchyHost = host;
      testState.sharingDefault = sharingDefault;

      const text = await hintText();
      expect(text).toContain("makes all of your agents on this task private");
      expect(text).not.toContain("threads and workers");
    });

    it("opens on a finger's tap, and closes on a tap elsewhere", async () => {
      testState.sharingDefaultSupported = true;
      renderSharingPanel();
      const user = userEvent.setup();

      await user.pointer({
        keys: "[TouchA]",
        target: screen.getByTestId("epic-sharing-my-agents-hint"),
      });
      // Read once the whole tap is over: the click it ends in must not close it.
      expect(screen.getByRole("tooltip").textContent).toContain(
        "your agents on this task",
      );

      await user.pointer({
        keys: "[TouchA]",
        target: screen.getByText("Share my agents"),
      });
      await waitFor(() => {
        expect(screen.queryByRole("tooltip")).toBeNull();
      });
    });
  });

  describe("the task's sharing default", () => {
    function switchState(): string | null {
      return screen
        .getByTestId("epic-sharing-my-agents-switch")
        .getAttribute("data-state");
    }

    it("reads the switch from the stated default, not from the rows", () => {
      testState.sharingDefaultSupported = true;
      testState.sharingDefault = "task";
      testState.ownCloudChats = [
        { visibility: "private", isOwnedByViewer: true },
      ];

      renderSharingPanel();

      expect(switchState()).toBe("checked");
    });

    it("reads the switch off when the stated default is private, whatever the rows hold", () => {
      testState.sharingDefaultSupported = true;
      testState.sharingDefault = "private";
      testState.ownCloudChats = [{ visibility: "task", isOwnedByViewer: true }];

      renderSharingPanel();

      expect(switchState()).toBe("unchecked");
    });

    it("derives the switch from the rows when the list states no default", () => {
      testState.sharingDefaultSupported = true;
      testState.ownCloudChats = [{ visibility: "task", isOwnedByViewer: true }];

      renderSharingPanel();

      expect(switchState()).toBe("checked");
    });

    it.each([
      {
        why: "default task with several own private agents",
        sharingDefault: "task" as const,
        rows: ["private", "private", "task"] as const,
        note: "2 of your agents are private.",
        action: "Share all",
        sent: "task",
      },
      {
        why: "default task with one own private agent",
        sharingDefault: "task" as const,
        rows: ["private"] as const,
        note: "1 of your agents is private.",
        action: "Share all",
        sent: "task",
      },
      {
        why: "default private with own shared agents",
        sharingDefault: "private" as const,
        rows: ["task", "task", "private"] as const,
        note: "2 of your agents are shared.",
        action: "Make all private",
        sent: "private",
      },
    ])(
      "offers to bring every agent in line: $why",
      ({ sharingDefault, rows, note, action, sent }) => {
        testState.sharingDefaultSupported = true;
        testState.sharingDefault = sharingDefault;
        testState.ownCloudChats = rows.map((visibility) => ({
          visibility,
          isOwnedByViewer: true,
        }));

        renderSharingPanel();

        const row = screen.getByTestId("epic-sharing-my-agents-apply");
        expect(row.textContent).toBe(action);
        expect(row.parentElement?.textContent).toContain(note);

        fireEvent.click(row);
        fireEvent.click(
          screen.getByTestId("epic-sharing-my-agents-confirm-action"),
        );
        expect(testState.setSharingDefault.mutate.mock.calls[0]?.[0]).toEqual({
          taskId: "epic-1",
          defaultVisibility: sent,
          applyToExisting: true,
        });
      },
    );

    it.each([
      {
        why: "no own agent differs from the default",
        sharingDefault: "task" as const,
        rows: [{ visibility: "task" as const, isOwnedByViewer: true }],
      },
      {
        why: "the list states no default",
        sharingDefault: undefined,
        rows: [
          { visibility: "private" as const, isOwnedByViewer: true },
          { visibility: "task" as const, isOwnedByViewer: true },
        ],
      },
      {
        why: "only a collaborator's agent differs",
        sharingDefault: "task" as const,
        rows: [{ visibility: "private" as const, isOwnedByViewer: false }],
      },
    ])("offers no override when $why", ({ sharingDefault, rows }) => {
      testState.sharingDefaultSupported = true;
      testState.sharingDefault = sharingDefault;
      testState.ownCloudChats = rows;

      renderSharingPanel();

      expect(screen.queryByTestId("epic-sharing-my-agents-apply")).toBeNull();
    });

    it("disables the override while a sharing write is in flight", () => {
      testState.sharingDefaultSupported = true;
      testState.sharingDefault = "task";
      testState.ownCloudChats = [
        { visibility: "private", isOwnedByViewer: true },
      ];
      testState.sharingInFlight = true;

      renderSharingPanel();

      const apply = screen.getByTestId("epic-sharing-my-agents-apply");
      expect(apply.hasAttribute("disabled")).toBe(true);
      fireEvent.click(apply);
      expect(screen.queryByTestId("epic-sharing-my-agents-confirm")).toBeNull();
    });

    it("disables the override if a failed refresh retains the previous list", () => {
      testState.sharingDefaultSupported = true;
      testState.sharingDefault = "task";
      testState.ownCloudChats = [
        { visibility: "private", isOwnedByViewer: true },
      ];
      testState.cloudChatListSuccess = false;
      testState.cloudChatListError = true;

      renderSharingPanel();

      const apply = screen.getByTestId("epic-sharing-my-agents-apply");
      expect(apply.hasAttribute("disabled")).toBe(true);
      fireEvent.click(apply);
      expect(screen.queryByTestId("epic-sharing-my-agents-confirm")).toBeNull();
    });
  });

  it("shows the section to a reader holding no role and derives on from any task-visible own row", () => {
    testState.role = null;
    testState.sharingDefaultSupported = true;
    testState.ownCloudChats = [
      { visibility: "private", isOwnedByViewer: true },
      { visibility: "task", isOwnedByViewer: true },
    ];

    renderSharingPanel();

    expect(screen.queryByTestId("invite-card")).toBeNull();
    expect(screen.getByTestId("epic-sharing-my-agents-section")).toBeTruthy();
    expect(
      screen
        .getByTestId("epic-sharing-my-agents-switch")
        .getAttribute("data-state"),
    ).toBe("checked");
  });

  it("confirms the share direction with the count of chats about to become visible", () => {
    testState.sharingDefaultSupported = true;
    testState.ownCloudChats = [
      { visibility: "private", isOwnedByViewer: true },
      { visibility: "private", isOwnedByViewer: true },
      { visibility: "task", isOwnedByViewer: false },
    ];

    renderSharingPanel();

    fireEvent.click(screen.getByTestId("epic-sharing-my-agents-switch"));
    const confirm = screen.getByTestId("epic-sharing-my-agents-confirm");
    expectScrollableDialogLayout(confirm);
    expect(confirm.textContent).toContain("2 of your agents");

    fireEvent.click(
      screen.getByTestId("epic-sharing-my-agents-confirm-action"),
    );
    expect(testState.setSharingDefault.mutate).toHaveBeenCalledTimes(1);
    expect(testState.setSharingDefault.mutate.mock.calls[0]?.[0]).toEqual({
      taskId: "epic-1",
      defaultVisibility: "task",
      applyToExisting: true,
    });
  });

  it("blocks an open Share confirmation on a failed refresh and updates the count on recovery", () => {
    testState.sharingDefaultSupported = true;
    const own = { visibility: "private", isOwnedByViewer: true } as const;
    testState.ownCloudChats = [own];
    const view = renderSharingPanel();
    const share = () =>
      screen.getByTestId("epic-sharing-my-agents-confirm-action");
    const refresh = (success: boolean) => {
      testState.cloudChatListSuccess = success;
      testState.cloudChatListError = !success;
      view.rerender(<SharingPanel epicId="epic-1" sidebarTabId={null} />);
    };

    fireEvent.click(screen.getByTestId("epic-sharing-my-agents-switch"));
    expect(
      screen.getByTestId("epic-sharing-my-agents-confirm").textContent,
    ).toContain("1 of your agents");
    refresh(false);
    expect(share().hasAttribute("disabled")).toBe(true);
    fireEvent.click(share());
    expect(testState.setSharingDefault.mutate).not.toHaveBeenCalled();

    testState.ownCloudChats = [own, own];
    refresh(true);
    expect(
      screen.getByTestId("epic-sharing-my-agents-confirm").textContent,
    ).toContain("2 of your agents");
    expect(share().hasAttribute("disabled")).toBe(false);

    refresh(false);
    fireEvent.click(
      screen.getByTestId("epic-sharing-my-agents-confirm-cancel"),
    );
    expect(screen.queryByTestId("epic-sharing-my-agents-confirm")).toBeNull();
  });

  it("confirms the private direction without a count", () => {
    testState.sharingDefaultSupported = true;
    testState.ownCloudChats = [{ visibility: "task", isOwnedByViewer: true }];

    renderSharingPanel();

    fireEvent.click(screen.getByTestId("epic-sharing-my-agents-switch"));
    expect(
      screen.getByTestId("epic-sharing-my-agents-confirm").textContent,
    ).toContain("Make your agents private?");
    expect(
      screen.getByTestId("epic-sharing-my-agents-confirm").textContent,
    ).toContain("all of your agents on this task private");
    expect(
      screen.getByTestId("epic-sharing-my-agents-confirm").textContent,
    ).not.toContain("will be able to view and clone");
  });

  it("disables the master toggle while any sharing write is in flight", () => {
    testState.sharingDefaultSupported = true;
    testState.sharingInFlight = true;
    testState.ownCloudChats = [
      { visibility: "private", isOwnedByViewer: true },
    ];

    renderSharingPanel();

    expect(
      screen
        .getByTestId("epic-sharing-my-agents-switch")
        .hasAttribute("disabled"),
    ).toBe(true);
    fireEvent.click(screen.getByTestId("epic-sharing-my-agents-switch"));
    expect(screen.queryByTestId("epic-sharing-my-agents-confirm")).toBeNull();
  });
});

describe("<SharingPanel /> task move entry points", () => {
  const PLATFORM = {
    teamId: "team-2",
    environmentId: "env-platform",
    name: "platform",
  };
  const MOVABLE_SHARED_TEAM: EpicTeamCollaboratorView = {
    ...SHARED_TEAM,
    key: "team-team-2",
    teamId: "team-2",
    teamName: "platform",
    members: [],
  };

  function offerMoveToPlatform(): void {
    testState.collaborators = {
      directUsers: [DIRECT_USER],
      ownerTeam: null,
      teams: [],
      flatRows: [DIRECT_USER],
    };
    testState.shareableTeams = [
      { teamId: "team-2", slug: "platform", avatarUrl: null },
    ];
    testState.moveTeams = { targets: [PLATFORM], adminOf: new Set() };
    testState.moveAvailable = true;
  }

  beforeEach(() => {
    resetTestState();
    useAuthStore.setState({ status: "signed-in" });
  });

  afterEach(() => {
    cleanup();
    useAuthStore.setState({ status: "signed-out" });
  });

  it("offers Move here on an unshared team row to the owner when the server offers moves, and opens the overview for that team", () => {
    offerMoveToPlatform();
    renderSharingPanel();
    const row = screen.getByTestId("team-access-row");
    const moveButton = within(row).getByRole("button", {
      name: "Move here: platform",
    });
    expect(within(row).getByRole("button", { name: "Share" })).toBeTruthy();
    fireEvent.click(moveButton);
    expect(useTaskMoveDialogStore.getState().target).toEqual({
      taskId: "epic-1",
      taskTitle: null,
      environmentId: "env-platform",
      teamName: "platform",
    });
  });

  it("offers Move here only on an eligible shared team row and opens that team's overview", () => {
    offerMoveToPlatform();
    testState.collaborators = {
      directUsers: [],
      ownerTeam: null,
      teams: [MOVABLE_SHARED_TEAM, SHARED_TEAM],
      flatRows: SHARED_TEAM.members,
    };
    using openOverview = vi.spyOn(
      useTaskMoveDialogStore.getState(),
      "openOverview",
    );

    renderSharingPanel();

    const [eligibleRow, ineligibleRow] =
      screen.getAllByTestId("team-access-row");
    const moveButton = within(eligibleRow).getByRole("button", {
      name: "Move here: platform",
    });
    expect(
      within(ineligibleRow).queryByRole("button", { name: /^Move here/ }),
    ).toBeNull();
    fireEvent.click(moveButton);
    expect(openOverview).toHaveBeenCalledExactlyOnceWith({
      taskId: "epic-1",
      taskTitle: null,
      environmentId: "env-platform",
      teamName: "platform",
    });
  });

  it("disables Move here on an eligible shared team row while a sharing change is pending", () => {
    offerMoveToPlatform();
    testState.collaborators = {
      directUsers: [],
      ownerTeam: null,
      teams: [MOVABLE_SHARED_TEAM],
      flatRows: [],
    };
    testState.grantAccess.isPending = true;

    renderSharingPanel();

    const moveButton = within(screen.getByTestId("team-access-row")).getByRole(
      "button",
      { name: "Move here: platform" },
    );
    expect(moveButton.hasAttribute("disabled")).toBe(true);
    fireEvent.click(moveButton);
    expect(useTaskMoveDialogStore.getState().target).toBeNull();
  });

  it("offers Move here, and no Share, on another team's row for a task a team owns", () => {
    offerMoveToPlatform();
    testState.collaborators = {
      directUsers: [],
      ownerTeam: OWNER_TEAM,
      teams: [],
      flatRows: [...OWNER_TEAM.members],
    };
    testState.shareableTeams = [
      { teamId: "team-owner", slug: "acme-bots", avatarUrl: null },
      { teamId: "team-2", slug: "platform", avatarUrl: null },
    ];
    testState.moveTeams = {
      targets: [PLATFORM],
      adminOf: new Set(["team-owner"]),
    };
    renderSharingPanel();
    expect(screen.queryByTestId("team-share-button")).toBeNull();
    fireEvent.click(screen.getByTestId("team-move-button"));
    expect(useTaskMoveDialogStore.getState().target?.environmentId).toBe(
      "env-platform",
    );
  });

  function offerTeamsWithoutEnvironment(adminOf: ReadonlySet<string>): void {
    testState.moveAvailable = true;
    testState.collaborators = {
      directUsers: [],
      ownerTeam: null,
      teams: [OWNER_TEAM, MOVABLE_SHARED_TEAM],
      flatRows: OWNER_TEAM.members,
    };
    testState.moveTeams = {
      targets: [
        {
          teamId: OWNER_TEAM.teamId,
          environmentId: "env-owner",
          name: "Acme Bots",
        },
        PLATFORM,
      ],
      adminOf,
    };
  }

  it("excludes the owning team when its grant has no environment row", () => {
    offerTeamsWithoutEnvironment(new Set([OWNER_TEAM.teamId]));
    renderSharingPanel();

    const [owningRow, otherRow] = screen.getAllByTestId("team-access-row");
    expect(
      within(owningRow).queryByRole("button", { name: /^Move here/ }),
    ).toBeNull();
    expect(
      within(otherRow).getByRole("button", { name: "Move here: platform" }),
    ).toBeTruthy();
  });

  it("offers no move to a non-admin of the owning team without an environment row", () => {
    offerTeamsWithoutEnvironment(new Set([PLATFORM.teamId]));
    renderSharingPanel();

    expect(screen.queryByTestId("team-move-button")).toBeNull();
  });

  it("offers nothing to someone who does not own the task", () => {
    offerMoveToPlatform();
    testState.role = "editor";
    renderSharingPanel();
    expect(screen.queryByTestId("team-move-button")).toBeNull();
  });

  it("offers nothing while the server's answer is no or not known yet", () => {
    offerMoveToPlatform();
    testState.moveAvailable = false;
    renderSharingPanel();
    expect(screen.queryByTestId("team-move-button")).toBeNull();
    cleanup();

    testState.moveAvailable = null;
    renderSharingPanel();
    expect(screen.queryByTestId("team-move-button")).toBeNull();
  });

  it("asks the server about no task when the person has no team to move to", () => {
    offerMoveToPlatform();
    testState.moveTeams = { targets: [], adminOf: new Set() };
    renderSharingPanel();
    expect(testState.moveAvailabilityAsked).not.toContain("epic-1");
    expect(testState.moveAvailabilityAsked).toContain(null);
  });

  it("says a lent task is still the person's and opens the move to the team that holds it", () => {
    testState.collaborators = {
      directUsers: [DIRECT_USER],
      ownerTeam: { ...OWNER_TEAM, role: "editor" },
      teams: [],
      flatRows: [DIRECT_USER, ...OWNER_TEAM.members],
    };
    testState.moveTeams = {
      targets: [
        {
          teamId: "team-owner",
          environmentId: "env-acme-bots",
          name: "Acme Bots",
        },
      ],
      adminOf: new Set(),
    };
    testState.moveAvailable = true;
    renderSharingPanel();
    const team = screen.getByTestId("epic-sharing-owner-team-row");
    expect(within(team).getByText("2 active members")).toBeTruthy();
    expect(team.textContent).not.toContain("Owner");
    expect(screen.getByTestId("epic-sharing-lent-line").textContent).toContain(
      "You still own this task.",
    );
    const moveButton = screen.getByRole("button", {
      name: "Make it Acme Bots’s task",
    });
    fireEvent.click(moveButton);
    expect(useTaskMoveDialogStore.getState().target?.environmentId).toBe(
      "env-acme-bots",
    );
  });

  it("lets a long unbroken team name wrap in the task-move action", () => {
    const name = "AcmeResearchTeamWithAnUnbrokenNameForSmallScreens";
    testState.collaborators = {
      directUsers: [DIRECT_USER],
      ownerTeam: { ...OWNER_TEAM, role: "editor", teamName: name },
      teams: [],
      flatRows: [DIRECT_USER, ...OWNER_TEAM.members],
    };
    testState.moveTeams = {
      targets: [
        {
          teamId: "team-owner",
          environmentId: "env-acme-bots",
          name,
        },
      ],
      adminOf: new Set(),
    };
    testState.moveAvailable = true;

    renderSharingPanel();

    const moveButton = screen.getByRole("button", {
      name: `Make it ${name}’s task`,
    });
    expect(moveButton.className).toContain("wrap-anywhere");
    expect(moveButton.className).toContain("whitespace-normal");
    expect(moveButton.className).toContain("max-w-full");
    fireEvent.click(moveButton);
    expect(useTaskMoveDialogStore.getState().target?.environmentId).toBe(
      "env-acme-bots",
    );
  });
});

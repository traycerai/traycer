import { QueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { vi } from "vitest";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import type {
  RemoteHostDirectoryEntry,
  RemoteHostFetchOutcome,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { EnvironmentListResponseV11 } from "@traycer/protocol/host/environment/contracts";
import type { EnvironmentMembersResponseV12 } from "@traycer/protocol/host/environment/contracts";
import { hostRpcRegistry } from "@/lib/host";
import { HostRuntimeProvider } from "@/lib/host/runtime";
import { HostTeamPeopleProvider } from "@/hooks/identity/use-host-team-people";
import { PersonMembersContext } from "@/hooks/identity/use-person-identity";
import type { BotMemberResolver } from "@/lib/bots/bot-member-names";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import {
  createPersonAvatarHarness,
  type PersonAvatarHarness,
} from "@/components/comments/__tests__/person-avatar-test-support";

export const TEAM_HOST_ID = "identity-team-host";
export const TEAM_ID = "team-1";
export const TEAM_ENVIRONMENT_ID = "env-9";
export const VIEWER_USER_ID = "user-1";
export const MEMBER_USER_ID = "member-a";
export const FORMER_USER_ID = "former-a";
export const TEAM_ONLY_USER_ID = "team-only-a";

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

export const TEAM_MEMBER = {
  userId: MEMBER_USER_ID,
  displayName: "Team Member",
  avatarUrl: "https://images.example.test/team-member.png",
  effectiveRole: "editor" as const,
  linkedPlan: false,
  inviteState: null,
  invitedAddress: null,
  email: null,
};

export interface TeamPeopleHarnessOptions {
  readonly owner?: RemoteHostDirectoryEntry["owner"];
  readonly cloudSession?: "verified" | "unverified";
  readonly environmentList?: () =>
    | EnvironmentListResponseV11
    | Promise<EnvironmentListResponseV11>;
  readonly members?: (
    environmentId: string,
  ) => EnvironmentMembersResponseV12 | Promise<EnvironmentMembersResponseV12>;
  readonly methods?: ReadonlyArray<string>;
}

export interface TeamPeopleHarness {
  readonly memberRequests: Array<{ environmentId: string }>;
  readonly environmentListRequests: number;
  readonly personReads: string[];
  readonly personReadBearers: string[];
  readonly people: PersonAvatarHarness;
  readonly queryClient: QueryClient;
  readonly setPersonAnswer: (answer: unknown, status: number) => void;
  readonly setPersonAnswersByBearer: (
    answers: Readonly<
      Record<
        string,
        {
          readonly answer: unknown;
          readonly status: number;
          readonly beforeResponse?: Promise<void>;
        }
      >
    >,
  ) => void;
  readonly rotateBearer: (token: string) => Promise<void>;
  readonly wrap: (children: ReactNode, outer: BotMemberResolver) => ReactNode;
  readonly wrapKeyed: (
    children: ReactNode,
    outer: BotMemberResolver,
    providerKey: string,
  ) => ReactNode;
  readonly dispose: () => void;
}

export async function createTeamPeopleHarness(
  options: TeamPeopleHarnessOptions,
): Promise<TeamPeopleHarness> {
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "https://authn.example.test",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  let personAnswer: unknown = {
    userId: FORMER_USER_ID,
    name: "Former Member",
    handle: "former-handle",
    avatarUrl: "https://images.example.test/former.png",
  };
  let personStatus = 200;
  let personAnswersByBearer: Readonly<
    Partial<
      Record<
        string,
        {
          readonly answer: unknown;
          readonly status: number;
          readonly beforeResponse?: Promise<void>;
        }
      >
    >
  > = {};
  const personReads: string[] = [];
  const personReadBearers: string[] = [];
  const memberRequests: Array<{ environmentId: string }> = [];
  let environmentListRequests = 0;
  let listedEnvironments: EnvironmentListResponseV11["environments"] = [];
  const defaultMembersPage: EnvironmentMembersResponseV12 = {
    members: [TEAM_MEMBER],
    nextCursor: null,
    legacyRoleNoticeSeenAt: null,
    legacyMembers: [],
  };
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const url = requestUrl(input);
    if (url.includes("/api/v3/user/negotiated")) {
      return Promise.resolve(
        new Response(JSON.stringify(authenticatedUser()), {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "x-traycer-user-record-version": "2.0",
          },
        }),
      );
    }
    const pathname = new URL(url).pathname;
    if (pathname === "/api/environments") {
      environmentListRequests += 1;
      return Promise.resolve(
        options.environmentList?.() ?? environmentListWithTeam(),
      ).then((list) => {
        listedEnvironments = list.environments;
        return jsonResponse(list);
      });
    }
    const environmentRead =
      /^\/api\/v3\/environments\/([^/]+)\/(hosts|members)$/u.exec(pathname);
    if (environmentRead !== null) {
      const environmentId = decodeURIComponent(environmentRead[1]);
      if (environmentRead[2] === "hosts") {
        const hostCount =
          listedEnvironments.find(
            (environment) => environment.environmentId === environmentId,
          )?.hostCount ?? 0;
        return Promise.resolve(
          jsonResponse({
            hosts: Array.from({ length: hostCount }, () => ({
              purgePending: false,
            })),
          }),
        );
      }
      // The account lists no team, so the role join sends nothing and every members read is the team's people.
      memberRequests.push({ environmentId });
      return Promise.resolve(
        options.members?.(environmentId) ?? defaultMembersPage,
      ).then((page) => jsonResponse(authnMembersAnswer(page)));
    }
    if (url.includes("/api/v3/environments/") && url.includes("/people/")) {
      personReads.push(url);
      const bearer = new Headers(init?.headers).get("Authorization") ?? "";
      personReadBearers.push(bearer);
      const selected = personAnswersByBearer[bearer];
      return Promise.resolve(selected?.beforeResponse).then(
        () =>
          new Response(
            JSON.stringify(
              selected === undefined ? personAnswer : selected.answer,
            ),
            {
              status: selected?.status ?? personStatus,
              headers: { "Content-Type": "application/json" },
            },
          ),
      );
    }
    return Promise.resolve(new Response(null, { status: 404 }));
  });
  if (options.cloudSession !== "unverified") {
    await runnerHost.tokenStore.signIn(
      { token: "token-a", refreshToken: "test-refresh-token" },
      { id: VIEWER_USER_ID, email: "viewer@example.test", name: "Viewer" },
    );
  }

  const people = createPersonAvatarHarness();
  const queryClient = people.queryClient;
  const owner = options.owner ?? { kind: "team", id: TEAM_ID, name: "Team" };
  const remoteHost: RemoteHostDirectoryEntry = {
    ...remoteEntry(TEAM_HOST_ID, null),
    owner,
  };
  let requestSeq = 0;
  runnerHost.selectionPreferredStore.save(VIEWER_USER_ID, TEAM_HOST_ID);
  runnerHost.selectionIdentity.set(VIEWER_USER_ID);
  runnerHost.setHosts([remoteHost]);
  recordNegotiatedHostMethods(
    TEAM_HOST_ID,
    options.methods ?? ["environment.list", "environment.members"],
  );
  if (options.cloudSession === "unverified") {
    useAuthStore.getState().setUnverifiedSession(
      {
        userId: VIEWER_USER_ID,
        userName: "Viewer",
        email: "viewer@example.test",
      },
      { userId: VIEWER_USER_ID, username: "Viewer" },
    );
  } else {
    useAuthStore.getState().setSignedIn(
      {
        userId: VIEWER_USER_ID,
        userName: "Viewer",
        email: "viewer@example.test",
      },
      { userId: VIEWER_USER_ID, username: "Viewer" },
      [],
    );
  }
  const messengerFactory = ({ registry }: { registry: HostRpcRegistry }) =>
    new MockHostMessenger<HostRpcRegistry>({
      registry,
      requestId: () => `identity-test-${++requestSeq}`,
      handlers: {},
    });
  const remoteFetcher = (): Promise<RemoteHostFetchOutcome> =>
    Promise.resolve({ kind: "hosts", entries: [remoteHost] });
  const wrapKeyed = (
    children: ReactNode,
    outer: BotMemberResolver,
    providerKey: string,
  ): ReactNode => (
    <RunnerHostProvider runnerHost={runnerHost}>
      {people.wrap(
        <HostRuntimeProvider
          registry={hostRpcRegistry}
          messengerFactory={messengerFactory}
          invalidator={null}
          requestId={null}
          remoteFetcher={remoteFetcher}
          fallback={<div data-testid="team-runtime-fallback" />}
        >
          <PersonMembersContext.Provider value={outer}>
            <HostTeamPeopleProvider key={providerKey} hostId={TEAM_HOST_ID}>
              {children}
            </HostTeamPeopleProvider>
          </PersonMembersContext.Provider>
        </HostRuntimeProvider>,
      )}
    </RunnerHostProvider>
  );
  return {
    memberRequests,
    get environmentListRequests() {
      return environmentListRequests;
    },
    personReads,
    personReadBearers,
    people,
    queryClient,
    setPersonAnswer: (answer, status) => {
      personAnswer = answer;
      personStatus = status;
    },
    setPersonAnswersByBearer: (answers) => {
      personAnswersByBearer = answers;
    },
    rotateBearer: async (token) => {
      await runnerHost.tokenStore.signIn(
        { token, refreshToken: "test-refresh-token" },
        { id: VIEWER_USER_ID, email: "viewer@example.test", name: "Viewer" },
      );
    },
    wrap: (children, outer) => wrapKeyed(children, outer, "team-people"),
    wrapKeyed,
    dispose: () => {
      people.dispose();
      resetNegotiatedManifests();
      useSelectionAuthorityStore.getState().reset();
    },
  };
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function authnMembersAnswer(page: EnvironmentMembersResponseV12) {
  return {
    members: page.members.map((member) => ({
      id: member.userId,
      email: member.email ?? "",
      user: {
        id: member.userId,
        name: member.displayName,
        avatarUrl: member.avatarUrl,
      },
      effectiveRole: member.effectiveRole,
      linkedPlan: member.linkedPlan,
      inviteState: member.inviteState ?? "accepted",
      invitedAddress: member.invitedAddress,
    })),
    viewer: {
      effectiveRole: "admin",
      legacyRoleNoticeSeenAt: null,
      legacyMembers: [],
    },
  };
}

export function environmentListWithTeam(): EnvironmentListResponseV11 {
  return {
    environments: [
      {
        environmentId: TEAM_ENVIRONMENT_ID,
        ownerKind: "organization",
        ownerId: TEAM_ID,
        roomId: "room-team-1",
        label: "Team",
        effectiveRole: "admin",
        kind: "team",
        hostCount: 1,
        providerHandle: "team",
      },
    ],
  };
}

function authenticatedUser() {
  return {
    user: {
      id: VIEWER_USER_ID,
      name: "Viewer",
      providerId: "provider-1",
      providerHandle: "viewer",
      providerType: "GITHUB",
      email: "viewer@example.test",
      avatarUrl: null,
      activatedAt: null,
      createdAt: "2024-01-01T00:00:00.000Z",
      updatedAt: "2024-01-01T00:00:00.000Z",
      lastSeenAt: null,
      privacyMode: false,
      isLearningEnabled: true,
    },
    userSubscription: {
      id: "subscription-1",
      userID: VIEWER_USER_ID,
      orgID: null,
      teamID: null,
      customerId: "customer-1",
      createdAt: "2024-01-01T00:00:00.000Z",
      updatedAt: "2024-01-01T00:00:00.000Z",
      subscriptionExpiry: null,
      trialEndsAt: null,
      subscriptionStatus: "FREE",
      hasPaymentMethod: false,
      isInTrial: false,
      rechargeRateSeconds: 0,
    },
    teamSubscriptions: [],
    payAsYouGoUsage: { allowPayAsYouGo: false },
  };
}

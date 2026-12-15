import "../../../../../__tests__/test-browser-apis";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EnvironmentInvitation } from "@traycer/protocol/host/environment/contracts";
import type {
  AuthService,
  LiveRevalidationOutcome,
} from "@/lib/auth/auth-service";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import {
  fetchEnvironmentInvitations,
  acceptEnvironmentInvitation,
} from "@traycer-clients/shared/auth/environment-invitations";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { DefaultRequestContextProvider } from "@traycer-clients/shared/auth/request-context-provider";
import { InviteAcceptDialog } from "@/components/settings/members/invite-accept-dialog";
import { TeamRows } from "@/components/settings/environment/team-rows";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { negotiateMethods } from "./mcp-skills-test-support";
import {
  mountTeamPage,
  mountVerifiedTeamProvidersPage,
  poolSource,
  requireTeamHostClient,
  resetTeamPageHarness,
  teamHostBoundary,
  type TeamPageHarness,
} from "./team-configuration-test-support";
import { subscribeSignInReadsReask } from "@/lib/auth/sign-in-moves";

const viewerUserId = vi.hoisted(() => ({ current: "user-me" }));
const signInReadSubscriptions: Array<() => void> = [];

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => requireTeamHostClient(),
}));
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostClient: () => requireTeamHostClient(),
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => viewerUserId.current,
}));

afterEach(() => {
  cleanup();
  for (const unsubscribe of signInReadSubscriptions.splice(0)) unsubscribe();
  resetTeamPageHarness();
  useSelectionAuthorityStore.getState().reset();
  useSettingsEnvironmentPickStore.setState({ pick: null, acts: 0 });
  resetNegotiatedManifests();
  vi.restoreAllMocks();
  viewerUserId.current = "user-me";
});

const V10 = { major: 1, minor: 0 } as const;
const V11 = { major: 1, minor: 1 } as const;

/** The pick Accept makes once the person has joined Beta. */
const BETA_PICK = { kind: "team", environmentId: "env-beta" } as const;

const INVITATION: EnvironmentInvitation = {
  environmentId: "env-beta",
  teamName: "Beta",
  role: "editor",
  paidPlan: true,
};

const NO_ENVIRONMENTS = { environments: [] };
const AUTHN_BASE_URL = "https://authn.example.test";
const TEST_BEARER = "invitation-test-bearer";

type InvitationAuth = Pick<
  AuthService,
  | "listEnvironmentInvitations"
  | "acceptEnvironmentInvitation"
  | "getRequestContextProvider"
>;

interface InvitationHttpCall {
  readonly url: string;
  readonly method: string;
  readonly headers: Headers;
  readonly body: string | null;
}

function invitationAuth(): InvitationAuth {
  const requestContextProvider = new DefaultRequestContextProvider({
    origin: "renderer",
  });
  return {
    listEnvironmentInvitations: (signal) =>
      fetchEnvironmentInvitations(AUTHN_BASE_URL, TEST_BEARER, signal),
    acceptEnvironmentInvitation: (environmentId) =>
      acceptEnvironmentInvitation(AUTHN_BASE_URL, TEST_BEARER, environmentId),
    getRequestContextProvider: () => requestContextProvider,
  };
}

function wrapperWithInvitationAuth(
  harness: TeamPageHarness,
  auth: InvitationAuth,
): TeamPageHarness["Wrapper"] {
  vi.spyOn(harness.auth, "listEnvironmentInvitations").mockImplementation(
    auth.listEnvironmentInvitations,
  );
  vi.spyOn(harness.auth, "acceptEnvironmentInvitation").mockImplementation(
    auth.acceptEnvironmentInvitation,
  );
  vi.spyOn(harness.auth, "getRequestContextProvider").mockImplementation(
    auth.getRequestContextProvider,
  );
  return wrapperWithRunnerHost(harness.Wrapper);
}

function wrapperWithRunnerHost(
  wrapper: TeamPageHarness["Wrapper"],
): TeamPageHarness["Wrapper"] {
  const PageWrapper = wrapper;
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "https://authn.traycer.invalid",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  return ({ children }) => (
    <PageWrapper>
      <RunnerHostProvider runnerHost={runnerHost}>
        {children}
      </RunnerHostProvider>
    </PageWrapper>
  );
}

function stubInvitationHttp(
  invitationsForViewer: (() => readonly EnvironmentInvitation[]) | undefined,
): InvitationHttpCall[] {
  const calls: InvitationHttpCall[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const method = init?.method ?? "GET";
    let url: string;
    if (typeof input === "string") {
      url = input;
    } else if (input instanceof URL) {
      url = input.href;
    } else {
      url = input.url;
    }
    calls.push({
      url,
      method,
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? init.body : null,
    });
    const response =
      method === "POST"
        ? { outcome: "accepted" }
        : { invitations: (invitationsForViewer ?? (() => [INVITATION]))() };
    return Promise.resolve(
      new Response(JSON.stringify(response), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
  });
  return calls;
}

function rowsElement(
  onReview: (invitation: EnvironmentInvitation) => void,
  onConnectComputer: () => void,
  menuOpenMode: "controlled" | "defaultOpen",
) {
  return (
    <DropdownMenu
      open={menuOpenMode === "controlled" ? true : undefined}
      defaultOpen={menuOpenMode === "defaultOpen"}
    >
      <DropdownMenuTrigger>open</DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuRadioGroup value="personal">
          <TeamRows
            pick={PERSONAL_PICK}
            onPick={() => undefined}
            onReview={onReview}
            onConnectComputer={onConnectComputer}
          />
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function renderRows(
  onReview: (invitation: EnvironmentInvitation) => void,
  onConnectComputer: () => void,
  menuOpenMode: "controlled" | "defaultOpen",
) {
  return (harnessWrapper: TeamPageHarness["Wrapper"]) =>
    render(rowsElement(onReview, onConnectComputer, menuOpenMode), {
      wrapper: harnessWrapper,
    });
}

function InvitationFlow(props: { readonly onAccepted: () => void }): ReactNode {
  const [invitation, setInvitation] = useState<EnvironmentInvitation | null>(
    null,
  );
  return (
    <>
      <DropdownMenu open>
        <DropdownMenuTrigger>open</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuRadioGroup value="personal">
            <TeamRows
              pick={PERSONAL_PICK}
              onPick={() => undefined}
              onReview={setInvitation}
              onConnectComputer={() => undefined}
            />
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <InviteAcceptDialog
        invitation={invitation}
        onClose={() => setInvitation(null)}
        onAccepted={props.onAccepted}
      />
    </>
  );
}

async function assertExplicitHttpInvitationFlow(
  harness: TeamPageHarness,
): Promise<void> {
  const calls = stubInvitationHttp(undefined);
  const onAccepted = vi.fn();
  const wrapper = wrapperWithInvitationAuth(harness, invitationAuth());
  render(<InvitationFlow onAccepted={onAccepted} />, { wrapper });

  const row = await screen.findByTestId("environment-invitation-env-beta");
  expect(row.textContent).toContain("Beta");
  expect(screen.getByText("Invitations")).toBeTruthy();
  expect(
    screen.queryByText("Your teams couldn't be read from here."),
  ).toBeNull();
  expect(calls.map((call) => call.method)).toEqual(["GET"]);
  expect(calls[0]?.url).toBe(
    `${AUTHN_BASE_URL}/api/v3/environments/me/invitations`,
  );
  expect(calls[0]?.headers.get("Authorization")).toBe(`Bearer ${TEST_BEARER}`);
  expect(calls[0]?.headers.get("x-traycer-invite-acceptance")).toBe("explicit");

  await userEvent.click(
    screen.getByTestId("environment-invitation-review-env-beta"),
  );
  expect(
    screen.getByRole("heading", { name: "You're invited to Beta" }),
  ).toBeTruthy();
  expect(screen.getByTestId("invite-accept-grant")).toBeTruthy();
  expect(calls.filter((call) => call.method === "POST")).toHaveLength(0);
  expect(onAccepted).not.toHaveBeenCalled();

  await userEvent.click(screen.getByTestId("invite-accept"));
  await waitFor(() => {
    expect(onAccepted).toHaveBeenCalledOnce();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(BETA_PICK);
  });
  const posts = calls.filter((call) => call.method === "POST");
  expect(posts).toHaveLength(1);
  expect(posts[0]?.url).toBe(
    `${AUTHN_BASE_URL}/api/v3/environments/me/invitations/accept`,
  );
  expect(posts[0]?.headers.get("Authorization")).toBe(`Bearer ${TEST_BEARER}`);
  expect(posts[0]?.headers.get("x-traycer-invite-acceptance")).toBe("explicit");
  expect(JSON.parse(posts[0]?.body ?? "null")).toEqual({
    environmentId: "env-beta",
  });
  expect(harness.paramsOf("environment.invitations.list")).toHaveLength(0);
  expect(harness.paramsOf("environment.invitations.accept")).toHaveLength(0);
}

describe("the invited rows of the Environment dropdown", () => {
  it("shows invitation details and hands the grant to Review", async () => {
    stubInvitationHttp(undefined);
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.list": () => NO_ENVIRONMENTS,
    });
    const onReview = vi.fn();
    renderRows(
      onReview,
      () => undefined,
      "controlled",
    )(wrapperWithInvitationAuth(harness, invitationAuth()));

    const row = await screen.findByTestId("environment-invitation-env-beta");
    expect(row.textContent).toContain("Beta");
    expect(row.textContent).toContain(
      "Invited you · not yours to edit until you accept",
    );
    expect(screen.getByText("Invitations")).toBeTruthy();
    expect(screen.queryByRole("menuitemradio", { name: /Beta/ })).toBeNull();
    await userEvent.click(
      screen.getByTestId("environment-invitation-review-env-beta"),
    );
    expect(onReview).toHaveBeenCalledExactlyOnceWith(INVITATION);
  });

  it("keeps the Teams group loading while membership is pending", async () => {
    negotiateMethods({
      "environment.list": V11,
    });
    const teamsPending = Promise.withResolvers<typeof NO_ENVIRONMENTS>();
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.list": () => teamsPending.promise,
    });
    renderRows(vi.fn(), () => undefined, "controlled")(harness.Wrapper);

    expect(screen.getByText("Teams")).toBeTruthy();
    expect(
      screen.queryByText("Your teams couldn't be read from here."),
    ).toBeNull();
    const loading = screen.getByRole("status", { name: "Reading your teams" });
    expect(loading.hasAttribute("aria-busy")).toBe(false);
    teamsPending.resolve(NO_ENVIRONMENTS);
    await waitFor(() => {
      expect(
        screen.queryByRole("status", { name: "Reading your teams" }),
      ).toBeNull();
    });
  });

  it("shows the exact membership error and retries the failed query without closing", async () => {
    negotiateMethods({
      "environment.list": V11,
    });
    const invitationCalls = stubInvitationHttp(() => []);
    const onConnectComputer = vi.fn();
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.list": () => {
        throw new Error("membership unavailable");
      },
    });
    renderRows(
      vi.fn(),
      onConnectComputer,
      "defaultOpen",
    )(wrapperWithInvitationAuth(harness, invitationAuth()));

    expect(
      await screen.findByText("Your teams couldn't be read from here."),
    ).toBeTruthy();
    await userEvent.click(screen.getByRole("menuitem", { name: "Try again" }));
    await waitFor(() => {
      expect(harness.paramsOf("environment.list")).toHaveLength(2);
    });
    expect(invitationCalls.map((call) => call.method)).toEqual(["GET"]);
    expect(screen.getByRole("menu")).toBeTruthy();
    expect(screen.getByText("Teams")).toBeTruthy();
    expect(
      screen.getByText("Your teams couldn't be read from here."),
    ).toBeTruthy();
    await userEvent.click(
      screen.getByRole("menuitem", { name: "Connect a computer" }),
    );
    expect(onConnectComputer).toHaveBeenCalledOnce();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("omits Teams after an authoritative empty membership answer", async () => {
    negotiateMethods({
      "environment.list": V11,
    });
    stubInvitationHttp(() => []);
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.list": () => NO_ENVIRONMENTS,
    });
    renderRows(
      vi.fn(),
      () => undefined,
      "controlled",
    )(wrapperWithInvitationAuth(harness, invitationAuth()));

    await waitFor(() => {
      expect(harness.paramsOf("environment.list")).toHaveLength(1);
    });
    await waitFor(() => {
      expect(screen.queryByText("Teams")).toBeNull();
      expect(
        screen.queryByText("Your teams couldn't be read from here."),
      ).toBeNull();
    });
  });

  it("renders an answered team as an ordinary pickable row", async () => {
    negotiateMethods({
      "environment.list": V11,
    });
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.list": () => ({
        environments: [
          {
            environmentId: "env-team",
            ownerKind: "organization",
            ownerId: "team-a",
            roomId: "room-team",
            label: "Acme Robotics",
            effectiveRole: "editor",
            kind: "team",
            hostCount: 1,
            providerHandle: "handle-a",
          },
        ],
      }),
    });
    const onPick = vi.fn();
    render(
      <DropdownMenu open>
        <DropdownMenuTrigger>open</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuRadioGroup value="personal">
            <TeamRows
              pick={PERSONAL_PICK}
              onPick={onPick}
              onReview={vi.fn()}
              onConnectComputer={() => undefined}
            />
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>,
      { wrapper: harness.Wrapper },
    );

    const row = await screen.findByTestId("environment-team-env-team");
    expect(row.textContent).toContain("Acme Robotics");
    expect(row.textContent).toContain("You edit");
    await userEvent.click(row);
    expect(onPick).toHaveBeenCalledExactlyOnceWith({
      kind: "team",
      environmentId: "env-team",
    });
  });

  it("keeps an invitation reviewable through membership and acceptance failures", async () => {
    negotiateMethods({
      "environment.list": V11,
    });
    const acceptancePending = Promise.withResolvers<never>();
    const accept = vi.fn(() => acceptancePending.promise);
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.list": () => {
        throw new Error("membership unavailable");
      },
    });
    stubInvitationHttp(undefined);
    const onAccepted = vi.fn();
    render(<InvitationFlow onAccepted={onAccepted} />, {
      wrapper: wrapperWithInvitationAuth(harness, {
        ...invitationAuth(),
        acceptEnvironmentInvitation: accept,
      }),
    });

    const row = await screen.findByTestId("environment-invitation-env-beta");
    expect(row.textContent).toContain(
      "Invited you · not yours to edit until you accept",
    );
    expect(
      screen.getByText("Your teams couldn't be read from here."),
    ).toBeTruthy();
    await userEvent.click(
      screen.getByTestId("environment-invitation-review-env-beta"),
    );
    expect(
      screen.getByRole("heading", { name: "You're invited to Beta" }),
    ).toBeTruthy();

    await userEvent.click(screen.getByTestId("invite-accept"));
    await waitFor(() => {
      expect(screen.getByTestId("invite-accept").hasAttribute("disabled")).toBe(
        true,
      );
    });
    acceptancePending.reject(new Error("acceptance unavailable"));
    await waitFor(() => {
      expect(screen.getByTestId("invite-accept").hasAttribute("disabled")).toBe(
        false,
      );
    });
    expect(onAccepted).not.toHaveBeenCalled();
    expect(accept).toHaveBeenCalledExactlyOnceWith("env-beta");

    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => {
      expect(screen.queryByTestId("invite-accept-dialog")).toBeNull();
    });
    await userEvent.click(
      screen.getByTestId("environment-invitation-review-env-beta"),
    );
    expect(
      screen.getByRole("heading", { name: "You're invited to Beta" }),
    ).toBeTruthy();
  });

  it("lists and accepts over authenticated HTTP only after explicit review, even where the host offers both methods", async () => {
    negotiateMethods({
      "environment.invitations.list": V10,
      "environment.invitations.accept": V10,
    });
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.list": () => NO_ENVIRONMENTS,
      "environment.invitations.list": () => ({ invitations: [INVITATION] }),
      "environment.invitations.accept": () => ({ outcome: "accepted" }),
    });
    await assertExplicitHttpInvitationFlow(harness);
  });

  it("lists and accepts invitations over authenticated HTTP when no computer serves the app", async () => {
    resetNegotiatedManifests();
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.list": () => NO_ENVIRONMENTS,
    });
    useSelectionAuthorityStore.getState().reset();
    const requester = requireTeamHostClient();
    teamHostBoundary.client = requester.createRequesterForHostId(null);
    expect(teamHostBoundary.client.getActiveHostId()).toBeNull();

    await assertExplicitHttpInvitationFlow(harness);
  });

  it("does not query or show invitations without an authenticated binding", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.list": () => NO_ENVIRONMENTS,
    });
    renderRows(vi.fn(), () => undefined, "controlled")(harness.Wrapper);

    await waitFor(() => {
      expect(harness.paramsOf("environment.list")).toHaveLength(1);
    });
    expect(screen.queryByTestId("environment-invitation-env-beta")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not show cached invitations after the viewer changes", async () => {
    viewerUserId.current = "user-me";
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.list": () => NO_ENVIRONMENTS,
    });
    const calls = stubInvitationHttp(() =>
      viewerUserId.current === "user-me" ? [INVITATION] : [],
    );
    const onReview = vi.fn();
    const wrapper = wrapperWithInvitationAuth(harness, invitationAuth());
    const view = renderRows(onReview, () => undefined, "controlled")(wrapper);
    expect(
      await screen.findByTestId("environment-invitation-env-beta"),
    ).toBeTruthy();

    viewerUserId.current = "user-other";
    view.rerender(rowsElement(onReview, () => undefined, "controlled"));

    await waitFor(() => {
      expect(calls.filter((call) => call.method === "GET")).toHaveLength(2);
      expect(
        screen.queryByTestId("environment-invitation-env-beta"),
      ).toBeNull();
    });
  });

  it("re-reads a refused invitation list under the refreshed bearer", async () => {
    const harness = mountVerifiedTeamProvidersPage(
      poolSource("editor"),
      {
        "environment.list": () => NO_ENVIRONMENTS,
      },
      null,
    );
    await waitFor(() =>
      expect(harness.auth.currentAuthEra().identity).toBe("team-test-user"),
    );
    const fixture = createAuthenticatedUserFixture(undefined);
    const user = {
      ...fixture,
      user: { ...fixture.user, id: "team-test-user" },
      userSubscription: {
        ...fixture.userSubscription,
        userID: "team-test-user",
      },
    };
    const refreshBearer = (token: string): void =>
      harness.auth.applyExternalSession({
        status: "signed-in",
        token,
        profile: {
          userId: "team-test-user",
          userName: "Team Test User",
          email: "team-test@example.invalid",
          avatarUrl: null,
        },
        user,
      });
    refreshBearer("token-a");
    viewerUserId.current = "team-test-user";
    signInReadSubscriptions.push(
      subscribeSignInReadsReask({
        auth: harness.auth,
        queryClient: harness.queryClient,
      }),
    );

    const bearers: string[] = [];
    const baseFetch = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      let url: URL;
      if (typeof input === "string") url = new URL(input);
      else if (input instanceof URL) url = input;
      else url = new URL(input.url);
      if (url.pathname !== "/api/v3/environments/me/invitations")
        return baseFetch(input, init);
      const authorization = new Headers(init?.headers).get("authorization");
      bearers.push(authorization ?? "");
      return Promise.resolve(
        authorization === "Bearer token-a"
          ? new Response(null, { status: 401 })
          : new Response(JSON.stringify({ invitations: [INVITATION] }), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            }),
      );
    });

    renderRows(vi.fn(), () => undefined, "controlled")(harness.Wrapper);
    expect(
      await screen.findByText("Your teams couldn't be read from here."),
    ).toBeTruthy();

    refreshBearer("token-a2");

    expect(
      await screen.findByTestId("environment-invitation-env-beta"),
    ).toBeTruthy();
    expect(bearers).toEqual(["Bearer token-a", "Bearer token-a2"]);
  });
});

describe("InviteAcceptDialog", () => {
  function renderDialog(
    outcome: "accepted" | "not_found",
    onAccepted: () => void,
  ) {
    const accept = vi.fn(() => Promise.resolve({ outcome }));
    const harness = mountTeamPage(poolSource("editor"), {});
    render(
      <InviteAcceptDialog
        invitation={INVITATION}
        onClose={() => undefined}
        onAccepted={onAccepted}
      />,
      {
        wrapper: wrapperWithInvitationAuth(harness, {
          ...invitationAuth(),
          acceptEnvironmentInvitation: accept,
        }),
      },
    );
    return accept;
  }

  it("shows the grant and accepts only when Accept is pressed, then reports the team to pick", async () => {
    const onAccepted = vi.fn();
    const accept = renderDialog("accepted", onAccepted);

    expect(
      screen.getByRole("heading", { name: "You're invited to Beta" }),
    ).toBeTruthy();
    expect(screen.getByTestId("invite-accept-grant")).toBeTruthy();
    expect(accept).not.toHaveBeenCalled();

    await userEvent.click(screen.getByTestId("invite-accept"));

    await waitFor(() => {
      expect(onAccepted).toHaveBeenCalledOnce();
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        BETA_PICK,
      );
    });
    expect(accept).toHaveBeenCalledExactlyOnceWith("env-beta");
  });

  it.each([
    [
      "a returned network-error",
      () => Promise.resolve({ kind: "network-error" }),
    ],
    ["a throw", () => Promise.reject(new Error("authn is down"))],
  ] satisfies [string, () => Promise<LiveRevalidationOutcome>][])(
    "still reports the team to pick, once, when the account read ends in %s",
    async (_name, answer) => {
      const order: string[] = [];
      const onAccepted = vi.fn(() => {
        order.push("onAccepted");
      });
      const provider = new DefaultRequestContextProvider({
        origin: "renderer",
      });
      provider.setSignedIn({
        user: createAuthenticatedUserFixture({}),
        bearerToken: "t1",
        operationId: undefined,
        externalAbortSignal: undefined,
      });
      const harness = mountTeamPage(poolSource("editor"), {});
      const reread = vi
        .spyOn(harness.auth, "revalidateCurrentContextAfterInvalidation")
        .mockImplementation(() => {
          order.push("reread");
          return answer();
        });
      render(
        <InviteAcceptDialog
          invitation={INVITATION}
          onClose={() => undefined}
          onAccepted={onAccepted}
        />,
        {
          wrapper: wrapperWithInvitationAuth(harness, {
            ...invitationAuth(),
            acceptEnvironmentInvitation: () =>
              Promise.resolve({ outcome: "accepted" }),
            getRequestContextProvider: () => provider,
          }),
        },
      );

      await userEvent.click(screen.getByTestId("invite-accept"));

      await waitFor(() => {
        expect(onAccepted).toHaveBeenCalledOnce();
        expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
          BETA_PICK,
        );
      });
      expect(reread).toHaveBeenCalledOnce();
      expect(order).toEqual(["reread", "onAccepted"]);
      expect(screen.queryByTestId("invite-accept-gone")).toBeNull();
    },
  );

  it("says the invitation is no longer open, and picks nothing, when it was withdrawn", async () => {
    const onAccepted = vi.fn();
    renderDialog("not_found", onAccepted);

    await userEvent.click(screen.getByTestId("invite-accept"));

    expect((await screen.findByTestId("invite-accept-gone")).textContent).toBe(
      "This invitation is no longer open.",
    );
    expect(onAccepted).not.toHaveBeenCalled();
    expect(screen.queryByTestId("invite-accept")).toBeNull();
  });

  it("offers an invitation to a Viewer and explains what accepting allows", async () => {
    const onAccepted = vi.fn();
    const accept = vi.fn(() =>
      Promise.resolve({ outcome: "accepted" as const }),
    );
    const harness = mountTeamPage(poolSource("editor"), {});
    render(
      <InviteAcceptDialog
        invitation={{ ...INVITATION, role: "viewer" }}
        onClose={() => undefined}
        onAccepted={onAccepted}
      />,
      {
        wrapper: wrapperWithInvitationAuth(harness, {
          ...invitationAuth(),
          acceptEnvironmentInvitation: accept,
        }),
      },
    );

    expect((await screen.findByTestId("role-grant-prefix")).textContent).toBe(
      "You can see the team's settings but not change them.",
    );
    expect(screen.queryByTestId("invite-accept-gone")).toBeNull();

    await userEvent.click(screen.getByTestId("invite-accept"));

    await waitFor(() => {
      expect(onAccepted).toHaveBeenCalledOnce();
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        BETA_PICK,
      );
    });
    expect(accept).toHaveBeenCalledExactlyOnceWith("env-beta");
  });
});

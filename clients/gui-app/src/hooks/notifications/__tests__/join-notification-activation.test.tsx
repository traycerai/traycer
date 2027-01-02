import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import {
  directory,
  user31Bytes,
} from "@traycer/protocol/environment/__tests__/multi-environment-fixtures";
import { authenticatedUser31Schema } from "@traycer/protocol/environment/multi-environment";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";
import {
  useNotificationActivationWithNavigate,
  type NotificationActivationOutcome,
} from "@/hooks/notifications/use-notification-activation";
import { teamSubscription } from "@/lib/sandboxes/__tests__/auth-user-fixture";
import { HostRuntimeContext } from "@/lib/host";
import { parseNotificationActivationPayload } from "@/lib/notifications/notification-activation-envelope";
import type { JoinNotification } from "@/lib/notifications/join-notification";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useNotificationOpeningStore } from "@/stores/notifications/notification-opening-store";
import type { OpenSettingsModalOpts } from "@/stores/tabs/system-overlay-types";
import { useEnvironmentsPageStore } from "@/stores/settings/environments-page-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import { systemTabModalApiFixture } from "@/stores/tabs/__tests__/system-tab-modal-api-fixture";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";

const entry = directory.authorized[0];
const { environmentId } = entry;
const address = {
  teamId: entry.owner.teamId,
  environmentId,
  requestId: "request-1",
};
const requested = { ...address, kind: "environment_join_requested" } as const;
const approved = {
  ...address,
  kind: "environment_join_answered",
  state: "approved",
} as const;
const pending = {
  environmentId,
  requestId: address.requestId,
  seatId: "applicant",
  state: "pending",
};
const declined = { ...approved, state: "declined" } as const;
const approval = {
  ...pending,
  seatId: directory.owners[0].seatId,
  state: "approved",
  role: "viewer",
};
const decline = {
  ...pending,
  seatId: directory.owners[0].seatId,
  state: "declined",
};
const teamPick = { kind: "team", environmentId };
const peopleKey = ["environment-people", "user-a", environmentId];
const rights = ["read", "readPeople", "answerRequests"];
const methods = ["scoped.environment.request", "scoped.environment.members"];

function identity(capabilities: string[], supported: string[]) {
  const base = authenticatedUser31Schema.parse(JSON.parse(user31Bytes));
  const authorized = capabilities.length
    ? [
        {
          ...entry,
          name: "Design",
          isDefault: false,
          role: capabilities.includes("answerRequests") ? "editor" : "viewer",
          capabilities,
        },
      ]
    : [];
  const subscription = teamSubscription(20);
  const user = authenticatedUser31Schema.parse({
    ...base,
    user: { ...base.user, id: "user-a" },
    userSubscription: { ...base.userSubscription, userID: "user-a" },
    teamSubscriptions: [
      {
        ...subscription,
        userID: "user-a",
        teamID: address.teamId,
        team: { ...subscription.team, id: address.teamId },
      },
    ],
    actingAs: null,
    environments: {
      ...base.environments,
      directory: { ...directory, authorized },
    },
  });
  return {
    kind: "valid" as const,
    user,
    scopedMethods: new Map(
      supported.map((name) => [name, { major: 1, minor: 0 }]),
    ),
  };
}

let signIn: RealSignInBinding | null = null;
let client: QueryClient | null = null;

afterEach(() => {
  cleanup();
  signIn?.dispose();
  signIn = null;
  client?.clear();
  client = null;
  useEnvironmentsPageStore.getState().reset();
  setSystemTabModalApi(null);
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useSettingsEnvironmentPickStore.setState(
    useSettingsEnvironmentPickStore.getInitialState(),
    true,
  );
  useSettingsHostScopeStore.setState(
    useSettingsHostScopeStore.getInitialState(),
    true,
  );
  useNotificationOpeningStore.setState({ feedId: null });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mount() {
  const session = await createRealSignInBinding();
  signIn = session;
  const validate = vi
    .spyOn(session.runnerHost, "validateAuthTokenIdentity")
    .mockResolvedValue(identity(rights, methods));
  const requests = vi
    .spyOn(session.runnerHost, "environmentTransport")
    .mockResolvedValue({ status: 200, text: JSON.stringify([pending]) });
  const query = new QueryClient();
  client = query;
  query.setQueryData(peopleKey, ["cached"]);
  const openSettings = vi.fn((options: OpenSettingsModalOpts) =>
    options.onShown?.(),
  );
  setSystemTabModalApi(systemTabModalApiFixture(openSettings));
  const navigate = vi.fn(() => Promise.resolve());
  const { result } = renderHook(
    () => useNotificationActivationWithNavigate(navigate),
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <HostRuntimeContext.Provider value={session.binding}>
          <QueryClientProvider client={query}>{children}</QueryClientProvider>
        </HostRuntimeContext.Provider>
      ),
    },
  );

  async function click(
    payload: JoinNotification,
    expected: NotificationActivationOutcome,
  ) {
    const outcomes: NotificationActivationOutcome[] = [];
    await act(async () => {
      await new Promise<void>((resolve) => {
        result.current.activate({
          payload,
          feedId: "host:join",
          receivedAt: 4000,
          onResult: (outcome) => {
            outcomes.push(outcome);
            resolve();
          },
        });
      });
    });
    expect(outcomes).toEqual([expected]);
    expect(useNotificationOpeningStore.getState().feedId).toBeNull();
    expect(navigate).not.toHaveBeenCalled();
  }

  return { session, query, openSettings, validate, requests, click };
}

describe("join notification activation", () => {
  it.each([requested, approved])(
    "keeps the address on a native $kind click",
    (route) => {
      const envelope = {
        kind: "notificationActivation",
        version: 1,
        feed: { source: "cloud", id: "cloud:join" },
        originHostId: null,
        route,
      };
      expect(parseNotificationActivationPayload(envelope)).toMatchObject({
        kind: "v1",
        envelope: { route, feed: envelope.feed },
      });
      expect(
        parseNotificationActivationPayload({
          ...envelope,
          route: { ...route, requestId: "" },
        }),
      ).toEqual({ kind: "unknown" });
    },
  );

  it("opens Members for the addressed pending request after refreshing people", async () => {
    const { click, requests, openSettings, query } = await mount();
    await click(requested, "success");
    expect(requests).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "GET",
        url: `https://authn.traycer.invalid/api/v3/environments/${environmentId}/requests`,
      }),
    );
    expect(query.getQueryState(peopleKey)?.isInvalidated).toBe(true);
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(teamPick);
    expect(openSettings).toHaveBeenCalledWith(
      expect.objectContaining({ section: "members" }),
    );
  });

  it.each([...rights, ...methods])(
    "leaves the request unread if the viewer loses %s before clicking",
    async (lost) => {
      const { click, session, validate, requests, openSettings } =
        await mount();
      await session.auth.revalidateCurrentContextAfterInvalidation();
      expect(
        useAuthStore.getState().contextMetadata?.directory?.authorized[0]
          .capabilities,
      ).toEqual(rights);
      validate.mockResolvedValue(
        identity(
          rights.filter((right) => right !== lost),
          methods.filter((method) => method !== lost),
        ),
      );
      await click(requested, "failure");
      expect(requests).not.toHaveBeenCalled();
      expect(openSettings).not.toHaveBeenCalled();
      expect(useSettingsEnvironmentPickStore.getState().pick).toBeNull();
    },
  );

  it("refuses a request without a current team seat", async () => {
    const { click, requests, validate, openSettings } = await mount();
    const fresh = identity(rights, methods);
    validate.mockResolvedValue({
      ...fresh,
      user: authenticatedUser31Schema.parse({
        ...fresh.user,
        environments: {
          ...fresh.user.environments,
          directory: {
            ...fresh.user.environments.directory,
            owners: [{ ...directory.owners[0], seatId: null }],
          },
        },
      }),
    });
    await click(requested, "failure");
    expect(requests).not.toHaveBeenCalled();
    expect(openSettings).not.toHaveBeenCalled();
  });

  it("does not substitute another pending request for a withdrawn one", async () => {
    const { click, requests, openSettings } = await mount();
    requests.mockResolvedValue({
      status: 200,
      text: JSON.stringify([
        { ...pending, state: "cancelled" },
        { ...pending, requestId: "another-request" },
      ]),
    });
    await click(requested, "failure");
    expect(requests).toHaveBeenCalledOnce();
    expect(openSettings).not.toHaveBeenCalled();
    expect(useSettingsEnvironmentPickStore.getState().pick).toBeNull();
  });

  it.each([requested, approved])(
    "does not acknowledge $kind without a Settings bridge",
    async (payload) => {
      const { click, requests } = await mount();
      if (payload.kind === "environment_join_answered") {
        requests.mockResolvedValue({
          status: 200,
          text: JSON.stringify(approval),
        });
      }
      setSystemTabModalApi(null);
      await click(payload, "failure");
      expect(useSettingsEnvironmentPickStore.getState().pick).toBeNull();
    },
  );

  it.each([
    { payload: approved, answer: approval },
    { payload: declined, answer: decline },
  ])(
    "opens the currently readable environment for a verified $payload.state answer",
    async ({ payload, answer }) => {
      const { click, validate, requests, openSettings } = await mount();
      validate.mockResolvedValue(
        identity(["read"], ["scoped.environment.request"]),
      );
      requests.mockResolvedValue({ status: 200, text: JSON.stringify(answer) });
      const page = useEnvironmentsPageStore.getState();
      page.setSearchQuery("previous");
      page.previewHost({ kind: "personal" }, "old-host", "host");

      await click(payload, "success");

      expect(requests).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          method: "GET",
          url: `https://authn.traycer.invalid/api/v3/environments/${environmentId}/requests/${address.requestId}`,
        }),
      );
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(teamPick);
      expect(useEnvironmentsPageStore.getState()).toMatchObject({
        selectedEnv: teamPick,
        selectedHostId: null,
        mobileDetailOpen: true,
        searchQuery: "",
      });
      expect(openSettings).toHaveBeenCalledWith(
        expect.objectContaining({ section: "environments" }),
      );
    },
  );

  it("leaves an approval unread when the environment is no longer accessible", async () => {
    const { click, validate, openSettings, requests } = await mount();
    validate.mockResolvedValue(identity([], methods));
    requests.mockResolvedValue({ status: 200, text: JSON.stringify(approval) });
    await click(approved, "failure");
    expect(openSettings).not.toHaveBeenCalled();
    expect(useSettingsEnvironmentPickStore.getState().pick).toBeNull();
  });

  it("opens Manage for a verified decline without selecting a restricted environment", async () => {
    const { click, validate, requests, openSettings } = await mount();
    validate.mockResolvedValue(identity([], ["scoped.environment.request"]));
    requests.mockResolvedValue({ status: 200, text: JSON.stringify(decline) });
    useEnvironmentsPageStore
      .getState()
      .previewEnvironment({ kind: "team", environmentId });
    await click(declined, "success");
    expect(requests).toHaveBeenCalledOnce();
    expect(useSettingsEnvironmentPickStore.getState().pick).toBeNull();
    expect(useEnvironmentsPageStore.getState().selectedEnv).toBeNull();
    expect(openSettings).toHaveBeenCalledWith(
      expect.objectContaining({ section: "environments" }),
    );
  });

  it.each([
    { ...approval, seatId: "old-seat" },
    { ...approval, requestId: "other-request" },
    { ...approval, environmentId: "env_00000000000000000000000002" },
    { ...pending, seatId: approval.seatId },
    decline,
  ])("refuses to open a mismatched answer %o", async (row) => {
    const { click, requests, openSettings } = await mount();
    requests.mockResolvedValue({ status: 200, text: JSON.stringify(row) });
    await click(approved, "failure");
    expect(requests).toHaveBeenCalledOnce();
    expect(useSettingsEnvironmentPickStore.getState().pick).toBeNull();
    expect(openSettings).not.toHaveBeenCalled();
  });

  it("leaves a missing decline unread", async () => {
    const { click, requests, openSettings } = await mount();
    requests.mockResolvedValue({ status: 404, text: "" });
    await click(declined, "failure");
    expect(requests).toHaveBeenCalledOnce();
    expect(openSettings).not.toHaveBeenCalled();
  });

  it("leaves a request unread if the Settings tab refuses navigation", async () => {
    const { click, openSettings } = await mount();
    openSettings.mockImplementationOnce((options) => options.onRejected?.());
    await click(requested, "failure");
    expect(openSettings).toHaveBeenCalledOnce();
  });

  it("does not replace a newer selection during the answer read", async () => {
    const { click, requests, openSettings } = await mount();
    requests.mockImplementationOnce(() => {
      useSettingsEnvironmentPickStore.getState().setPick({ kind: "personal" });
      return Promise.resolve({ status: 200, text: JSON.stringify(approval) });
    });
    await click(approved, "failure");
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "personal",
    });
    expect(openSettings).not.toHaveBeenCalled();
  });

  it("refuses the old account's click when the viewer changes during people refresh", async () => {
    const { click, session, query, openSettings, validate } = await mount();
    const invalidate = query.invalidateQueries.bind(query);
    vi.spyOn(query, "invalidateQueries").mockImplementationOnce(async () => {
      await invalidate({ queryKey: peopleKey });
      validate.mockRestore();
      await session.projectSwitchTo("user-b");
    });
    await click(requested, "failure");
    expect(useAuthStore.getState().contextMetadata?.userId).toBe("user-b");
    expect(openSettings).not.toHaveBeenCalled();
    expect(useSettingsEnvironmentPickStore.getState().pick).toBeNull();
  });
});

const clientMock = vi.hoisted(
  (): { current: HostClient<HostRpcRegistry> | null } => ({ current: null }),
);
let authServiceForTest: AuthService | null = null;

function currentAuthService(): AuthService {
  if (authServiceForTest === null) {
    throw new Error("sign-in request AuthService was not set up");
  }
  return authServiceForTest;
}

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useHostClient: () => clientMock.current,
    useAuthService: currentAuthService,
  };
});
vi.mock("@/lib/host/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host/runtime")>();
  return {
    ...actual,
    useHostClient: () => clientMock.current,
    useAuthService: currentAuthService,
  };
});
vi.mock("@/hooks/host/use-host-client-for-host-id", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/host/use-host-client-for-host-id")
    >();
  return {
    ...actual,
    useHostClientForHostId: () => clientMock.current,
  };
});
vi.mock("@/hooks/host/use-addressable-host-id", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/host/use-addressable-host-id")
    >();
  return { ...actual, useAddressableHostId: () => "switch-computer" };
});
vi.mock(
  "@/hooks/host/use-host-directory-list-query",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/host/use-host-directory-list-query")
      >();
    return {
      ...actual,
      useHostDirectoryList: () => ({
        data: [
          {
            hostId: "switch-computer",
            label: "Switch computer",
            kind: "local",
            websocketUrl: "ws://127.0.0.1:0",
            version: "1.5.0",
            transportDialability: "dialable",
          },
        ],
      }),
    };
  },
);
vi.mock("@/lib/links/open-link", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/links/open-link")>();
  return { ...actual, useOpenLink: () => () => Promise.resolve() };
});
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  type RequestOfMethod,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  PROVIDER_PROFILE_ACCENT_COLORS,
  type ProviderLoginProfileOutcome,
  type ProviderMutationCliStateV21,
  type ProviderCliState,
  type ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useLayoutEffect, useState, type ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import {
  profile,
  provider,
} from "@/components/settings/panels/permissions/__tests__/judge-test-support";
import { createProfileRecordAuthFixture } from "@/components/providers/__tests__/profile-record-auth-fixture";
import { RecordEnvironmentIdReadout } from "@/components/providers/__tests__/profile-pin-edit-dialog-test-consumers";
import { ProviderProfileAddFlowHost } from "@/components/providers/provider-profile-add-flow-host";
import { ProfileEditDialog } from "@/components/settings/panels/provider-profile-edit-dialog";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { AuthService } from "@/lib/auth/auth-service";
import { unavailableSignInRequestAuthService } from "@/lib/auth/__tests__/provider-sign-in-request-test-support";
import {
  buildEnvironmentClient,
  environmentStatusFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import type { HostRpcRegistry } from "@/lib/host";
import { hostQueryKeys } from "@/lib/query-keys";
import { useProviderProfileAddFlowStore } from "@/stores/settings/provider-profile-add-flow-store";
import { ComposerDraftEditorHarness } from "@/components/chat/composer/__tests__/composer-draft-test-support";
import type { ComposerDraftSelectionRef } from "@/components/chat/composer/__tests__/composer-draft-test-support";
import { observeComposerDraft } from "@/components/chat/composer/__tests__/composer-draft-observation";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { useAuthStore } from "@/stores/auth/auth-store";

const HOST_ID = "switch-computer";
const SOURCE_ID = "source-profile";
const SOURCE_LABEL = "Work";
const DESTINATION_ID = "destination-profile";
const DESTINATION_LABEL = "New account";
const SUBMITTED_DESTINATION_LABEL = "Typed draft";
const SAVED_DESTINATION_LABEL = "Named account";
const PROFILE_LIST_KEY = hostQueryKeys.method<
  HostRpcRegistry,
  "providers.list"
>(HOST_ID, "providers.list", { native: null });

type Offers = true | false | "absent";
type Entry = "manage" | "reauth";

type ListResponse = ResponseOfMethod<HostRpcRegistry, "providers.list">;
type StartRequest = RequestOfMethod<HostRpcRegistry, "providers.startLogin">;
type StartResponse = ResponseOfMethod<HostRpcRegistry, "providers.startLogin">;
type AwaitResponse = ResponseOfMethod<HostRpcRegistry, "providers.awaitLogin">;
type SetEnabledRequest = RequestOfMethod<
  HostRpcRegistry,
  "providers.setEnabled"
>;
type SetEnabledResponse = ResponseOfMethod<
  HostRpcRegistry,
  "providers.setEnabled"
>;

interface SwitchHarnessInput {
  readonly offers: Offers;
  readonly entry: Entry;
  readonly before: readonly ProviderProfile[];
  readonly after: readonly ProviderProfile[];
  readonly outcome: ProviderLoginProfileOutcome | null;
  readonly composer: ReactNode | null;
  readonly managedProfileInitiallyOpen: boolean;
}

interface SwitchHarness {
  readonly calls: string[];
  readonly selected: Mock<(profileId: string | null) => void>;
  readonly startRequests: StartRequest[];
  readonly setEnabledRequests: SetEnabledRequest[];
  openManage(): void;
}

interface SwitchHarnessSceneProps {
  readonly input: SwitchHarnessInput;
  readonly selected: Mock<(profileId: string | null) => void>;
  readonly onManageReady: (openManage: (() => void) | null) => void;
}

afterEach(() => {
  cleanup();
  authServiceForTest?.dispose();
  authServiceForTest = null;
  vi.unstubAllGlobals();
  useProviderProfileAddFlowStore.getState().close();
  useComposerDraftStore.setState({ drafts: {} });
  useAuthStore.getState().setSignedOut();
  clientMock.current = null;
  resetNegotiatedManifests();
});

beforeEach(() => {
  authServiceForTest = unavailableSignInRequestAuthService();
});

function account(profileId: string, label: string): ProviderProfile {
  return {
    ...profile(profileId, "managed"),
    label,
    accentColor: profileId === SOURCE_ID ? "#f97316" : "#ef4444",
  };
}

function listBody(
  offers: Offers,
  profiles: readonly ProviderProfile[],
): ListResponse {
  const body: ListResponse = {
    providers: [provider("claude-code", [...profiles])],
    native: null,
  };
  if (offers === "absent") return body;
  return { ...body, offersSignIns: offers };
}

function startBody(profileId: string): StartResponse {
  return {
    url: "https://example.test/sign-in",
    started: true,
    profileId,
    userCode: null,
    failure: null,
    pending: null,
    pack: null,
    targetRefusal: null,
    acceptsCode: null,
  };
}

function awaitBody(outcome: ProviderLoginProfileOutcome | null): AwaitResponse {
  return {
    state: null,
    existingProfileId: null,
    codeRejected: false,
    refusal: null,
    installation: null,
    profileOutcome: outcome,
    ...(outcome?.kind === "signed-in" || outcome?.kind === "already-signed-in"
      ? { profileOutcomeEnvironmentId: "environment-profile-fixture" }
      : {}),
  };
}

function legacyAwaitBody(): AwaitResponse {
  const { state } = setEnabledBody();
  return {
    ...awaitBody(null),
    state: { ...state, profiles: [account(SOURCE_ID, SOURCE_LABEL)] },
  };
}

function setEnabledBody(): SetEnabledResponse {
  const state: ProviderMutationCliStateV21 = {
    providerId: "claude-code",
    enabled: true,
    disabledBy: null,
    selected: { kind: "bundled" },
    candidates: [],
    auth: {
      status: "authenticated",
      badgeText: null,
      label: null,
      detail: null,
    },
    authPending: false,
    checkedAt: null,
    apiKey: { supported: false, configured: false, source: null },
    terminalAgentArgs: "",
    envOverrides: [],
    loginCapability: null,
    availabilityPending: false,
    profiles: [],
  };
  return { state };
}

function ManagedProfileEntry(props: {
  readonly state: ProviderCliState;
  readonly profile: ProviderProfile;
  readonly profiles: readonly ProviderProfile[];
  readonly startInReauth: boolean;
  readonly onSelectedProfileIdChange: (profileId: string | null) => void;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}): ReactNode {
  return (
    <ProfileEditDialog
      state={props.state}
      profile={props.profile}
      profiles={props.profiles}
      canOauth
      oauthUnavailableHint={null}
      startInReauth={props.startInReauth}
      isLocalHost
      open={props.open}
      onOpenChange={props.onOpenChange}
      remainingProfilesAfterRemoval={[]}
      onSelectedProfileIdChange={props.onSelectedProfileIdChange}
      profileEnablementAvailable
      profileEnablementPending={() => false}
      onSetProfileEnabled={() => undefined}
    />
  );
}

function SwitchHarnessScene(props: SwitchHarnessSceneProps): ReactNode {
  const { onManageReady } = props;
  const [managedProfileOpen, setManagedProfileOpen] = useState(
    props.input.managedProfileInitiallyOpen,
  );
  useLayoutEffect(() => {
    onManageReady(() => setManagedProfileOpen(true));
    return () => {
      onManageReady(null);
    };
  }, [onManageReady]);
  const source = props.input.before.find((row) => row.profileId === SOURCE_ID);
  if (source === undefined) throw new Error("The source profile is missing");
  return (
    <>
      {props.input.composer}
      <ManagedProfileEntry
        state={provider("claude-code", [...props.input.before])}
        profile={source}
        profiles={props.input.before}
        startInReauth={props.input.entry === "reauth"}
        onSelectedProfileIdChange={props.selected}
        open={managedProfileOpen}
        onOpenChange={setManagedProfileOpen}
      />
      <ProviderProfileAddFlowHost />
    </>
  );
}

function registerSwitchMethods(
  offers: Offers,
  recordEnvironment: boolean,
): void {
  const environmentMethods: Readonly<
    Record<string, { readonly major: number; readonly minor: number }>
  > = recordEnvironment
    ? {
        "environment.status": { major: 1, minor: 2 },
        "environment.host.read": { major: 1, minor: 1 },
      }
    : {};
  if (offers !== "absent") {
    recordNegotiatedHostManifest(HOST_ID, {
      "providers.list": { major: 10, minor: 14 },
      "providers.startLogin": { major: 1, minor: 5 },
      "providers.awaitLogin": { major: 2, minor: 6 },
      ...environmentMethods,
    });
    return;
  }
  recordNegotiatedHostManifest(HOST_ID, {
    "providers.list": { major: 1, minor: 11 },
    "providers.startLogin": { major: 1, minor: 4 },
    ...environmentMethods,
  });
}

function renderSwitchHarness(input: SwitchHarnessInput): SwitchHarness {
  return renderSwitchHarnessWithOptions(input, false, null, false);
}

function renderSwitchHarnessForProfileRecord(
  input: SwitchHarnessInput,
  authService: AuthService,
  failFirstRecolor: boolean,
): SwitchHarness {
  return renderSwitchHarnessWithOptions(
    input,
    true,
    authService,
    failFirstRecolor,
  );
}

function renderSwitchHarnessWithOptions(
  input: SwitchHarnessInput,
  recordEnvironment: boolean,
  authService: AuthService | null,
  failFirstRecolor: boolean,
): SwitchHarness {
  const calls: string[] = [];
  const startRequests: StartRequest[] = [];
  const setEnabledRequests: SetEnabledRequest[] = [];
  let awaited = false;
  let recolorCount = 0;
  const { client } = buildEnvironmentClient({
    hostId: HOST_ID,
    handlers: {
      "providers.list": () => {
        calls.push("providers.list");
        return {
          ...listBody(input.offers, awaited ? input.after : input.before),
          profileRecordsEnvironmentId:
            input.offers === true ? "environment-profile-fixture" : undefined,
        };
      },
      "providers.startLogin": (params) => {
        calls.push("providers.startLogin");
        startRequests.push(params);
        return startBody(params.profileId ?? DESTINATION_ID);
      },
      "providers.awaitLogin": () => {
        calls.push("providers.awaitLogin");
        awaited = true;
        if (input.offers === "absent" && input.entry === "manage") {
          return legacyAwaitBody();
        }
        return awaitBody(input.outcome);
      },
      "providers.cancelLogin": () => {
        calls.push("providers.cancelLogin");
        return { cancelled: true };
      },
      "providers.setEnabled": (params) => {
        calls.push("providers.setEnabled");
        setEnabledRequests.push(params);
        recolorCount += 1;
        if (failFirstRecolor && recolorCount === 1) {
          throw new Error("recolor failed");
        }
        return setEnabledBody();
      },
      ...(recordEnvironment
        ? {
            "environment.status": () => {
              calls.push("environment.status");
              return environmentStatusFixture({
                principal: { kind: "personal" },
              });
            },
            "environment.host.read": () => {
              calls.push("environment.host.read");
              return {
                hostId: HOST_ID,
                environment: {
                  environmentId: "separate-host-binding",
                  ownerKind: "user",
                  ownerId: "test-owner",
                  roomId: "test-room",
                  label: "Personal",
                },
                explicit: false,
                enrolledByUserId: null,
                canUnbind: false,
                sharingGeneration: null,
              };
            },
          }
        : {}),
    },
  });
  clientMock.current = client;
  registerSwitchMethods(input.offers, recordEnvironment);
  if (authService !== null) {
    authServiceForTest?.dispose();
    authServiceForTest = authService;
  }
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  queryClient.setQueryData(
    PROFILE_LIST_KEY,
    listBody(input.offers, input.before),
  );
  const selected = vi.fn<(profileId: string | null) => void>();
  let openManageDialog: (() => void) | null = null;
  const onManageReady = (openManage: (() => void) | null): void => {
    openManageDialog = openManage;
  };
  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <SwitchHarnessScene
          input={input}
          selected={selected}
          onManageReady={onManageReady}
        />
        {recordEnvironment ? (
          <RecordEnvironmentIdReadout client={client} />
        ) : null}
      </TooltipProvider>
    </QueryClientProvider>,
  );
  return {
    calls,
    selected,
    startRequests,
    setEnabledRequests,
    openManage: () => {
      if (openManageDialog === null)
        throw new Error("Manage dialog is not mounted");
      openManageDialog();
    },
  };
}

async function loginIntoSwitchDialog(): Promise<void> {
  fireEvent.click(screen.getByRole("button", { name: "Switch account" }));
  fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
}

describe("Switch account sign-in", () => {
  it("selects the new account and closes while preserving typed composer text", async () => {
    // Task drafts are kept per Traycer account: the person typing is signed in.
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-1", username: "user-1" },
    });
    const user = userEvent.setup();
    const chatId = "agent-composer-draft";
    const editorRef: { current: ComposerPromptEditorHandle | null } = {
      current: null,
    };
    const selectionRef: ComposerDraftSelectionRef = { current: null };
    const composer = (
      <ComposerDraftEditorHarness
        chatId={chatId}
        epicId="epic-composer-draft"
        hostId={HOST_ID}
        editorRef={editorRef}
        selectionRef={selectionRef}
        isActive={false}
        onReady={null}
      />
    );
    const harness = renderSwitchHarness({
      offers: true,
      entry: "manage",
      before: [account(SOURCE_ID, SOURCE_LABEL)],
      after: [
        account(SOURCE_ID, SOURCE_LABEL),
        account(DESTINATION_ID, DESTINATION_LABEL),
      ],
      outcome: { kind: "signed-in", profileId: DESTINATION_ID },
      composer,
      managedProfileInitiallyOpen: false,
    });

    await user.type(
      await screen.findByRole("textbox", { name: "test" }),
      "unsent composer text",
    );
    const observe = () =>
      observeComposerDraft(
        { epicId: "epic-composer-draft", chatId },
        editorRef,
        screen.getByTestId("composer-editor"),
      );
    const before = observe();
    expect(before.editorJSON).toBe(before.draftJSON);
    expect(before.visibleText).toBe("unsent composer text");

    act(() => harness.openManage());
    await screen.findByRole("dialog", { name: "Edit profile" });
    await loginIntoSwitchDialog();
    await waitFor(() => {
      expect(harness.selected).toHaveBeenCalledWith(DESTINATION_ID);
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(observe()).toEqual(before);
  });

  it("selects the newly named profile and closes after the color retry", async () => {
    const sharedEmail = "shared-profile@example.test";
    const source = {
      ...account(SOURCE_ID, SOURCE_LABEL),
      identity: { email: sharedEmail, tier: "Pro", accountUuid: null },
      aliases: ["source-record-alias"],
    };
    const destination = {
      ...account(DESTINATION_ID, DESTINATION_LABEL),
      identity: { email: sharedEmail, tier: "Team", accountUuid: null },
      aliases: ["destination-record-alias"],
      accentColor: PROVIDER_PROFILE_ACCENT_COLORS[1],
    };
    const pickedColor = PROVIDER_PROFILE_ACCENT_COLORS[2];
    const recordNameUrl = `http://localhost:5005/api/v3/environments/environment-profile-fixture/profile-records/${DESTINATION_ID}/name`;
    const auth = await createProfileRecordAuthFixture((request) => {
      if (request.url !== recordNameUrl) {
        return Promise.resolve(new Response(null, { status: 404 }));
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            profileId: DESTINATION_ID,
            harnessId: "claude",
            recordRevision: "18",
            name: SAVED_DESTINATION_LABEL,
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        ),
      );
    });
    const harness = renderSwitchHarnessForProfileRecord(
      {
        offers: true,
        entry: "manage",
        before: [source],
        after: [source, destination],
        outcome: { kind: "signed-in", profileId: DESTINATION_ID },
        composer: null,
        managedProfileInitiallyOpen: true,
      },
      auth.service,
      true,
    );

    await loginIntoSwitchDialog();
    expect(
      await screen.findByText(
        `${SOURCE_LABEL} already uses this email. Name this profile so you can tell them apart.`,
      ),
    ).toBeTruthy();
    expect(await screen.findByText("environment-profile-fixture")).toBeTruthy();
    const listReadsBeforeName = harness.calls.filter(
      (method) => method === "providers.list",
    ).length;
    fireEvent.change(screen.getByLabelText("Profile name"), {
      target: { value: SUBMITTED_DESTINATION_LABEL },
    });
    fireEvent.click(
      screen.getByRole("button", { name: `Use color ${pickedColor}` }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Save profile" }));

    expect(
      await screen.findByText(
        "The account was signed in, but the profile color could not be saved.",
      ),
    ).toBeTruthy();
    expect(auth.requests).toEqual([
      {
        url: recordNameUrl,
        method: "POST",
        body: JSON.stringify({
          harnessId: "claude",
          name: SUBMITTED_DESTINATION_LABEL,
        }),
      },
    ]);
    expect(
      harness.calls.filter((method) => method === "providers.list").length,
    ).toBeGreaterThan(listReadsBeforeName);
    expect(harness.setEnabledRequests).toHaveLength(1);
    expect(harness.setEnabledRequests[0]?.profileAction).toEqual({
      type: "recolor",
      profileId: DESTINATION_ID,
      accentColor: pickedColor,
      environmentProfileId: null,
    });

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => {
      expect(harness.selected).toHaveBeenCalledWith(DESTINATION_ID);
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(harness.setEnabledRequests).toHaveLength(2);
    expect(harness.setEnabledRequests[1]?.profileAction).toEqual({
      type: "recolor",
      profileId: DESTINATION_ID,
      accentColor: pickedColor,
      environmentProfileId: null,
    });

    expect(harness.calls).not.toContain("providers.renameProfile");
    expect(harness.calls).not.toContain("providers.answerProfileName");
  });

  it("selects an existing destination record instead of creating a third row", async () => {
    const source = account(SOURCE_ID, SOURCE_LABEL);
    const destination = account(DESTINATION_ID, DESTINATION_LABEL);
    const harness = renderSwitchHarness({
      offers: true,
      entry: "manage",
      before: [source, destination],
      after: [source, destination],
      outcome: { kind: "already-signed-in", profileId: DESTINATION_ID },
      composer: null,
      managedProfileInitiallyOpen: true,
    });

    await loginIntoSwitchDialog();
    expect(
      await screen.findByText(`Already signed in as ${DESTINATION_LABEL}`),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Use" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(harness.calls).not.toContain("providers.setEnabled");
    expect(harness.selected).toHaveBeenCalledWith(DESTINATION_ID);
  });

  it("finishes same-account sign-in with Already signed in and Done only", async () => {
    const source = account(SOURCE_ID, SOURCE_LABEL);
    renderSwitchHarness({
      offers: true,
      entry: "manage",
      before: [source],
      after: [source],
      outcome: { kind: "already-signed-in", profileId: SOURCE_ID },
      composer: null,
      managedProfileInitiallyOpen: true,
    });

    await loginIntoSwitchDialog();

    expect(
      await screen.findByText(`Already signed in as ${SOURCE_LABEL}`),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Use" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps Manage's legacy 10.11 profile-scoped sign-in when offersSignIns is absent", async () => {
    const source = account(SOURCE_ID, SOURCE_LABEL);
    const harness = renderSwitchHarness({
      offers: "absent",
      entry: "manage",
      before: [source],
      after: [source],
      outcome: null,
      composer: null,
      managedProfileInitiallyOpen: true,
    });

    expect(
      await screen.findByText(
        "Sign in with a different account for this profile.",
      ),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Switch account" }));

    expect(await screen.findByText("Authenticated profile")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
    expect(harness.startRequests).toHaveLength(1);
    expect(harness.startRequests[0]).toMatchObject({
      providerId: "claude-code",
      profileId: SOURCE_ID,
      createProfile: null,
      target: null,
    });
    expect(harness.calls).not.toContain("providers.setEnabled");
    expect(
      useProviderProfileAddFlowStore.getState().switchSourceProfileId,
    ).toBeNull();
    expect(useProviderProfileAddFlowStore.getState().harnessId).toBeNull();
    expect(useProviderProfileAddFlowStore.getState().hostId).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Done" }));

    expect(
      await screen.findByText(
        "Sign in with a different account for this profile.",
      ),
    ).toBeTruthy();
    expect(harness.selected).not.toHaveBeenCalled();
  });
});

afterAll(() => {
  vi.doUnmock("@/lib/host");
  vi.doUnmock("@/lib/host/runtime");
  vi.doUnmock("@/hooks/host/use-host-client-for-host-id");
  vi.doUnmock("@/hooks/host/use-addressable-host-id");
  vi.doUnmock("@/hooks/host/use-host-directory-list-query");
  vi.doUnmock("@/lib/links/open-link");
  vi.resetModules();
});

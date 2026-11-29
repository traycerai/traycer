import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { RenderResult } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { ReactNode } from "react";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  chatAccountWaitSchema,
  type ChatAccountWait,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  providersListResponseSchemaV1011Preimage,
  providersListResponseSchema,
  type ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import { createComposerToolbarStore } from "@/stores/composer/composer-toolbar-store";
import type { ComposerToolbarStore } from "@/stores/composer/composer-toolbar-store";
import { commitProfileSelection } from "@/stores/composer/commit-selection";
import { ProfileDropdown } from "@/components/providers/profile-dropdown";
import { providerDisplayName } from "@/lib/provider-ordering";
import { resolveProfilePin } from "@/components/providers/provider-profile-model";
import { AccountWaitSurface } from "../account-wait-card";
import { useChatAccountWait } from "../use-chat-account-wait";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
import {
  createLegacyChatSessionHarness,
  emitLegacySnapshot,
  emitTurnState,
} from "@/stores/chats/__tests__/chat-session-test-support";
import type { LegacyChatSessionHarness } from "@/stores/chats/__tests__/chat-session-test-support";
import { ComposerDraftEditorHarness } from "@/components/chat/composer/__tests__/composer-draft-test-support";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import type { ComposerDraftSelectionRef } from "@/components/chat/composer/__tests__/composer-draft-test-support";
import { observeComposerDraft } from "@/components/chat/composer/__tests__/composer-draft-observation";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import {
  pinProfile,
  providerState,
} from "@/components/providers/__tests__/profile-pin-fixtures";

const mockState = vi.hoisted(() => ({
  sessions: new Map<string, ChatSessionStoreHandle>(),
  openSettings: vi.fn(),
}));

vi.mock("@/lib/registries/chat-session-registry", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/lib/registries/chat-session-registry")
    >();
  return {
    ...actual,
    useExistingChatSessionHandle: () =>
      mockState.sessions.get("active") ?? null,
  };
});

vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: () => mockLocalHostEntry,
}));

vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({ openSettings: mockState.openSettings }),
}));

vi.mock("@/components/chat/composer/chat-composer-banner-portal", () => ({
  ChatComposerBannerPortal: (props: {
    readonly children: ReactNode;
  }): ReactNode => props.children,
}));

vi.mock("@/lib/layout-overrides", () => ({
  useReadingWidthStyle: () => ({ className: "", maxWidth: undefined }),
}));

vi.mock("@/components/ui/dropdown-menu", async () =>
  (
    await import("@/components/providers/__tests__/profile-dropdown-menu-mock")
  ).profileDropdownMenuMock(),
);

const HOST_ID = mockLocalHostEntry.hostId;
const PROFILE_A = pinProfile({
  profileId: "profile-a",
  label: "Source profile",
  kind: "managed",
  enabled: true,
  authStatus: "authenticated",
  aliases: [],
  personNotice: "needs-sign-in",
  terminalOnThisComputer: false,
  otherNames: [],
});
const PROFILE_B = pinProfile({
  profileId: "profile-b",
  label: "Destination profile",
  kind: "managed",
  enabled: true,
  authStatus: "authenticated",
  aliases: [],
  personNotice: null,
  terminalOnThisComputer: false,
  otherNames: [],
});
const SOURCE_WAIT: ChatAccountWait = chatAccountWaitSchema.parse({
  reason: "needs-sign-in",
  source: { providerId: "claude-code", profileId: PROFILE_A.profileId },
});
const WAIT_WITHOUT_SOURCE: ChatAccountWait = chatAccountWaitSchema.parse({
  reason: "needs-sign-in",
  source: null,
});
const WAIT_SESSION_IDENTITY = {
  epicId: "epic-test",
  chatId: "chat-test",
  hostId: HOST_ID,
  snapshotHostId: HOST_ID,
  userId: "owner-wait-test",
};
let waitSessionHarness: LegacyChatSessionHarness | null = null;

function providersList(
  offersSignIns: boolean | undefined,
): ProvidersListResponse {
  const providers = [
    providerState({
      providerId: "claude-code",
      authStatus: "authenticated",
      profiles: [PROFILE_A, PROFILE_B],
    }),
  ];
  return providersListResponseSchema.parse({
    providers,
    native: null,
    removedProfiles: [],
    ...(offersSignIns === undefined ? {} : { offersSignIns }),
  });
}

function toolbarStore(): ComposerToolbarStore {
  return createComposerToolbarStore({
    purpose: "run",
    reasoningFallback: "model-default",
    seedKey: "account-wait-test",
    values: {
      ultracode: false,
      permission: "supervised",
      selection: {
        harnessId: "claude",
        modelSlug: "claude-sonnet-4",
        profileId: PROFILE_A.profileId,
      },
      reasoning: "high",
      serviceTier: "",
    },
    onSettingsChange: () => undefined,
    tuiOnly: false,
    chatLineCarriesAutoMode: null,
    ultracodeCarried: false,
    hostId: HOST_ID,
  });
}

function ExistingProfilePicker(props: {
  readonly list: ProvidersListResponse;
  readonly toolbar: ComposerToolbarStore;
}): ReactNode {
  const provider = props.list.providers.find(
    (row) => row.providerId === "claude-code",
  );
  if (provider === undefined) return null;
  const profiles = provider.profiles;
  return (
    <ProfileDropdown
      providerLabel={providerDisplayName(provider.providerId)}
      profiles={profiles}
      pin={resolveProfilePin(
        profiles,
        [],
        props.toolbar.getState().selection.profileId,
      )}
      onSelectProfile={(profileId) =>
        commitProfileSelection(props.toolbar, profileId)
      }
      onCreateProfile={null}
      createProfileDisabled={false}
      createProfileDisabledReason={undefined}
      shortcutHintForIndex={() => null}
      profileEnablementPending={null}
      contentContainer={null}
      onCloseAutoFocus={null}
      usagePresentation={null}
      eligibilityControls={null}
      admissionByProfileId={null}
      showTerminalBadge
      terminalComputerName={null}
    />
  );
}

function WaitScene(props: {
  readonly list: ProvidersListResponse;
  readonly children: ReactNode;
  readonly toolbar: ComposerToolbarStore;
}): ReactNode {
  const wait = useChatAccountWait({
    fallbackCardVisible: false,
    providersList: props.list,
    epicId: "epic-test",
    chatId: "chat-test",
    hostId: HOST_ID,
  });
  return (
    <AccountWaitSurface
      epicId="epic-test"
      chatId="chat-test"
      providersList={props.list}
      wait={wait}
      hostId={HOST_ID}
      toolbarStore={props.toolbar}
      canAct
    >
      {props.children}
    </AccountWaitSurface>
  );
}

function renderWithClient(
  node: ReactNode,
  queryClient: QueryClient,
): RenderResult {
  return render(
    <QueryClientProvider client={queryClient}>{node}</QueryClientProvider>,
  );
}

beforeEach(() => {
  mockState.sessions.clear();
  waitSessionHarness = createLegacyChatSessionHarness(WAIT_SESSION_IDENTITY);
  mockState.sessions.set("active", waitSessionHarness.handle);
  emitLegacySnapshot(waitSessionHarness.callbacks(), WAIT_SESSION_IDENTITY, {
    pendingFallback: undefined,
    pendingReturn: undefined,
    accountWait: SOURCE_WAIT,
  });
  mockState.openSettings.mockClear();
});

afterEach(() => {
  cleanup();
  waitSessionHarness?.handle.dispose();
  waitSessionHarness = null;
  mockState.sessions.clear();
  useComposerDraftStore.setState({ drafts: {} });
});

afterAll(() => {
  vi.doUnmock("@/lib/registries/chat-session-registry");
  vi.doUnmock("@/hooks/host/use-host-directory-entry");
  vi.doUnmock("@/stores/tabs/use-system-tab-modal");
  vi.doUnmock("@/components/chat/composer/chat-composer-banner-portal");
  vi.doUnmock("@/lib/layout-overrides");
  vi.doUnmock("@/components/ui/dropdown-menu");
});

describe("account wait choices", () => {
  it.each(["released", "continued"] as const)(
    "preserves typed unsent composer text through account wait and %s",
    async (outcome) => {
      const session = waitSessionHarness;
      if (session === null) throw new Error("Expected chat session");
      const user = userEvent.setup();
      const editorRef: { current: ComposerPromptEditorHandle | null } = {
        current: null,
      };
      const selectionRef: ComposerDraftSelectionRef = { current: null };
      const toolbar = toolbarStore();
      emitLegacySnapshot(session.callbacks(), WAIT_SESSION_IDENTITY, {
        pendingFallback: undefined,
        pendingReturn: undefined,
        accountWait: null,
      });
      renderWithClient(
        <>
          <WaitScene list={providersList(true)} toolbar={toolbar}>
            {null}
          </WaitScene>
          <ComposerDraftEditorHarness
            chatId={WAIT_SESSION_IDENTITY.chatId}
            epicId={WAIT_SESSION_IDENTITY.epicId}
            hostId={WAIT_SESSION_IDENTITY.hostId}
            editorRef={editorRef}
            selectionRef={selectionRef}
          />
        </>,
        new QueryClient(),
      );

      await user.type(
        await screen.findByRole("textbox", { name: "test" }),
        "unsent account wait line",
      );
      const observe = () =>
        observeComposerDraft(
          WAIT_SESSION_IDENTITY.chatId,
          editorRef,
          screen.getByTestId("composer-editor"),
        );
      const before = observe();
      expect(before.editorJSON).toBe(before.draftJSON);
      expect(before.visibleText).toBe("unsent account wait line");

      act(() =>
        emitLegacySnapshot(session.callbacks(), WAIT_SESSION_IDENTITY, {
          pendingFallback: undefined,
          pendingReturn: undefined,
          accountWait: SOURCE_WAIT,
        }),
      );
      await screen.findByRole("button", { name: "Sign in again" });
      const during = observe();
      expect(during).toEqual(before);

      act(() => {
        if (outcome === "released") {
          emitLegacySnapshot(session.callbacks(), WAIT_SESSION_IDENTITY, {
            pendingFallback: undefined,
            pendingReturn: undefined,
            accountWait: null,
          });
        } else {
          emitTurnState(session.callbacks(), WAIT_SESSION_IDENTITY, {
            pendingFallback: undefined,
            pendingReturn: undefined,
            accountWait: null,
          });
        }
      });
      await waitFor(() =>
        expect(
          screen.queryByRole("button", { name: "Sign in again" }),
        ).toBeNull(),
      );
      const after = observe();
      expect(after).toEqual(before);
    },
  );

  it.each([
    ["older list without offersSignIns", "absent"],
    ["list with offersSignIns false", "false"],
  ])(
    "preserves and configures through the existing picker for %s",
    async (_title, offerState) => {
      const user = userEvent.setup();
      const modern = providersList(true);
      const list =
        offerState === "absent"
          ? providersListResponseSchemaV1011Preimage.parse({
              ...modern,
              offersSignIns: true,
            })
          : providersList(false);
      const queryClient = new QueryClient();
      const toolbar = toolbarStore();
      renderWithClient(
        <WaitScene list={list} toolbar={toolbar}>
          <ExistingProfilePicker list={list} toolbar={toolbar} />
        </WaitScene>,
        queryClient,
      );

      expect(
        screen.getByRole("menuitem", { name: /Destination profile/ }),
      ).not.toBeNull();
      expect(
        screen.queryByRole("button", { name: "Sign in again" }),
      ).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Use another profile" }),
      ).toBeNull();
      expect(mockState.openSettings).not.toHaveBeenCalled();
      await user.click(
        screen.getByRole("menuitem", { name: /Destination profile/ }),
      );
      expect(toolbar.getState().selection.profileId).toBe(PROFILE_B.profileId);
      expect(mockState.openSettings).not.toHaveBeenCalled();
    },
  );

  it("offers only Use another profile when the wait has no named source", async () => {
    const user = userEvent.setup();
    const toolbar = toolbarStore();
    renderWithClient(
      <AccountWaitSurface
        epicId="epic-test"
        chatId="chat-test"
        providersList={providersList(true)}
        wait={WAIT_WITHOUT_SOURCE}
        hostId={HOST_ID}
        toolbarStore={toolbar}
        canAct
      >
        {null}
      </AccountWaitSurface>,
      new QueryClient(),
    );

    expect(
      screen.getByRole("button", { name: "Use another profile" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Sign in again" })).toBeNull();
    await user.click(
      screen.getByRole("menuitem", { name: /Destination profile/ }),
    );
    expect(toolbar.getState().selection.profileId).toBe(PROFILE_B.profileId);
  });

  it("opens provider settings to sign in again when the named profile needs it", () => {
    const toolbar = toolbarStore();
    renderWithClient(
      <AccountWaitSurface
        epicId="epic-test"
        chatId="chat-test"
        providersList={providersList(true)}
        wait={SOURCE_WAIT}
        hostId={HOST_ID}
        toolbarStore={toolbar}
        canAct
      >
        {null}
      </AccountWaitSurface>,
      new QueryClient(),
    );

    fireEvent.click(screen.getByRole("button", { name: "Sign in again" }));
    expect(mockState.openSettings).toHaveBeenCalledWith(
      expect.objectContaining({ section: "providers" }),
    );
  });

  it("says a waiting profile pauses the agent, on which computer, and what releases it", () => {
    renderWithClient(
      <AccountWaitSurface
        epicId="epic-test"
        chatId="chat-test"
        providersList={providersList(true)}
        wait={{ ...SOURCE_WAIT, reason: "waiting-for-traycer" }}
        hostId={HOST_ID}
        toolbarStore={toolbarStore()}
        canAct
      >
        {null}
      </AccountWaitSurface>,
      new QueryClient(),
    );

    expect(
      screen.getByText(
        `Paused: "Source profile" isn't ready on ${mockLocalHostEntry.label}`,
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Messages are held until it is, or until you pick another profile.",
      ),
    ).toBeTruthy();
  });
});

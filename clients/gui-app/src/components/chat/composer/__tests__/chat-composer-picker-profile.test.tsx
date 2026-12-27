import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { NO_PROVIDER_FALLBACK } from "@/components/chat/fallback/fallback-state";
import { ChatComposer } from "../chat-composer";
import { MISSING_PROFILE_MESSAGE } from "@traycer-clients/shared/host-transport/profile-lifecycle-rejection";
import type { ProviderReauthReason } from "../use-provider-reauth-gate";

/**
 * The selected toolbar profile reaches the picker hooks THROUGH `ChatComposer`.
 *
 * `useComposerPickerItems` is where the slash popup and the eager known-name
 * map both read their catalog, so a composer that dropped the profile (or kept
 * the previous one) at that call would fetch the wrong account's commands while
 * every hook below it stayed correct. The catalog-hook tests cannot see that
 * call: they pass `profileId` themselves. This mounts the real `ChatComposerImpl`
 * - its own `useStore(toolbarStore, ...)` reads and its own
 * `useComposerPickerItems({...})` call - over a real reactive toolbar store, and
 * records what that call received.
 *
 * Stand-ins, all unrelated to the profile path: the picker hook (it is the
 * capture point), the host/tab/epic/draft/gate hooks and every child surface.
 */

const captured = vi.hoisted(() => ({
  reason: null as ProviderReauthReason | null,
  publishRouting: (_routing: "policy" | "hold" | null): void => undefined,
  policyEnabled: null as boolean | null,
  sent: vi.fn(),
  calls: [] as Array<{
    readonly harnessId: string;
    readonly profileId: string | null;
    readonly isActive: boolean;
  }>,
  agentSkills: undefined as object | null | undefined,
  toolbarStore: null as {
    readonly getState: () => {
      readonly setSelection: (next: {
        readonly harnessId: "claude";
        readonly modelSlug: string;
        readonly profileId: string | null;
      }) => void;
    };
  } | null,
}));

// A resting sandbox's chat can be refused at Send; nothing here is one.
vi.mock("@/hooks/sandboxes/use-sandbox-agent-gate", () => ({
  useRestingSandboxAgentGate: () => ({
    blocked: false,
    hint: null,
    notice: null,
  }),
}));

vi.mock("../picker/use-composer-picker-items", () => ({
  useComposerPickerItems: (params: {
    readonly harnessId: string;
    readonly profileId: string | null;
    readonly isActive: boolean;
    readonly agentSkills: object | null;
  }) => {
    captured.agentSkills = params.agentSkills;
    captured.calls.push({
      harnessId: params.harnessId,
      profileId: params.profileId,
      isActive: params.isActive,
    });
  },
}));

vi.mock("@/components/home/hooks/use-composer-toolbar-store", async () => {
  const { createComposerToolbarStore } =
    await import("@/stores/composer/composer-toolbar-store");
  const store = createComposerToolbarStore({
    purpose: "run",
    reasoningFallback: "model-default",
    seedKey: "default",
    values: {
      ultracode: false,
      permission: "supervised",
      selection: {
        harnessId: "claude",
        modelSlug: "claude-sonnet",
        profileId: "profile-a",
      },
      reasoning: "medium",
      serviceTier: "",
    },
    onSettingsChange: null,
    chatLineCarriesAutoMode: null,
    ultracodeCarried: false,
    hostId: null,
  });
  captured.toolbarStore = store;
  return { useComposerToolbarStore: () => store };
});

vi.mock("@/lib/layout-overrides", () => ({
  useReadingWidthStyle: () => ({ className: "", maxWidth: "100%" }),
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({ fileDrops: {} }),
  useRunnerHostOrNull: () => null,
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));
vi.mock(
  import("@/components/epic-canvas/hooks/use-tab-host-id"),
  async (importOriginal) => ({
    ...(await importOriginal()),
    useTabHostId: () => "host-1",
  }),
);
// One array for the file's life, as the real hook memoizes its answer.
const mentionRoots = vi.hoisted(() => ["/repo"]);
vi.mock("@/hooks/composer/use-workspace-mention-roots", () => ({
  useWorkspaceMentionRoots: () => mentionRoots,
}));
vi.mock("@/lib/attachments/use-attachment-blob-src", () => ({}));
vi.mock("@/components/epic-canvas/canvas/tab-body-selected-context", () => ({
  useTabBodySelected: () => true,
}));
vi.mock("@/hooks/use-epic-store", () => ({
  useMaybeEpicStore: () => null,
}));
vi.mock("@/lib/epic-selectors", () => ({
  useRegisteredEpicTitle: () => null,
}));
vi.mock("@/lib/composer/workspace-composer-availability", () => ({
  workspaceComposerCanStart: () => true,
}));
vi.mock("../use-chat-composer-draft", () => ({
  useChatComposerDraft: () => ({
    initialContent: null,
    initialSelection: null,
    draftHasText: captured.reason !== null,
    draftHasImages: false,
    draftHasFiles: false,
    draftHasPendingFile: false,
    handleDocumentChange: () => undefined,
    handleSelectionChange: () => undefined,
  }),
}));
vi.mock("@/hooks/drafts/use-chat-composer-draft-authority", () => ({
  useChatComposerDraftAuthority: () => ({ noteEdit: () => undefined }),
}));
vi.mock("@/hooks/composer/use-composer-dictation", () => ({
  useComposerDictation: () => ({
    dictationControl: null,
    dictationPreparing: false,
  }),
}));
vi.mock("@/hooks/composer/use-composer-paste", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/composer/use-composer-paste")
  >()),
  isAttachmentIngestPending: () => false,
  useComposerHashPaste: () => ({
    onPaste: () => undefined,
    onDrop: () => undefined,
    onDragOver: () => undefined,
    onDragEnter: () => undefined,
    onDragLeave: () => undefined,
    attachImageFiles: () => undefined,
    attachFiles: () => undefined,
    resumeFileUpload: null,
    dragOverlayVariant: null,
    isIngestingImages: false,
    isResolvingFilePaths: false,
    isAttachingFiles: false,
    runPendingImageJob: () => undefined,
  }),
}));
vi.mock("@/hooks/composer/use-composer-pending-image-ingest", () => ({
  useComposerPendingImageIngest: () => ({
    ingestPastedComposerImages: () => undefined,
    reingestPendingImages: () => undefined,
    noteContentImages: () => undefined,
  }),
}));
vi.mock("../use-composer-reingest-on-replacement", () => ({
  useComposerReingestOnReplacement: () => undefined,
}));
vi.mock("../use-provider-reauth-gate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../use-provider-reauth-gate")>()),
  useProviderReauthGate: () => ({
    signedOut: captured.reason !== null,
    providerId: "claude-code",
    reason: captured.reason,
    state: null,
    profileId: "profile-a",
    profileLabel: "Work",
  }),
}));
vi.mock("@/hooks/providers/use-fallback-policy-query", () => ({
  useFallbackPolicyForClient: () => ({
    data:
      captured.policyEnabled === null
        ? undefined
        : { policy: { enabled: captured.policyEnabled } },
  }),
}));
vi.mock("@/lib/registries/chat-session-registry", async (importOriginal) => {
  const { createStore } = await import("zustand");
  const store = createStore<{
    chat: { routing: "policy" | "hold" } | null;
  }>(() => ({ chat: null }));
  captured.publishRouting = (routing) => {
    store.setState({ chat: routing === null ? null : { routing } });
  };
  const handle = { store };
  return {
    ...(await importOriginal<
      typeof import("@/lib/registries/chat-session-registry")
    >()),
    useExistingChatSessionHandle: () => handle,
  };
});
vi.mock("../use-profile-eligibility-gate", () => ({
  useProfileEligibilityGate: () => ({
    disabled: false,
    profileLabel: null,
    enablePending: false,
    enableProfile: () => undefined,
  }),
}));
vi.mock("@/hooks/providers/use-provider-pack-gate", () => ({
  useProviderPackGateForClient: () => ({
    blocked: false,
    hint: null,
    preparing: null,
  }),
}));
vi.mock("../use-profile-rate-limit-switch-prompt", () => ({
  useProfileRateLimitSwitchPrompt: () => ({
    kind: "hidden",
    dismiss: () => undefined,
  }),
}));
vi.mock(
  "@/components/chat/fallback/use-settled-routing-card-offers-switch",
  () => ({
    useComposerRateLimitAdvisory: () => null,
  }),
);
vi.mock("@/hooks/providers/use-refresh-providers-list-on-turn", () => ({
  useRefreshProvidersListOnTurn: () => undefined,
}));
vi.mock("../use-task-profile-rate-limit-switch", () => ({
  useTaskProfileRateLimitSwitch: () => ({
    affectedChatCount: 0,
    switchOtherTaskChats: () => undefined,
  }),
}));
vi.mock("../use-chat-composer-submit", async () => {
  const { IDLE_HANDOVER } =
    await import("./chat-composer-submit-mock-fixtures");
  return {
    useChatComposerSubmit: ({
      sendDisabled,
    }: {
      readonly sendDisabled: boolean;
    }) => ({
      handover: IDLE_HANDOVER,
      submitDraft: () => {
        if (!sendDisabled) captured.sent();
      },
      steerConflict: {
        open: false,
        onOpenChange: () => undefined,
        onRestart: () => undefined,
        changed: null,
      },
      annotationPreparationPending: false,
    }),
  };
});

vi.mock("@/components/chat/fallback/chat-composer-fallback-banners", () => ({
  ChatComposerFallbackBanners: () => null,
}));
vi.mock("../chat-composer-banner-portal", () => ({
  ChatComposerBannerPortal: () => null,
}));
vi.mock("../profile-rate-limit-switch-banner", () => ({
  ProfileRateLimitSwitchBanner: () => null,
}));
vi.mock("../profile-disabled-banner", () => ({
  ProfileDisabledBanner: () => null,
}));
vi.mock("../provider-reauth-banner", () => ({
  ProviderReauthBanner: () => null,
}));
vi.mock("@/components/onboarding/first-task-guide", () => ({
  FirstTaskChatGuide: () => null,
}));
vi.mock("../composer-attachment-drop-zone", () => ({
  ComposerAttachmentDropZone: ({
    children,
  }: {
    readonly children: ReactNode;
  }) => children,
}));
vi.mock("@/components/home/composer/composer-shell", () => ({
  ComposerShell: ({ toolbar }: { readonly toolbar: ReactNode }) => toolbar,
}));
vi.mock("@/components/home/composer/composer-workspace-mode-row", () => ({
  ComposerWorkspaceRow: () => null,
}));
vi.mock("../chat-composer-attachments-strip", () => ({
  ChatComposerAttachmentsStrip: () => null,
}));
vi.mock("../chat-composer-editor-slot", () => ({
  ChatComposerEditorSlot: () => null,
}));
vi.mock("../chat-composer-toolbar-slot", () => ({
  ChatComposerToolbarSlot: ({
    canSubmit,
    onSubmit,
    composerDisabledHint,
  }: {
    readonly canSubmit: boolean;
    readonly onSubmit: () => void;
    readonly composerDisabledHint: string | null;
  }) => (
    <>
      <button type="button" onClick={onSubmit} disabled={!canSubmit}>
        Send
      </button>
      <span data-testid="send-hint">{composerDisabledHint}</span>
    </>
  ),
}));
vi.mock("@/components/chat/segments/steer-settings-conflict-dialog", () => ({
  SteerSettingsConflictDialog: () => null,
}));

afterEach(() => {
  cleanup();
  captured.calls = [];
  captured.reason = null;
  captured.publishRouting(null);
  captured.policyEnabled = null;
  captured.sent.mockClear();
});

function composerElement(
  queryClient: QueryClient,
  sendDisabledHint: string | null,
): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      <ChatComposer
        taskId="chat-1"
        isActive
        sendDisabled={sendDisabledHint !== null}
        sendDisabledHint={sendDisabledHint}
        sendDisabledNotice="toast"
        mentionRoots={["/repo"]}
        runWorkingDirectory={null}
        fallbackToGlobalMentionRoots={false}
        currentEpicId="epic-1"
        viewTabId={null}
        settingsSeed={null}
        fallbackSettingsSeed={null}
        providerFallback={NO_PROVIDER_FALLBACK}
        onSubmitMessage={null}
        onSideChat={null}
        onSettingsChange={null}
        activeTurnStatus={null}
        steerCapable={false}
        steerProtocolSupported={false}
        autoPermissionModeProtocolSupported={null}
        ultracodeProtocolSupported={false}
        supplyFiles={() => null}
        getDraftBlobBridgeSupported={() => false}
        getActiveTurnForSteer={() => null}
        editingQueueItemId={null}
        onCancelQueueEdit={null}
        hasPendingApprovals={false}
        stopDisabled={false}
        onStopTurn={null}
        workspaceControls={null}
        workspaceAvailability={{ status: "ready", disabledHint: null }}
        topSpacing="normal"
        topSlot={null}
        restingSandbox={null}
      />
    </QueryClientProvider>
  );
}

function mountComposer() {
  return render(composerElement(new QueryClient(), null));
}

describe("ChatComposer forwards the selected toolbar profile to useComposerPickerItems", () => {
  it("passes profile-a on every render, then profile-b after the toolbar selection changes, with harness and activity unchanged", () => {
    mountComposer();

    expect(captured.calls.length).toBeGreaterThan(0);
    expect(
      captured.calls.every(
        (call) =>
          call.profileId === "profile-a" &&
          call.harnessId === "claude" &&
          call.isActive,
      ),
    ).toBe(true);

    act(() => {
      captured.toolbarStore?.getState().setSelection({
        harnessId: "claude",
        modelSlug: "claude-sonnet",
        profileId: "profile-b",
      });
    });

    expect(captured.calls.at(-1)).toEqual({
      harnessId: "claude",
      profileId: "profile-b",
      isActive: true,
    });
  });
});

describe("ChatComposer names its chat to useComposerPickerItems", () => {
  it("asks for the skills of the existing chat it writes to", () => {
    mountComposer();

    expect(captured.agentSkills).toEqual({
      epicId: "epic-1",
      chat: { kind: "existing", chatId: "chat-1" },
    });
  });
});

describe("ChatComposer redraws apart from its picker", () => {
  it("does not run the picker hook for a redraw that changes nothing it reads", () => {
    const queryClient = new QueryClient();
    const view = render(composerElement(queryClient, null));
    const mounted = captured.calls.length;

    view.rerender(composerElement(queryClient, "Waiting for the computer"));

    // The composer did redraw.
    expect(screen.getByTestId("send-hint").textContent).toBe(
      "Waiting for the computer",
    );
    expect(captured.calls).toHaveLength(mounted);
  });
});

describe("ChatComposer signed-out send", () => {
  it("dispatches a signed-out send with a cold policy cache", () => {
    captured.reason = "profile_unauthenticated";
    captured.publishRouting("policy");
    mountComposer();
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(captured.sent).toHaveBeenCalledTimes(1);
  });

  it("dispatches before and after a held chat's routing projection arrives", () => {
    captured.reason = "profile_unauthenticated";
    captured.policyEnabled = true;
    mountComposer();
    const send = screen.getByRole("button", { name: "Send" });
    fireEvent.click(send);
    expect(captured.sent).toHaveBeenCalledTimes(1);

    act(() => captured.publishRouting("hold"));
    fireEvent.click(send);
    expect(captured.sent).toHaveBeenCalledTimes(2);
  });

  it("keeps a missing profile from dispatching", () => {
    captured.reason = "profile_missing";
    mountComposer();
    const send = screen.getByRole("button", { name: "Send" });
    fireEvent.click(send);
    expect(captured.sent).not.toHaveBeenCalled();
  });

  it("names a removed profile on the refused Send, never a sign-in", () => {
    captured.reason = "profile_missing";
    mountComposer();
    expect(screen.getByTestId("send-hint").textContent).toBe(
      MISSING_PROFILE_MESSAGE,
    );
  });
});

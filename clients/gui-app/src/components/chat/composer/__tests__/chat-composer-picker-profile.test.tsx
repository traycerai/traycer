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
import { ChatComposer, type ChatComposerProps } from "../chat-composer";
import type { UseComposerPickerItemsParams } from "../picker/use-composer-picker-items";
import type { ComposerPickerStore } from "../picker/composer-picker-store";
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
 * The real picker hook and slash-command transformation run against a stable
 * loaded catalog result. The remaining stand-ins are unrelated host/tab/epic/
 * draft/gate hooks and child surfaces.
 */

const captured = vi.hoisted(() => ({
  reason: null as ProviderReauthReason | null,
  publishRouting: (_routing: "policy" | "hold" | null): void => undefined,
  policyEnabled: null as boolean | null,
  sent: vi.fn(),
  pickerStore: null as ComposerPickerStore | null,
  commandsQuery: {
    data: {
      harnessId: "claude",
      commands: [
        {
          harnessId: "claude",
          name: "plan",
          description: "Plan something",
          argumentHint: null,
          kind: "slash-command",
          metadata: {},
        },
      ],
    },
    isPending: false,
    isFetching: false,
    error: null,
    refetch: () => Promise.resolve(undefined),
  },
  calls: [] as Array<{
    readonly harnessId: string;
    readonly profileId: string | null;
    readonly isActive: boolean;
  }>,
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

// A chat composer on a sandbox host, or on a resting sandbox's chat, refuses
// an unrunnable agent at Send; nothing in this suite sits on either.
vi.mock("@/hooks/sandboxes/use-sandbox-agent-gate", () => ({
  useSandboxAgentGate: () => ({ blocked: false, hint: null, notice: null }),
  useRestingSandboxAgentGate: () => ({
    blocked: false,
    hint: null,
    notice: null,
  }),
}));

vi.mock("../picker/use-mention-items", () => ({
  useMentionItems: () => undefined,
}));

vi.mock(
  "@/hooks/harnesses/use-gui-harness-catalog",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/harnesses/use-gui-harness-catalog")
    >()),
    useGuiHarnessCommandsQuery: () => captured.commandsQuery,
  }),
);

vi.mock("../picker/use-composer-picker-items", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../picker/use-composer-picker-items")
    >();
  return {
    ...actual,
    useComposerPickerItems: (params: UseComposerPickerItemsParams) => {
      captured.pickerStore = params.pickerStore;
      captured.calls.push({
        harnessId: params.harnessId,
        profileId: params.profileId,
        isActive: params.isActive,
      });
      actual.useComposerPickerItems(params);
    },
  };
});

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
vi.mock("@/hooks/composer/use-workspace-mention-roots", () => ({
  useWorkspaceMentionRoots: () => ["/repo"],
}));
vi.mock("@/lib/attachments/use-attachment-blob-src", () => ({
  useEpicAttachmentBytesPresence: () => null,
}));
vi.mock("@/components/epic-tabs/pane-visibility-context", () => ({
  usePaneFocused: () => true,
}));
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
vi.mock("../use-chat-composer-submit", () => ({
  useChatComposerSubmit: ({
    sendDisabled,
  }: {
    readonly sendDisabled: boolean;
  }) => ({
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
}));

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
  captured.pickerStore = null;
  captured.sent.mockClear();
});

function composerTree(
  queryClient: QueryClient,
  onSideChat: ChatComposerProps["onSideChat"],
) {
  return (
    <QueryClientProvider client={queryClient}>
      <ChatComposer
        taskId="chat-1"
        isActive
        sendDisabled={false}
        sendDisabledHint={null}
        mentionRoots={["/repo"]}
        runWorkingDirectory={null}
        fallbackToGlobalMentionRoots={false}
        currentEpicId="epic-1"
        viewTabId={null}
        settingsSeed={null}
        fallbackSettingsSeed={null}
        providerFallback={NO_PROVIDER_FALLBACK}
        onSubmitMessage={null}
        onSideChat={onSideChat}
        onSettingsChange={null}
        activeTurnStatus={null}
        steerCapable={false}
        steerProtocolSupported={false}
        autoPermissionModeProtocolSupported={null}
        ultracodeProtocolSupported={false}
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
  return render(composerTree(new QueryClient(), null));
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

  it("keeps the loaded command map stable across side-chat callback changes while updating availability", () => {
    const client = new QueryClient();
    const view = render(composerTree(client, () => true));
    const pickerStore = captured.pickerStore;
    if (pickerStore === null) {
      throw new Error("expected the composer picker store");
    }

    const loadedCommands = pickerStore.getState().knownSlashCommands;
    expect(Array.from(loadedCommands?.keys() ?? [])).toEqual([
      "btw",
      "plan",
      "side",
    ]);

    view.rerender(composerTree(client, () => false));
    expect(pickerStore.getState().knownSlashCommands).toBe(loadedCommands);

    view.rerender(composerTree(client, null));
    expect(
      Array.from(pickerStore.getState().knownSlashCommands?.keys() ?? []),
    ).toEqual(["plan"]);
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

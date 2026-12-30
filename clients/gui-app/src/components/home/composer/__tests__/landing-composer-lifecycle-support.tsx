/** Shared editor, host and storage boundaries for the landing composer tests. */
import {
  cleanup,
  render as renderComponent,
  screen,
  waitFor,
  type RenderResult,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { createStore } from "zustand/vanilla";
import type { ModelOption } from "@/components/home/data/landing-options";
import type { ComponentProps, ReactElement } from "react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { pngBytesOfSize } from "@/lib/composer/__tests__/composer-image-preparation-fixtures";
import {
  deleteImageBytesUnchecked,
  imageHashKeys,
  releaseSession,
} from "@/lib/composer/landing-image-store";
import { resetLandingImageBudgetReservationsForTesting } from "@/lib/composer/landing-image-budget";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import {
  setLandingDraftDesktopProjectionBridge,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import type { FileAttachmentUploadClient } from "@/lib/composer/file-attachment-upload";
import type { LandingPlacementRefusal } from "@/components/home/hooks/use-landing-composer-actions";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import * as idb from "idb-keyval";
import { localEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";

interface DictationMock {
  state: "idle" | "requesting" | "recording" | "transcribing";
  /** A speech session can still deliver a transcript, whatever the state. */
  sessionOpen: boolean;
  /** Use the real dictation hook, over faked speech and audio boundaries. */
  real: boolean;
  listeners: Set<() => void>;
}

const mocks = vi.hoisted(() => ({
  reportableErrorToast: vi.fn(),
  toast: vi.fn(),
  scheduleLandingImageReconcile: vi.fn(() => undefined),
  actualScheduleLandingImageReconcile: null as null | (() => void),
  actualReconcile: null as null | (() => Promise<void>),
  rewriteResults: [] as boolean[],
  capturedHandle: {
    current: null as ComposerPromptEditorHandle | null,
  },
  projectHostDraftFocus:
    vi.fn<(before: Element | null, after: Element | null) => void>(),
  deferEditorReady: false,
  deferredEditorReady: null as (() => void) | null,
  /** What the renderer's file drop host resolves a dropped file to. */
  resolveDroppedFilePaths: vi.fn<
    (files: ReadonlyArray<File>) => Promise<string[]>
  >(() => Promise.resolve([])),
  /** What native clipboard file-path probing returns. */
  readNativeClipboardFilePaths: vi.fn<() => Promise<string[]>>(() =>
    Promise.resolve([]),
  ),
  /** When true, placement follows `useSelectionAuthorityStore.effectiveHostId`. */
  followEffectivePlacement: false,
  /** This renderer's own host id, which the placement host is compared with. */
  localHostId: null as string | null,
  /** The placement host's client; `null` leaves the composer with nowhere to upload. */
  placementClient: null as FileAttachmentUploadClient | null,
  /** The landing send the composer hands to its actions. */
  submit: vi.fn<
    (args: {
      readonly editor: ComposerPromptEditorHandle;
    }) => LandingPlacementRefusal | null
  >(() => null),
  /** The computers the composer lists; filled before the mount. */
  hosts: [] as HostScopeOption[],
  /** The `drafts.putBlob` request the placement client received. */
  putBlob: vi.fn<FileAttachmentUploadClient["requestWithOptions"]>(),
  /** The image the toolbar's attach-image button hands over, as the picker does. */
  pickedImage: {
    current: new File([new Uint8Array([1])], "picked.png", {
      type: "image/png",
    }),
  },
  /** The directory row of the computer a test names; `null` for no directory. */
  computer: { row: null as HostDirectoryEntry | null },
  /** The dictation state every mounted composer reads. */
  dictation: ((): DictationMock => ({
    state: "idle",
    sessionOpen: false,
    real: false,
    listeners: new Set<() => void>(),
  }))(),
}));

vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { hostOptionsFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  const options = hostOptionsFixture({ hosts: mocks.hosts });
  return { useHostOptions: () => options };
});
vi.mock("@/hooks/providers/use-provider-pack-gate", () => ({
  // Host-backed readiness hook, stubbed to its fail-open answer - the same
  // treatment this suite already gives every other host-dependent hook. It
  // renders `LandingComposer`, which now consults the managed-pack gate.
  useProviderPackGateForClient: () => ({
    blocked: false,
    hint: null,
    preparing: null,
  }),
}));

vi.mock("@/components/chat/composer/use-profile-eligibility-gate", () => ({
  useProfileEligibilityGate: () => ({
    disabled: false,
    profileLabel: null,
    enablePending: false,
    enableProfile: vi.fn(),
  }),
}));

vi.mock("@/lib/reportable-error-toast", () => ({
  reportableErrorToast: mocks.reportableErrorToast,
}));

vi.mock("sonner", async (importActual) => {
  const actual = await importActual<typeof import("sonner")>();
  const toastProxy: typeof actual.toast = Object.assign(
    (...args: Parameters<typeof actual.toast>) => {
      mocks.toast(...args);
      return actual.toast(...args);
    },
    actual.toast,
  );
  return { ...actual, toast: toastProxy };
});

vi.mock("@/lib/composer/landing-image-gc", async (importActual) => {
  const actual =
    await importActual<typeof import("@/lib/composer/landing-image-gc")>();
  mocks.actualScheduleLandingImageReconcile =
    actual.scheduleLandingImageReconcile;
  mocks.actualReconcile = actual.reconcile;
  mocks.scheduleLandingImageReconcile.mockImplementation(() => undefined);
  return {
    ...actual,
    scheduleLandingImageReconcile: mocks.scheduleLandingImageReconcile,
  };
});

const idbData = vi.hoisted(() => new Map<string, unknown>());

function idbStringKey(key: IDBValidKey): string {
  if (typeof key !== "string") {
    throw new Error("landing image store keys are string hashes");
  }
  return key;
}

/** Gate durable writes by content hash (not call order) so OOO completion is real. */
const setGates = vi.hoisted(
  () =>
    new Map<string, { release: () => void; reject: (error: Error) => void }>(),
);

vi.mock("idb-keyval", () => {
  const dummyStore = () => Promise.reject(new Error("unused"));
  return {
    createStore: vi.fn(() => dummyStore),
    get: vi.fn((key: string) => Promise.resolve(idbData.get(key))),
    set: vi.fn((key: string, value: unknown) => {
      const hash = typeof key === "string" ? key : String(key);
      return new Promise<void>((resolve, reject) => {
        setGates.set(hash, {
          release: () => {
            idbData.set(hash, value);
            setGates.delete(hash);
            resolve();
          },
          reject: (error: Error) => {
            setGates.delete(hash);
            reject(error);
          },
        });
      });
    }),
    del: vi.fn((key: string) => {
      idbData.delete(typeof key === "string" ? key : String(key));
      return Promise.resolve();
    }),
    keys: vi.fn(() => Promise.resolve(Array.from(idbData.keys()))),
  };
});

// Capture the real editor handle so tests can assert rewrite return values and
// drive remove-by-id without re-implementing paste ingest on a bare Editor.
// Forward a wrapped handle to LandingComposer so rewrite return values are
// observed on the same object the production code calls.
vi.mock(
  "@/components/chat/composer/composer-prompt-editor",
  async (importActual) => {
    const React = await import("react");
    const actual =
      await importActual<
        typeof import("@/components/chat/composer/composer-prompt-editor")
      >();
    const wrapHandle = (
      instance: ComposerPromptEditorHandle,
    ): ComposerPromptEditorHandle => ({
      isReady: () => !mocks.deferEditorReady && instance.isReady(),
      getEditorIncarnation: () => instance.getEditorIncarnation(),
      hasFocus: () => false,
      focus: () => instance.focus(),
      focusAtEnd: (scroll) => instance.focusAtEnd(scroll),
      getJSON: () => instance.getJSON(),
      isEmpty: () => instance.isEmpty(),
      clear: () => instance.clear(),
      setContent: (content, selection) =>
        instance.setContent(content, selection),
      syncContent: (content, selection) =>
        instance.syncContent(content, selection),
      projectHostDraft: (content, selection, bodyChanged, options) => {
        const activeBefore = document.activeElement;
        const applied = instance.projectHostDraft(
          content,
          selection,
          bodyChanged,
          options,
        );
        mocks.projectHostDraftFocus(activeBefore, document.activeElement);
        return applied;
      },
      resetContent: (content, selection) =>
        instance.resetContent(content, selection),
      insertFileAttachment: (attrs) => instance.insertFileAttachment(attrs),
      settleFileAttachment: (id, settlement) =>
        instance.settleFileAttachment(id, settlement),
      insertImageAttachments: (attrs, at) =>
        instance.insertImageAttachments(attrs, at),
      insertMentionAttachment: (mention, where) =>
        instance.insertMentionAttachment(mention, where),
      beginPathInsertion: () => instance.beginPathInsertion(),
      removeImageAttachmentById: (id) => instance.removeImageAttachmentById(id),
      rewriteImageAttachmentHashById: (id, rewrite) => {
        const result = instance.rewriteImageAttachmentHashById(id, rewrite);
        mocks.rewriteResults.push(result);
        return result;
      },
      insertDictatedText: (text) => instance.insertDictatedText(text),
      insertPlainText: (text) => instance.insertPlainText(text),
      draftGeneration: () => instance.draftGeneration(),
      dismissActiveSuggestion: () => instance.dismissActiveSuggestion(),
    });
    const Forwarded = React.forwardRef<
      ComposerPromptEditorHandle,
      ComponentProps<typeof actual.ComposerPromptEditor>
    >((props, ref) => {
      const setRef = (instance: ComposerPromptEditorHandle | null): void => {
        const next = instance === null ? null : wrapHandle(instance);
        mocks.capturedHandle.current = next;
        if (typeof ref === "function") {
          ref(next);
        } else if (ref) {
          ref.current = next;
        }
      };
      return React.createElement(actual.ComposerPromptEditor, {
        ...props,
        onEditorReady: () => {
          if (mocks.deferEditorReady) {
            mocks.deferredEditorReady = () => props.onEditorReady?.();
            return;
          }
          props.onEditorReady?.();
        },
        ref: setRef,
      });
    });
    Forwarded.displayName = "ComposerPromptEditorTestCapture";
    return {
      ...actual,
      ComposerPromptEditor: Forwarded,
    };
  },
);

vi.mock("@/hooks/sandboxes/use-staged-send-sign-in-check", () => ({
  useStagedSendSignInCheck: () => ({
    check: () => null,
    beforeSend: () => Promise.resolve(null),
  }),
}));

vi.mock("@/hooks/providers/use-providers-list-query", () => ({
  useProvidersListForClient: () => ({
    status: "pending",
    data: undefined,
    isStale: true,
    fetchStatus: "idle",
  }),
}));

vi.mock("@/components/home/hooks/use-composer-toolbar-store", () => {
  type ToolbarAccount = {
    readonly harnessId: string;
    readonly profileId: string;
  };
  type ToolbarSelection = {
    readonly harnessId: string;
    readonly modelSlug: string;
    readonly profileId: string | null;
  };
  type ToolbarMockState = {
    readonly accountChosen: boolean;
    readonly defaultAccount: ToolbarAccount | null;
    readonly setAccountChosen: (chosen: boolean) => void;
    readonly setDefaultAccount: (account: ToolbarAccount | null) => void;
    readonly ultracode: boolean;
    readonly selection: ToolbarSelection;
    readonly values: {
      readonly selection: ToolbarSelection;
      readonly ultracode?: boolean;
      readonly permission?: string;
      readonly reasoning?: string;
      readonly serviceTier?: string;
    };
    readonly selectedModel: ModelOption | null;
    readonly permission: string;
    readonly reasoning: string;
    readonly serviceTier: string;
    readonly agentMode: string;
    readonly catalog: {
      readonly hostId?: string | null;
      readonly harnesses: ReadonlyArray<string> | undefined;
      readonly modelsLoaded?: boolean;
      readonly modelsHarnessId?: string;
      readonly modelsProfileId?: string | null;
      readonly models?: ReadonlyArray<never>;
      readonly modelsFailed?: boolean;
    };
  };
  const emptyDefaultAccount: ToolbarAccount | null = null;
  const toolbarStore = createStore<ToolbarMockState>((set, get) => ({
    accountChosen: false,
    defaultAccount: emptyDefaultAccount,
    setAccountChosen: (chosen: boolean) => {
      const state = get();
      const rawSelection = state.values.selection;
      const defaultAccount = state.defaultAccount;
      const defaultApplies =
        !chosen &&
        defaultAccount !== null &&
        rawSelection.profileId === null &&
        rawSelection.harnessId === defaultAccount.harnessId &&
        state.selection.harnessId === defaultAccount.harnessId;
      let presentedSelection = state.selection;
      if (defaultApplies) {
        presentedSelection = {
          ...state.selection,
          profileId: defaultAccount.profileId,
        };
      } else if (
        defaultAccount !== null &&
        state.selection.profileId === defaultAccount.profileId
      ) {
        presentedSelection = {
          ...state.selection,
          profileId: rawSelection.profileId,
        };
      }
      set({
        accountChosen: chosen,
        selection: presentedSelection,
      });
    },
    setDefaultAccount: (
      account: {
        readonly harnessId: string;
        readonly profileId: string;
      } | null,
    ) => {
      const state = get();
      const rawSelection = state.values.selection;
      const defaultApplies =
        !state.accountChosen &&
        account !== null &&
        rawSelection.profileId === null &&
        rawSelection.harnessId === account.harnessId &&
        state.selection.harnessId === account.harnessId;
      let presentedSelection = state.selection;
      if (defaultApplies) {
        presentedSelection = {
          ...state.selection,
          profileId: account.profileId,
        };
      } else if (
        state.defaultAccount !== null &&
        state.selection.profileId === state.defaultAccount.profileId
      ) {
        presentedSelection = {
          ...state.selection,
          profileId: rawSelection.profileId,
        };
      }
      set({
        defaultAccount: account,
        selection: presentedSelection,
      });
    },
    ultracode: false,
    selection: {
      harnessId: "claude",
      modelSlug: "claude-sonnet",
      profileId: null,
    },
    values: {
      selection: {
        harnessId: "claude",
        modelSlug: "claude-sonnet",
        profileId: null,
      },
    },
    selectedModel: {
      harnessId: "claude",
      slug: "claude-sonnet",
      label: "Sonnet",
      description: null,
      contextWindow: null,
      maxOutputTokens: null,
      defaultReasoningEffort: null,
      supportedReasoningEfforts: [],
      defaultServiceTier: null,
      supportedServiceTiers: [],
      metadata: {},
    },
    // No catalog answered: this suite stages no sandbox to hand off.
    catalog: { hostId: null, harnesses: undefined, modelsLoaded: false },
    permission: "supervised",
    reasoning: "medium",
    serviceTier: "",
    agentMode: "regular",
  }));
  return { useComposerToolbarStore: () => toolbarStore };
});

vi.mock("@/components/home/hooks/use-landing-composer-actions", () => ({
  useLandingComposerActions: () => ({
    // The press reserves the task's ids before the submit, as the real one does.
    beginTask: () => true,
    submit: mocks.submit,
    admitIntroDraft: () => null,
  }),
}));

vi.mock("@/providers/use-runner-host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/providers/use-runner-host")>()),
  useRunnerHost: () => ({
    requestMicrophoneAccess: () => Promise.resolve("granted"),
    deviceDictation: null,
    fileDrops: {
      resolveDroppedFilePaths: (files: ReadonlyArray<File>) =>
        mocks.resolveDroppedFilePaths(files),
      copyDroppedFilePaths: (paths: readonly string[]) =>
        Promise.resolve([...paths]),
      readNativeClipboardFilePaths: () => mocks.readNativeClipboardFilePaths(),
    },
  }),
}));
vi.mock("@/hooks/host/use-reactive-local-host-id", () => ({
  useReactiveLocalHostId: () => mocks.localHostId,
}));
// The drafts control a first edit brings up navigates to a row it opens; no
// router is mounted here.
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
}));

// The staged sandbox's send reads the account and the catalogue; this suite
// has no auth runtime.
vi.mock("@/hooks/auth/use-auth-user-query", () => ({
  useAuthUser: () => ({ data: null }),
}));
vi.mock(
  "@/hooks/sandboxes/use-sandbox-catalogue-query",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/sandboxes/use-sandbox-catalogue-query")
    >()),
    useSandboxCatalogue: () => ({ data: null }),
  }),
);
// The setup line prices a resting sandbox from the account's list.
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", () => ({
  useSandboxList: () => ({ data: undefined }),
}));

// Typing arms the new-chat prestart, whose connection reads the host's stream
// transport; this suite holds no stream runtime, so the transport is absent.
vi.mock("@/hooks/host/use-surface-host-stream-binding", () => ({
  useSurfaceHostStreamBinding: () =>
    mocks.dictation.real ? { wsStreamClient: {} } : null,
}));
// The real dictation hook streams to the person's selected host.
vi.mock("@/hooks/host/use-effective-host-id", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/host/use-effective-host-id")>();
  return {
    ...actual,
    useEffectiveHostId: () =>
      mocks.dictation.real ? localEntry.hostId : actual.useEffectiveHostId(),
  };
});
vi.mock("@/hooks/host/use-host-directory-entry", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/host/use-host-directory-entry")
    >();
  return {
    ...actual,
    useHostDirectoryEntry: (hostId: string | null) =>
      mocks.dictation.real
        ? localEntry
        : (mocks.computer.row ?? actual.useHostDirectoryEntry(hostId)),
  };
});

vi.mock("@/lib/host", () => ({
  useHostBinding: () => null,
  useHostClient: () => null,
  // The staged send's terminal launcher reads the new host's row.
  useHostDirectory: () => ({
    findById: () => null,
    onChange: () => ({ dispose: () => undefined }),
  }),
  // The SPINE, a separate export.
  useHostRuntimeClient: () => null,
}));

vi.mock(
  "@/components/chat/composer/use-profile-rate-limit-switch-prompt",
  () => ({
    useProfileRateLimitSwitchPrompt: () => ({
      kind: "hidden",
      dismiss: vi.fn(),
    }),
  }),
);

vi.mock("@/hooks/providers/use-refresh-providers-list-on-turn", () => ({
  useRefreshProvidersListOnTurn: () => undefined,
}));

vi.mock("@/hooks/workspace/use-resolved-workspace-folders-query", () => ({
  useResolvedWorkspaceFolders: () => ({
    folders: [],
    isLoading: false,
    isError: false,
  }),
}));

vi.mock("@/lib/composer/workspace-composer-availability", () => ({
  deriveFolderlessAllowedWorkspaceAvailability: () => ({
    status: "ready",
    disabledHint: null,
  }),
  workspaceComposerCanStart: () => true,
}));

vi.mock("@/components/chat/composer/picker/use-composer-picker-items", () => ({
  useComposerPickerItems: () => undefined,
}));

vi.mock("@/hooks/composer/use-workspace-mention-roots", () => ({
  useLandingComposerMentionRoots: () => [],
  useLandingRunWorkingDirectory: () => null,
}));

vi.mock("@/hooks/composer/use-composer-dictation", async (importOriginal) => {
  const { useSyncExternalStore } = await import("react");
  const actual =
    await importOriginal<
      typeof import("@/hooks/composer/use-composer-dictation")
    >();
  const subscribe = (listener: () => void) => {
    mocks.dictation.listeners.add(listener);
    return () => mocks.dictation.listeners.delete(listener);
  };
  type DictationArgs = Parameters<typeof actual.useComposerDictation>[0];
  // Same signature as the real hook, so either can serve the mount.
  const useFakeDictation = (_args: DictationArgs) => {
    const state = useSyncExternalStore(subscribe, () => mocks.dictation.state);
    const sessionOpen = useSyncExternalStore(
      subscribe,
      () => mocks.dictation.sessionOpen,
    );
    return {
      dictationControl:
        state === "idle"
          ? null
          : {
              state,
              onToggle: () => undefined,
              onStop: () => undefined,
              onCancel: () => undefined,
              getStream: () => null,
            },
      dictationPreparing: null,
      dictationSessionOpen: sessionOpen,
    };
  };
  return {
    ...actual,
    // The real hook, over the faked speech boundary, when a case asks for it;
    // the flag does not change while a case runs, so one hook serves a mount.
    useComposerDictation: (args: DictationArgs) => {
      const useDictation = mocks.dictation.real
        ? actual.useComposerDictation
        : useFakeDictation;
      return useDictation(args);
    },
  };
});

// Around the real dictation hook: readiness and the hotkey are not under test.
vi.mock("@/hooks/composer/use-dictation-availability", () => ({
  useDictationAvailability: () => ({ ready: true, preparing: null }),
}));
vi.mock("@/hooks/composer/use-dictation-hotkey", () => ({
  useDictationHotkey: () => undefined,
}));

const speech = vi.hoisted(() => {
  interface FakeSpeechCallbacks {
    readonly onReady: () => void;
    readonly onTranscript: (frame: {
      readonly text: string;
      readonly isFinal: boolean;
    }) => void;
    readonly onFlushed: () => void;
  }
  class FakeSpeechStreamClient {
    static instances: FakeSpeechStreamClient[] = [];
    readonly callbacks: FakeSpeechCallbacks;
    flushCalls = 0;
    closeCalls = 0;
    constructor(options: { readonly callbacks: FakeSpeechCallbacks }) {
      this.callbacks = options.callbacks;
      FakeSpeechStreamClient.instances.push(this);
    }
    sendAudio(): void {}
    flush(): void {
      this.flushCalls += 1;
    }
    close(): void {
      this.closeCalls += 1;
    }
  }
  return { FakeSpeechStreamClient };
});

vi.mock("@traycer-clients/shared/host-transport/speech-stream-client", () => ({
  SpeechStreamClient: speech.FakeSpeechStreamClient,
}));

vi.mock("@/hooks/epic/use-epic-create-mutation", () => ({
  useEpicCreateForClient: () => ({ isPending: false }),
}));

// The composer resolves its placement (pin ?? effective) through this
// one hook. These suites are about paste/gating/banner behaviour, not
// selection derivation, so it is stubbed at that single boundary - the same
// treatment the other host-backed hooks above get.
vi.mock("@/hooks/host/use-composer-placement", () => ({
  useComposerPlacement: () => {
    const effectiveHostId = useSelectionAuthorityStore(
      (state) => state.effectiveHostId,
    );
    const resolvedHostId = mocks.followEffectivePlacement
      ? effectiveHostId
      : "host-test";
    const hostLabel = resolvedHostId === null ? "Pool" : "Local";
    const target = {
      resolvedHostId,
      client: mocks.placementClient,
      hostLabel,
      isPinned: false,
      namedHostDead: false,
    };
    return {
      pin: {
        selection: null,
        setSelection: () => undefined,
        resolvedHostId,
        readResolvedHostId: () =>
          mocks.followEffectivePlacement
            ? useSelectionAuthorityStore.getState().effectiveHostId
            : "host-test",
        isPinned: false,
        latchOnFirstUse: () => undefined,
      },
      target,
      submitTarget: target,
      hostLabelFor: () => hostLabel,
    };
  },
}));

// Keep the toolbar thin so catalog/query noise does not obscure attachmentPending.
vi.mock("@/components/home/toolbar/composer-toolbar", () => ({
  ComposerToolbar: (props: {
    readonly attachmentPending: boolean;
    readonly canSubmit: boolean;
    readonly onAttachImages: (files: ReadonlyArray<File>) => void;
    readonly dictation: {
      readonly onToggle: () => void;
      readonly onStop: () => void;
    } | null;
  }) => (
    <div data-testid="lifecycle-toolbar">
      <button
        type="button"
        data-testid="lifecycle-attach-images"
        onClick={() => {
          props.onAttachImages([mocks.pickedImage.current]);
        }}
      />
      <button
        type="button"
        data-testid="lifecycle-dictation-toggle"
        onClick={() => {
          props.dictation?.onToggle();
        }}
      />
      <button
        type="button"
        data-testid="lifecycle-dictation-stop"
        onClick={() => {
          props.dictation?.onStop();
        }}
      />
      <span data-testid="lifecycle-attachment-pending">
        {String(props.attachmentPending)}
      </span>
      <span data-testid="lifecycle-can-submit">{String(props.canSubmit)}</span>
    </div>
  ),
}));

vi.mock("@/components/home/composer/composer-workspace-mode-row", () => ({
  ComposerWorkspaceRow: () => null,
}));

let urlCounter = 0;

beforeEach(async () => {
  useSelectionAuthorityStore.getState().reset();
  URL.createObjectURL = vi.fn(() => `blob:mock/${++urlCounter}`);
  URL.revokeObjectURL = vi.fn();
  // Reinstall working idb (prior cases may have left rejecting overrides).
  vi.mocked(idb.set).mockImplementation((key, value) => {
    const hash = idbStringKey(key);
    return new Promise<void>((resolve, reject) => {
      setGates.set(hash, {
        release: () => {
          idbData.set(hash, value);
          setGates.delete(hash);
          resolve();
        },
        reject: (error: Error) => {
          setGates.delete(hash);
          reject(error);
        },
      });
    });
  });
  vi.mocked(idb.get).mockImplementation((key) =>
    Promise.resolve(idbData.get(idbStringKey(key))),
  );
  vi.mocked(idb.del).mockImplementation((key) => {
    idbData.delete(idbStringKey(key));
    return Promise.resolve();
  });
  vi.mocked(idb.keys).mockImplementation(() =>
    Promise.resolve(Array.from(idbData.keys())),
  );
  for (const hash of await imageHashKeys()) {
    await deleteImageBytesUnchecked(hash);
    releaseSession(hash);
  }
  idbData.clear();
  setGates.clear();
  mocks.reportableErrorToast.mockClear();
  mocks.toast.mockClear();
  mocks.scheduleLandingImageReconcile.mockClear();
  mocks.scheduleLandingImageReconcile.mockImplementation(() => undefined);
  mocks.rewriteResults.length = 0;
  mocks.capturedHandle.current = null;
  mocks.dictation.state = "idle";
  mocks.dictation.sessionOpen = false;
  mocks.computer.row = null;
  mocks.dictation.real = false;
  speech.FakeSpeechStreamClient.instances = [];
  mocks.projectHostDraftFocus.mockClear();
  mocks.deferEditorReady = false;
  mocks.deferredEditorReady = null;
  mocks.resolveDroppedFilePaths.mockReset();
  mocks.resolveDroppedFilePaths.mockResolvedValue([]);
  mocks.readNativeClipboardFilePaths.mockReset();
  mocks.readNativeClipboardFilePaths.mockResolvedValue([]);
  mocks.followEffectivePlacement = false;
  mocks.localHostId = null;
  mocks.placementClient = null;
  mocks.putBlob.mockReset();
  mocks.submit.mockClear();
  mocks.hosts.length = 0;
  window.localStorage.clear();
  setLandingDraftDesktopProjectionBridge(null);
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  draftRuntimeRegistry.resetForTesting();
  resetLandingImageBudgetReservationsForTesting();
});

export function render(ui: ReactElement): RenderResult {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return renderComponent(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  });
}

const originalCreateImageBitmap = globalThis.createImageBitmap;

afterEach(() => {
  cleanup();
  useStagedSandboxStore.setState({ bySurface: {} });
  draftRuntimeRegistry.resetForTesting();
  resetLandingImageBudgetReservationsForTesting();
  setLandingDraftDesktopProjectionBridge(null);
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  mocks.deferEditorReady = false;
  mocks.deferredEditorReady = null;
  useSelectionAuthorityStore.getState().reset();
  vi.useRealTimers();
  Object.defineProperty(globalThis, "createImageBitmap", {
    configurable: true,
    writable: true,
    value: originalCreateImageBitmap,
  });
});

export function typed(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

export async function waitForEditorReady(): Promise<void> {
  await waitFor(() => {
    expect(screen.getByTestId("composer-editor")).toBeTruthy();
    expect(mocks.capturedHandle.current?.isReady()).toBe(true);
  });
}

export function editorDocument(): JsonContent {
  const handle = mocks.capturedHandle.current;
  if (handle === null) throw new Error("the composer's editor is not mounted");
  return handle.getJSON();
}

/** Resolves once the drop's path resolution and upload are over: send is no longer held. */
export async function waitForPasteToSettle(): Promise<void> {
  await waitFor(() => {
    expect(screen.getByTestId("lifecycle-attachment-pending").textContent).toBe(
      "false",
    );
  });
}

export async function sha256Hex(
  bytes: Uint8Array<ArrayBuffer>,
): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

/** Distinct hashes with PNG magic and no IHDR, so each image reaches the decoder. */
export function distinctPngBytes(tag: number): Uint8Array<ArrayBuffer> {
  const bytes = pngBytesOfSize(16);
  bytes[15] = tag;
  return bytes;
}

interface DecodeOrderDouble {
  readonly events: string[];
  readonly gates: Array<() => void>;
}

/** Hold each decode until the test releases it so call order is observable. */
export function installDecodeOrderDouble(): DecodeOrderDouble {
  const events: string[] = [];
  const gates: Array<() => void> = [];
  let index = 0;
  const createImageBitmapDouble = vi.fn(
    (
      _source: ImageBitmapSource,
      _opts: ImageBitmapOptions | undefined,
    ): Promise<{ width: number; height: number; close: () => void }> => {
      const label = index;
      index += 1;
      events.push(`decode-call:${label}`);
      return new Promise((resolve) => {
        gates.push(() =>
          resolve({
            width: 100,
            height: 100,
            close: () => events.push(`close:${label}`),
          }),
        );
      });
    },
  );
  Object.defineProperty(globalThis, "createImageBitmap", {
    configurable: true,
    writable: true,
    value: createImageBitmapDouble,
  });
  return { events, gates };
}

export { mocks, setGates, speech };

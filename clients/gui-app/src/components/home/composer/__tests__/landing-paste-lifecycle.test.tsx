/**
 * Round-5 landing paste lifecycle seams.
 *
 * Drives the REAL LandingComposer + REAL per-window draft-runtime registry
 * (`draftRuntimeRegistry`) + REAL landing-draft-store through the HomePage
 * mount-key boundary (pre-minted id while `activeDraftId` is null; the mount
 * key only changes when switching between existing drafts, so the null→id
 * flip does not remount the editor). Fakes only idb-keyval timing (image write
 * durable write). Does NOT re-implement ingest on a bare Editor — that is
 * exactly why the store/remount defect was missed.
 */
import {
  act,
  cleanup,
  fireEvent,
  render as renderComponent,
  renderHook,
  screen,
  waitFor,
  within,
  type RenderResult,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStore } from "zustand/vanilla";
import type { ModelOption } from "@/components/home/data/landing-options";
import {
  useState,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
} from "react";
import { v4 as uuidv4 } from "uuid";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { DraftDocument } from "@traycer/protocol/host";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";

import {
  buildComposerClipboardHtml,
  composerClipboardPlainText,
} from "@/lib/composer/composer-clipboard";
import { bytesToBase64 } from "@/lib/composer/image-base64";
import { collectImageAtoms } from "@/lib/composer/image-atoms";
import { legacyAttachmentGroupContent } from "@/lib/composer/__tests__/legacy-attachment-group-fixtures";
import { pngBytesOfSize } from "@/lib/composer/__tests__/composer-image-preparation-fixtures";
import {
  deleteImageBytesUnchecked,
  imageHashKeys,
  releaseSession,
} from "@/lib/composer/landing-image-store";
import {
  LANDING_IMAGE_BUDGET_BYTES,
  reserveLandingImageBudget,
  resetLandingImageBudgetReservationsForTesting,
} from "@/lib/composer/landing-image-budget";
import { listDraftInventory } from "@/lib/drafts/draft-inventory";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { landingDraftContentFingerprint } from "@traycer-clients/shared/landing-send-operations";
import {
  applyIncomingDraftDocument,
  bindLandingAdoptionHost,
  collectDraftMirrorDirtyWrites,
  resetDraftMirrorCoordinatorForTests,
} from "@/lib/drafts/draft-mirror-coordinator";
import { useLandingSendStamps } from "@/lib/persist/landing-sends-port";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import {
  applyLandingDraftDesktopProjection,
  applyLandingHostDocuments,
  emptyLandingDraftWorkspaceSnapshot,
  freshLandingMirrorState,
  isOpenLandingDraft,
  LANDING_DRAFT_PERSIST_KEY,
  landingDraftRememberSynced,
  setLandingDraftDesktopProjectionBridge,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import { editorOf } from "@/components/chat/composer/__tests__/composer-editor-dom-support";
import { DraftSurfaceProvider } from "@/providers/draft-surface-provider";
import type { FileAttachmentUploadClient } from "@/lib/composer/file-attachment-upload";
import { putOnlyRequester } from "@/lib/composer/__tests__/file-attachment-fixtures";
import {
  attachedFileNames,
  emptyTransfer,
  fileTransfer,
  folderFile,
  pdfFile,
  perform,
  performWithEntries,
  typedPathSpans,
  uriOnlyTransfer,
} from "@/lib/composer/__tests__/file-drop-fixtures";
import { HOST_PROGRESS_IDLE_HEADING } from "@/lib/host/host-progress-copy";
import { useComposerSurfaceHostKey } from "@/hooks/host/use-composer-surface-host-pin";
import {
  useStagedSandboxStore,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import {
  STAGED_NEW_TARGET,
  stagedExistingTarget,
} from "@/stores/composer/__tests__/staged-sandbox-fixtures";
import type { DesktopPerWindowStatePatch } from "@/lib/windows/types";
import type { ComposerDictation } from "@/hooks/composer/use-composer-dictation";
import * as idb from "idb-keyval";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { localEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";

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
    (args: { readonly editor: ComposerPromptEditorHandle }) => null
  >(() => null),
  /** The `drafts.putBlob` request the placement client received. */
  putBlob: vi.fn<FileAttachmentUploadClient["requestWithOptions"]>(),
  /** The image the toolbar's attach-image button hands over, as the picker does. */
  pickedImage: {
    current: new File([new Uint8Array([1])], "picked.png", {
      type: "image/png",
    }),
  },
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
  const options = hostOptionsFixture({ hosts: [] });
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

// Peripheral LandingComposer deps — NOT the stores under test, and NOT the
// editor / paste / draft write path.
// The agent gates read the placement host's own lists; nothing here stages a
// sandbox or sits on one, so none of them holds or refuses a send.
vi.mock("@/hooks/sandboxes/use-sandbox-agent-gate", () => ({
  useSandboxAgentGate: () => ({ blocked: false, hint: null, notice: null }),
}));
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
    submit: mocks.submit,
    admitIntroDraft: () => null,
    attachmentUpload: null,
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
      mocks.dictation.real ? localEntry : actual.useHostDirectoryEntry(hostId),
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
  const useFakeComposerDictation = (): ComposerDictation => {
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
    // the flag does not change while a case runs, so every render of a case
    // calls the same hook.
    useComposerDictation: (args: DictationArgs): ComposerDictation => {
      const dictation: (input: DictationArgs) => ComposerDictation = mocks
        .dictation.real
        ? actual.useComposerDictation
        : useFakeComposerDictation;
      return dictation(args);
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
    return {
      pin: {
        selection: null,
        setSelection: () => undefined,
        resolvedHostId,
        isPinned: false,
        latchOnFirstUse: () => undefined,
      },
      target: {
        resolvedHostId,
        client: mocks.placementClient,
        hostLabel,
        isPinned: false,
        namedHostDead: false,
      },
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

// Import AFTER mocks so LandingComposer sees the wrapped editor + idb gates.
import { LandingComposer } from "../landing-composer";
import {
  HostReadinessControllerContext,
  useHostReadinessController,
} from "@/components/layout/host-readiness-controller-context";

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
  window.localStorage.clear();
  setLandingDraftDesktopProjectionBridge(null);
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  draftRuntimeRegistry.resetForTesting();
  resetLandingImageBudgetReservationsForTesting();
});

// `useDraftAuthorityControl` no longer claims anything (the fork rule is a
// synchronous local re-key, no host RPC) - the Query client here is kept
// for the other host-RPC hooks `LandingComposer` still uses. Shadows RTL's
// `render` so each case below keeps reading as a plain render.
function render(ui: ReactElement): RenderResult {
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
  // Only the queue-serialization controls install a createImageBitmap
  // double; restoring it unconditionally after every test is a no-op for
  // every other case (they use magic-byte-mismatched fixtures that never
  // reach decode at all).
  Object.defineProperty(globalThis, "createImageBitmap", {
    configurable: true,
    writable: true,
    value: originalCreateImageBitmap,
  });
});

/**
 * Pre-mint only — covers the null→id seam for real Tiptap (the draft is
 * created under the SAME id used as the `pendingCreateId` mount key, so the
 * editor is not remounted). Bound→null rotation is pinned against the
 * production landing-draft-surface-integration.test.tsx (not duplicated here).
 */
function KeyedLandingComposerHarness(): ReactElement {
  const draftId = useLandingDraftStore((state) => state.activeDraftId);
  const [pendingCreateId] = useState(() => uuidv4());
  const mountId = draftId ?? pendingCreateId;
  return (
    <LandingComposer
      key={mountId}
      draftId={draftId}
      pendingCreateId={draftId === null ? pendingCreateId : null}
      initialSettings={null}
      workspaceControls={() => null}
    />
  );
}

/** A keyed real composer for every draft that is open, as the tab host mounts them. */
function OpenDraftsHarness(): ReactElement {
  const drafts = useLandingDraftStore((state) => state.drafts);
  return (
    <>
      {drafts.filter(isOpenLandingDraft).map((draft) => (
        <div key={draft.id} data-testid={`open-draft-${draft.id}`}>
          <LandingComposer
            draftId={draft.id}
            pendingCreateId={null}
            initialSettings={null}
            workspaceControls={() => null}
          />
        </div>
      ))}
    </>
  );
}

function typed(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function orderedListContent(text: string): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "orderedList",
        attrs: { start: 1 },
        content: [
          {
            type: "listItem",
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text }],
              },
            ],
          },
        ],
      },
    ],
  };
}

function landingDocument(
  draftId: string,
  revision: number,
  content: JsonContent,
): Extract<DraftDocument, { readonly kind: "landing" }> {
  const workspace = emptyLandingDraftWorkspaceSnapshot();
  return {
    kind: "landing",
    draftId,
    revision,
    lastTouchedAt: revision,
    ownerHostId: "host-test",
    origin: "own",
    adoption: { state: "adopted", hostId: "host-test" },
    target: { epicId: null, chatId: null, blockId: null },
    workspace: {
      folders: [...workspace.folders],
      folderInfoByPath: { ...workspace.folderInfoByPath },
      primaryPath: workspace.primaryPath,
    },
    supersedes: null,
    publication: {
      status: "unpublished",
      lastPublishedAt: null,
      publishedRevision: null,
      halted: null,
    },
    portable: {
      content,
      selection: { from: 1, to: 1 },
      runSettings: null,
      composerMode: "chat",
      blobHashes: [],
      closed: false,
    },
  };
}

function WindowHostLatches(props: {
  readonly startPageAwaitingHost: boolean;
  readonly hasBeenDefaultHostReady: boolean;
  readonly children: ReactNode;
}): ReactElement {
  const base = useHostReadinessController();
  return (
    <HostReadinessControllerContext.Provider
      value={{
        ...base,
        startPageAwaitingHost: props.startPageAwaitingHost,
        hasBeenDefaultHostReady: props.hasBeenDefaultHostReady,
      }}
    >
      {props.children}
    </HostReadinessControllerContext.Provider>
  );
}

describe("a Start page opened before the host was ever ready (real editor)", () => {
  it("takes typing, sends nothing on Enter, and keeps the same editor and text for the one send once the host has been ready", async () => {
    mountTestSelectionAuthority({
      hosts: [
        {
          hostId: "host-test",
          kind: "remote",
          teamOwned: false,
          route: "relay" as const,
        },
      ],
      savedPick: "host-test",
      readyComputers: ["host-test"],
    });
    const draftId = useLandingDraftStore.getState().createDraft(null);
    const tree = (hasBeenDefaultHostReady: boolean) => (
      <WindowHostLatches
        startPageAwaitingHost={!hasBeenDefaultHostReady}
        hasBeenDefaultHostReady={hasBeenDefaultHostReady}
      >
        <LandingComposer
          draftId={draftId}
          pendingCreateId={null}
          initialSettings={null}
          workspaceControls={() => null}
        />
      </WindowHostLatches>
    );
    const view = render(tree(false));
    await waitForEditorReady();
    const editor = screen.getByRole("textbox", {
      name: "Ask Traycer anything. @ mention for context",
    });

    await userEvent.type(editor, "ship the cold start");
    expect(JSON.stringify(editorDocument())).toContain("ship the cold start");
    await userEvent.keyboard("{Enter}");

    expect(mocks.submit).not.toHaveBeenCalled();
    expect(JSON.stringify(editorDocument())).toContain("ship the cold start");

    view.rerender(tree(true));
    await waitFor(() => {
      expect(screen.getByTestId("lifecycle-can-submit").textContent).toBe(
        "true",
      );
    });
    expect(
      screen.getByRole("textbox", {
        name: "Ask Traycer anything. @ mention for context",
      }),
    ).toBe(editor);
    expect(JSON.stringify(editorDocument())).toContain("ship the cold start");

    await userEvent.keyboard("{Enter}");

    expect(mocks.submit).toHaveBeenCalledTimes(1);
    expect(
      JSON.stringify(mocks.submit.mock.calls[0]?.[0].editor.getJSON()),
    ).toContain("ship the cold start");
  });

  it("keeps the live editor mounted across pool connection while waiting for the local host, then releases Send with the draft intact", async () => {
    mocks.followEffectivePlacement = true;
    const authority = mountTestSelectionAuthority({
      hosts: [
        {
          hostId: "host-test",
          kind: "local",
          teamOwned: false,
          route: "relay" as const,
        },
      ],
      localHostId: "host-test",
      pool: "offline",
    });
    const draftId = useLandingDraftStore.getState().createDraft(null);
    const tree = (
      startPageAwaitingHost: boolean,
      hasBeenDefaultHostReady: boolean,
    ) => (
      <WindowHostLatches
        startPageAwaitingHost={startPageAwaitingHost}
        hasBeenDefaultHostReady={hasBeenDefaultHostReady}
      >
        <LandingComposer
          draftId={draftId}
          pendingCreateId={null}
          initialSettings={null}
          workspaceControls={() => null}
        />
      </WindowHostLatches>
    );

    const view = render(tree(true, false));
    await waitForEditorReady();
    const editor = screen.getByRole("textbox", {
      name: "Ask Traycer anything. @ mention for context",
    });

    await userEvent.type(editor, "draft before pool");
    await userEvent.keyboard("{Enter}");
    expect(mocks.submit).not.toHaveBeenCalled();

    // Pool connects while the local host is still booting: Start page remains
    // awaiting its local host, so the real editor stays mounted (not PoolComposerActions).
    act(() => {
      authority.openPool();
    });
    expect(useSelectionAuthorityStore.getState().servingPeer).toEqual({
      kind: "pool",
    });
    expect(useSelectionAuthorityStore.getState().effectiveHostId).toBeNull();

    view.rerender(tree(true, true));
    expect(
      screen.queryByRole("button", { name: "Connect a computer" }),
    ).toBeNull();
    expect(
      screen.getByRole("textbox", {
        name: "Ask Traycer anything. @ mention for context",
      }),
    ).toBe(editor);

    await userEvent.type(editor, " and across pool");
    await userEvent.keyboard("{Enter}");
    expect(mocks.submit).not.toHaveBeenCalled();

    // Local host becomes ready & dialable and takes over serving.
    act(() => {
      authority.connectComputer("host-test");
      authority.succeedDial("host-test");
      authority.finishReturnDamping();
    });
    expect(useSelectionAuthorityStore.getState().servingPeer).toEqual({
      kind: "computer",
      hostId: "host-test",
    });

    view.rerender(tree(false, true));
    await waitFor(() => {
      expect(screen.getByTestId("lifecycle-can-submit").textContent).toBe(
        "true",
      );
    });
    expect(
      screen.getByRole("textbox", {
        name: "Ask Traycer anything. @ mention for context",
      }),
    ).toBe(editor);
    expect(JSON.stringify(editorDocument())).toContain(
      "draft before pool and across pool",
    );

    await userEvent.keyboard("{Enter}");
    expect(mocks.submit).toHaveBeenCalledTimes(1);
    expect(
      JSON.stringify(mocks.submit.mock.calls[0]?.[0].editor.getJSON()),
    ).toContain("draft before pool and across pool");
  });
});

const FACTORY_IDEA_TEXT = "/factory-onboarding lets build a factory for ";

function draftText(draftId: string): string {
  const content = useLandingDraftStore
    .getState()
    .drafts.find((draft) => draft.id === draftId)?.content;
  return JSON.stringify(content ?? null);
}

describe("a new task's Start a factory idea (real editor)", () => {
  afterEach(() => {
    useLandingSendStamps.setState({ view: null });
  });

  function mountLanding(intro: "task" | "factory" | null): string {
    mountTestSelectionAuthority({
      hosts: [
        {
          hostId: "host-test",
          kind: "remote",
          teamOwned: false,
          route: "relay" as const,
        },
      ],
      savedPick: "host-test",
      readyComputers: ["host-test"],
    });
    const draftId = useLandingDraftStore.getState().createDraft(null);
    if (intro !== null) {
      useLandingDraftStore.getState().setDraftIntro(draftId, {
        kind: intro,
        environment: {
          id: "personal",
          bucket: "personal",
          ownerId: null,
          hostId: null,
        },
        badgeColor: intro === "factory" ? "green" : null,
        openedAt: 1,
        accountId: null,
        hostId: null,
      });
    }
    render(
      <LandingComposer
        draftId={draftId}
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    return draftId;
  }

  function ideas(): HTMLElement {
    return screen.getByTestId("new-task-ideas");
  }

  // `fireEvent` clicks the button even when it is `inert`: jsdom does
  // not block a click on an inert subtree as a browser does, so a press on a
  // row that is not offered reaches the handler and its own re-check.
  function pressIdea(): void {
    fireEvent.click(within(ideas()).getByText("Start a factory"));
  }

  function boxText(): string {
    return extractPlainTextFromComposerJSONContent(editorDocument());
  }

  it("fills the empty box with the set-up words as the person's own edit, then stays in place not offered, and is offered again once the box is emptied", async () => {
    const draftId = mountLanding(null);
    await waitForEditorReady();
    expect(ideas().getAttribute("data-offered")).toBe("true");
    expect(ideas().firstElementChild?.hasAttribute("inert")).toBe(false);

    await userEvent.click(
      screen.getByRole("button", { name: "Start a factory" }),
    );

    expect(boxText()).toBe(FACTORY_IDEA_TEXT);
    await waitFor(() => {
      expect(draftText(draftId)).toContain(FACTORY_IDEA_TEXT);
    });
    expect(ideas().getAttribute("data-offered")).toBe("false");
    expect(ideas().firstElementChild?.hasAttribute("inert")).toBe(true);

    await userEvent.clear(screen.getByTestId("composer-editor"));

    await waitFor(() => {
      expect(ideas().getAttribute("data-offered")).toBe("true");
    });
  });

  it("is offered on a new task and not once the box holds typed text", async () => {
    mountLanding("task");
    await waitForEditorReady();
    expect(ideas().getAttribute("data-offered")).toBe("true");

    await userEvent.type(screen.getByTestId("composer-editor"), "ship it");

    await waitFor(() => {
      expect(ideas().getAttribute("data-offered")).toBe("false");
    });
  });

  it("is not offered for three spaces in the box, and a press puts nothing in it", async () => {
    mountLanding(null);
    await waitForEditorReady();

    await userEvent.type(screen.getByTestId("composer-editor"), "   ");

    await waitFor(() => {
      expect(ideas().getAttribute("data-offered")).toBe("false");
    });
    pressIdea();
    expect(boxText()).toBe("   ");
  });

  it("is not offered for a box holding only a line break, and a press puts nothing in it", async () => {
    mountLanding(null);
    await waitForEditorReady();

    await userEvent.click(screen.getByTestId("composer-editor"));
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");

    await waitFor(() => {
      expect(ideas().getAttribute("data-offered")).toBe("false");
    });
    pressIdea();
    expect(boxText()).not.toContain(FACTORY_IDEA_TEXT.trim());
  });

  it("is not offered while a send of the draft is stamped from elsewhere, and a press puts nothing in the box", async () => {
    const draftId = mountLanding(null);
    await waitForEditorReady();
    expect(ideas().getAttribute("data-offered")).toBe("true");

    act(() => {
      useLandingSendStamps.setState({
        view: {
          coverage: "complete",
          stamps: {
            [draftId]: {
              epicId: "epic-sent-elsewhere",
              hostId: "host-test",
              accountId: "account-test",
              sentAt: 1,
              fingerprint: "fingerprint-test",
            },
          },
          clearedStamps: {},
          retiredDraftIds: [],
          deliveryRevision: 0,
          deliveries: [],
        },
      });
    });

    await waitFor(() => {
      expect(ideas().getAttribute("data-offered")).toBe("false");
    });
    pressIdea();
    expect(boxText()).toBe("");
  });

  it("is not offered on a new factory", async () => {
    mountLanding("factory");
    await waitForEditorReady();

    expect(screen.queryByTestId("new-task-ideas")).toBeNull();
  });
});

describe("mounted landing editor host body updates", () => {
  afterEach(() => resetDraftMirrorCoordinatorForTests());

  it("projects the accepted host null selection on the first pool return", async () => {
    resetDraftMirrorCoordinatorForTests();
    bindLandingAdoptionHost("host-test");
    mocks.followEffectivePlacement = true;
    mocks.deferEditorReady = true;
    const authority = mountTestSelectionAuthority({
      hosts: [
        {
          hostId: "host-test",
          kind: "remote",
          teamOwned: false,
          route: "relay" as const,
        },
      ],
      savedPick: "host-test",
      readyComputers: ["host-test"],
      pool: "ready",
    });
    const draftId = "landing-pool-host-selection-recovery";
    const bodyA = typed("host body A");
    const bodyB = typed("recovered body B");
    const initialBase = landingDocument(draftId, 1, bodyA);
    await applyIncomingDraftDocument({
      ...initialBase,
      portable: { ...initialBase.portable, selection: null },
    });
    const tree = (
      <DraftSurfaceProvider draftId={draftId}>
        <WindowHostLatches
          startPageAwaitingHost={false}
          hasBeenDefaultHostReady
        >
          <LandingComposer
            draftId={draftId}
            pendingCreateId={null}
            initialSettings={null}
            workspaceControls={() => null}
          />
        </WindowHostLatches>
      </DraftSurfaceProvider>
    );
    const view = render(tree);
    await waitFor(() => {
      expect(screen.getByTestId("composer-editor")).toBeTruthy();
      expect(mocks.capturedHandle.current).not.toBeNull();
      expect(mocks.capturedHandle.current?.isReady()).toBe(false);
      expect(mocks.deferredEditorReady).not.toBeNull();
    });

    const runtime = draftRuntimeRegistry.getOrHydrate(draftId);
    if (runtime === null)
      throw new Error("expected the retained draft runtime");
    expect(runtime.attached()).toBe(true);
    const recoveryConfirmed = vi.fn();
    act(() => {
      expect(
        runtime.applyRecoveryUpgrade(
          landingDraftContentFingerprint(bodyA),
          bodyB,
          recoveryConfirmed,
        ),
      ).toBe(true);
    });
    const recoveryRevision = runtime.store.getState().contentRevision;

    const acceptedBBase = landingDocument(draftId, 2, bodyB);
    await applyIncomingDraftDocument({
      ...acceptedBBase,
      lastTouchedAt: 20,
      portable: { ...acceptedBBase.portable, selection: null },
    });
    expect(runtime.hasPendingRecovery()).toBe(true);
    expect(recoveryConfirmed).not.toHaveBeenCalled();
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === draftId),
    ).toMatchObject({
      content: bodyB,
      selection: null,
      lastTouchedAt: 20,
      generation: 0,
      syncedGeneration: 0,
      namedHostId: null,
    });
    expect(useSelectionAuthorityStore.getState().effectiveHostId).toBe(
      "host-test",
    );

    act(() => {
      authority.goCold("host-test");
    });
    expect(useSelectionAuthorityStore.getState().servingPeer).toMatchObject({
      kind: "pool",
    });
    expect(useSelectionAuthorityStore.getState().effectiveHostId).not.toBe(
      "host-test",
    );
    expect(screen.queryByTestId("composer-editor")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Connect a computer" }),
    ).toBeTruthy();
    expect(runtime.attached()).toBe(true);

    const intermediateC = landingDocument(
      draftId,
      3,
      typed("intermediate body C"),
    );
    const finalBBase = landingDocument(draftId, 4, bodyB);
    act(() => {
      expect(
        applyLandingHostDocuments([
          {
            ...intermediateC,
            portable: { ...intermediateC.portable, selection: null },
          },
          {
            ...finalBBase,
            lastTouchedAt: 40,
            portable: { ...finalBBase.portable, selection: null },
          },
        ]),
      ).toEqual([{ taken: true }, { taken: true }]);
    });
    expect(runtime.hasPendingRecovery()).toBe(true);
    expect(recoveryConfirmed).not.toHaveBeenCalled();

    const focusSentinel = document.createElement("button");
    document.body.appendChild(focusSentinel);
    focusSentinel.focus();
    try {
      mocks.deferEditorReady = false;
      mocks.deferredEditorReady = null;
      mocks.projectHostDraftFocus.mockClear();
      expect(document.activeElement).toBe(focusSentinel);
      act(() => {
        authority.connectComputer("host-test");
      });
      await act(async () => {
        expect(await authority.activate("host-test")).toEqual({ ok: true });
      });
      act(() => {
        authority.finishReturnDamping();
      });
      expect(authority.snapshot()).toMatchObject({
        servingPeer: { kind: "computer", hostId: "host-test" },
        effectiveHostId: "host-test",
      });
      await waitForEditorReady();
      const projectionFocus = mocks.projectHostDraftFocus.mock.calls.at(0);
      if (projectionFocus === undefined)
        throw new Error("expected the accepted host projection at readiness");
      const [activeBeforeProjection, activeAfterProjection] = projectionFocus;
      await waitFor(() => {
        expect(recoveryConfirmed).toHaveBeenCalledTimes(1);
      });

      const finalRow = useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === draftId);
      expect.soft(finalRow).toMatchObject({
        content: bodyB,
        selection: null,
        lastTouchedAt: 40,
        generation: 0,
        syncedGeneration: 0,
      });
      expect.soft(runtime.store.getState()).toMatchObject({
        content: bodyB,
        contentRevision: recoveryRevision,
      });
      const runtimeSelectionAfterReadiness = runtime.store.getState().selection;

      act(() => draftRuntimeRegistry.flush(draftId));
      const rowAfterFlush = useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === draftId);
      const firstReturnWrite = collectDraftMirrorDirtyWrites("host-test").find(
        (entry) => entry.write.draftId === draftId,
      );
      expect.soft(rowAfterFlush).toMatchObject({
        content: bodyB,
        selection: null,
        lastTouchedAt: 40,
        generation: 0,
        syncedGeneration: 0,
      });
      expect.soft(firstReturnWrite).toBeUndefined();
      expect.soft(recoveryConfirmed).toHaveBeenCalledTimes(1);
      expect.soft(activeAfterProjection).toBe(activeBeforeProjection);
      expect.soft(runtimeSelectionAfterReadiness).toBeNull();

      act(() => {
        authority.goCold("host-test");
      });
      expect(screen.queryByTestId("composer-editor")).toBeNull();
      focusSentinel.focus();
      mocks.projectHostDraftFocus.mockClear();
      act(() => {
        authority.connectComputer("host-test");
      });
      await act(async () => {
        expect(await authority.activate("host-test")).toEqual({ ok: true });
      });
      act(() => {
        authority.finishReturnDamping();
      });
      expect(authority.snapshot()).toMatchObject({
        servingPeer: { kind: "computer", hostId: "host-test" },
        effectiveHostId: "host-test",
      });
      await waitForEditorReady();
      act(() => draftRuntimeRegistry.flush(draftId));

      const rowAfterSecondReturn = useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === draftId);
      const secondReturnWrite = collectDraftMirrorDirtyWrites("host-test").find(
        (entry) => entry.write.draftId === draftId,
      );
      expect.soft(rowAfterSecondReturn).toMatchObject({
        content: bodyB,
        generation: 0,
        syncedGeneration: 0,
      });
      expect.soft(secondReturnWrite).toEqual(firstReturnWrite);
      expect.soft(recoveryConfirmed).toHaveBeenCalledTimes(1);
      expect.soft(runtime.pendingHostProjection()).toBeNull();
      expect.soft(mocks.projectHostDraftFocus).not.toHaveBeenCalled();
    } finally {
      focusSentinel.remove();
      view.unmount();
    }
  });

  it("returns to the ordinary editor without a host projection", async () => {
    resetDraftMirrorCoordinatorForTests();
    bindLandingAdoptionHost("host-test");
    mocks.followEffectivePlacement = true;
    const authority = mountTestSelectionAuthority({
      hosts: [
        {
          hostId: "host-test",
          kind: "remote",
          teamOwned: false,
          route: "relay" as const,
        },
      ],
      savedPick: "host-test",
      readyComputers: ["host-test"],
      pool: "ready",
    });
    const draftId = "landing-pool-return-focus-control";
    const initial = landingDocument(draftId, 1, typed("recovered body B"));
    await applyIncomingDraftDocument({
      ...initial,
      portable: { ...initial.portable, selection: null },
    });

    act(() => {
      authority.goCold("host-test");
    });
    render(
      <DraftSurfaceProvider draftId={draftId}>
        <WindowHostLatches
          startPageAwaitingHost={false}
          hasBeenDefaultHostReady
        >
          <LandingComposer
            draftId={draftId}
            pendingCreateId={null}
            initialSettings={null}
            workspaceControls={() => null}
          />
        </WindowHostLatches>
      </DraftSurfaceProvider>,
    );
    const runtime = draftRuntimeRegistry.getOrHydrate(draftId);
    if (runtime === null)
      throw new Error("expected the retained draft runtime");
    expect(runtime.pendingHostProjection()).toBeNull();
    expect(runtime.hasPendingRecovery()).toBe(false);
    expect(runtime.store.getState().selection).toBeNull();

    expect(screen.queryByTestId("composer-editor")).toBeNull();
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === draftId),
    ).toMatchObject({ selection: null, content: initial.portable.content });
    const focusSentinel = document.createElement("button");
    document.body.appendChild(focusSentinel);
    focusSentinel.focus();
    mocks.projectHostDraftFocus.mockClear();
    try {
      act(() => {
        authority.connectComputer("host-test");
      });
      await act(async () => {
        expect(await authority.activate("host-test")).toEqual({ ok: true });
      });
      act(() => {
        authority.finishReturnDamping();
      });
      expect(authority.snapshot()).toMatchObject({
        servingPeer: { kind: "computer", hostId: "host-test" },
        effectiveHostId: "host-test",
      });

      await waitForEditorReady();
      expect(mocks.projectHostDraftFocus).not.toHaveBeenCalled();
      expect(runtime.pendingHostProjection()).toBeNull();
      act(() => draftRuntimeRegistry.flush(draftId));
      expect(JSON.stringify(editorDocument())).toContain("recovered body B");
      expect(
        collectDraftMirrorDirtyWrites("host-test").find(
          (entry) => entry.write.draftId === draftId,
        ),
      ).toBeUndefined();
    } finally {
      focusSentinel.remove();
    }
  });

  it("keeps an ordinary B recovery committed across a second pool return", async () => {
    resetDraftMirrorCoordinatorForTests();
    bindLandingAdoptionHost("host-test");
    mocks.followEffectivePlacement = true;
    mocks.deferEditorReady = true;
    const authority = mountTestSelectionAuthority({
      hosts: [
        {
          hostId: "host-test",
          kind: "remote",
          teamOwned: false,
          route: "relay" as const,
        },
      ],
      savedPick: "host-test",
      readyComputers: ["host-test"],
      pool: "ready",
    });
    const draftId = "landing-pool-ordinary-recovery-control";
    const bodyA = typed("ordinary recovery body A");
    const bodyB = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "ordinary recovery body B" }],
        },
      ],
    } satisfies JsonContent;
    const desktopUpdate = vi.fn((_patch: DesktopPerWindowStatePatch) =>
      Promise.resolve(),
    );
    setLandingDraftDesktopProjectionBridge({
      update: desktopUpdate,
      flush: () => Promise.resolve(),
      dispose: () => undefined,
    });
    const emptyProjection = {
      epicTabs: [],
      activeTabId: null,
      canvasByTabId: {},
      activeLandingDraftId: null,
      landingDrafts: [],
    };
    applyLandingDraftDesktopProjection(emptyProjection);
    const initial = landingDocument(draftId, 1, bodyA);
    await applyIncomingDraftDocument({
      ...initial,
      portable: { ...initial.portable, selection: null },
    });

    render(
      <DraftSurfaceProvider draftId={draftId}>
        <WindowHostLatches
          startPageAwaitingHost={false}
          hasBeenDefaultHostReady
        >
          <LandingComposer
            draftId={draftId}
            pendingCreateId={null}
            initialSettings={null}
            workspaceControls={() => null}
          />
        </WindowHostLatches>
      </DraftSurfaceProvider>,
    );
    await waitFor(() => {
      expect(screen.getByTestId("composer-editor")).toBeTruthy();
      expect(mocks.capturedHandle.current?.isReady()).toBe(false);
    });
    const runtime = draftRuntimeRegistry.getOrHydrate(draftId);
    if (runtime === null)
      throw new Error("expected the retained draft runtime");
    act(() => {
      applyLandingDraftDesktopProjection({
        ...emptyProjection,
        landingDrafts: [
          {
            id: draftId,
            content: bodyB,
            selection: null,
            lastTouchedAt: 20,
            settings: null,
            workspace: null,
            closed: false,
            mirrorHostId: "host-test",
          },
        ],
        landingRecoveryUpgrades: {
          [draftId]: {
            token: "ordinary-recovery-token",
            previousFingerprint: landingDraftContentFingerprint(bodyA),
            fingerprint: landingDraftContentFingerprint(bodyB),
          },
        },
      });
    });
    const recoveryRevision = runtime.store.getState().contentRevision;
    const recovered = useLandingDraftStore
      .getState()
      .drafts.find((draft) => draft.id === draftId);
    if (recovered === undefined) throw new Error("expected the recovered row");
    expect(recovered.content).toEqual(bodyB);
    expect(recovered.generation).toBeGreaterThan(recovered.syncedGeneration);
    act(() => {
      landingDraftRememberSynced(draftId, 2, recovered.generation, "host-test");
    });

    const acceptedB = landingDocument(draftId, 2, bodyB);
    await applyIncomingDraftDocument({
      ...acceptedB,
      lastTouchedAt: 20,
      portable: { ...acceptedB.portable, selection: null },
    });
    expect(runtime.pendingHostProjection()).toBeNull();
    expect(runtime.hasPendingRecovery()).toBe(true);
    act(() => {
      authority.goCold("host-test");
    });
    expect(screen.queryByTestId("composer-editor")).toBeNull();

    const focusSentinel = document.createElement("button");
    document.body.appendChild(focusSentinel);
    focusSentinel.focus();
    try {
      mocks.deferEditorReady = false;
      mocks.deferredEditorReady = null;
      mocks.projectHostDraftFocus.mockClear();
      act(() => {
        authority.connectComputer("host-test");
      });
      await act(async () => {
        expect(await authority.activate("host-test")).toEqual({ ok: true });
      });
      act(() => {
        authority.finishReturnDamping();
      });
      await waitForEditorReady();
      await waitFor(() => {
        expect(
          desktopUpdate.mock.calls.filter(([patch]) =>
            patch.landingDraftEdits?.some(
              (edit) =>
                edit.kind === "confirm-recovery" && edit.draftId === draftId,
            ),
          ),
        ).toHaveLength(1);
      });
      expect(mocks.projectHostDraftFocus).not.toHaveBeenCalled();
      expect(runtime.store.getState().contentRevision).toBe(recoveryRevision);
      expect(runtime.pendingHostProjection()).toBeNull();
      act(() => draftRuntimeRegistry.flush(draftId));
      const rowAfterFirstReturn = useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === draftId);
      expect(rowAfterFirstReturn).toMatchObject({
        content: bodyB,
        generation: recovered.generation,
        syncedGeneration: recovered.generation,
      });
      const firstReturnWrite = collectDraftMirrorDirtyWrites("host-test").find(
        (entry) => entry.write.draftId === draftId,
      );

      act(() => {
        authority.goCold("host-test");
      });
      expect(screen.queryByTestId("composer-editor")).toBeNull();
      focusSentinel.focus();
      mocks.projectHostDraftFocus.mockClear();
      act(() => {
        authority.connectComputer("host-test");
      });
      await act(async () => {
        expect(await authority.activate("host-test")).toEqual({ ok: true });
      });
      act(() => {
        authority.finishReturnDamping();
      });
      await waitForEditorReady();
      act(() => draftRuntimeRegistry.flush(draftId));

      const rowAfterSecondReturn = useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === draftId);
      const nextWrite = collectDraftMirrorDirtyWrites("host-test").find(
        (entry) => entry.write.draftId === draftId,
      );
      expect.soft(rowAfterSecondReturn).toMatchObject({
        content: bodyB,
        generation: recovered.generation,
        syncedGeneration: recovered.generation,
      });
      expect.soft(nextWrite).toEqual(firstReturnWrite);
      expect
        .soft(
          desktopUpdate.mock.calls.filter(([patch]) =>
            patch.landingDraftEdits?.some(
              (edit) =>
                edit.kind === "confirm-recovery" && edit.draftId === draftId,
            ),
          ),
        )
        .toHaveLength(1);
      expect.soft(mocks.projectHostDraftFocus).not.toHaveBeenCalled();
      expect
        .soft(runtime.store.getState().contentRevision)
        .toBe(recoveryRevision);
    } finally {
      focusSentinel.remove();
    }
  });

  it("shows a changed host body after moving the caret and sends edits from it", async () => {
    resetDraftMirrorCoordinatorForTests();
    bindLandingAdoptionHost("host-test");
    const draftId = "mounted-landing-draft";
    const localContent = typed("local body");
    const hostContent = typed("host body");
    await applyIncomingDraftDocument(landingDocument(draftId, 1, localContent));

    render(
      <LandingComposer
        draftId={draftId}
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    await waitForEditorReady();
    const editor = screen.getByRole("textbox", {
      name: "Ask Traycer anything. @ mention for context",
    });
    const handle = mocks.capturedHandle.current;
    if (handle === null) throw new Error("the landing editor is not mounted");
    act(() => handle.focusAtEnd("hold-view"));
    await waitFor(() => {
      const draft = useLandingDraftStore
        .getState()
        .drafts.find((entry) => entry.id === draftId);
      expect(draft?.selection).not.toEqual({ from: 1, to: 1 });
    });
    await applyIncomingDraftDocument(landingDocument(draftId, 2, hostContent));

    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((entry) => entry.id === draftId)?.content,
    ).toEqual(hostContent);
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((entry) => entry.id === draftId)?.selection,
    ).toEqual({ from: 1, to: 1 });
    expect(editorDocument()).toEqual(hostContent);
    await userEvent.type(editor, " typed");
    act(() => draftRuntimeRegistry.flush(draftId));
    await waitFor(() => {
      expect(
        useLandingDraftStore
          .getState()
          .drafts.find((entry) => entry.id === draftId)?.content,
      ).toEqual(editorDocument());
    });
    expect(
      JSON.stringify(collectDraftMirrorDirtyWrites("host-test")),
    ).toContain("host body typed");
  });

  it("projects a failed-save batch body before the next edit", async () => {
    resetDraftMirrorCoordinatorForTests();
    bindLandingAdoptionHost("host-test");
    const draftId = "mounted-landing-batch-storage-retry";
    const bodyA = typed("body before host update");
    const bodyB = typed("accepted host body");
    await applyIncomingDraftDocument(landingDocument(draftId, 1, bodyA));

    render(
      <DraftSurfaceProvider draftId={draftId}>
        <LandingComposer
          draftId={draftId}
          pendingCreateId={null}
          initialSettings={null}
          workspaceControls={() => null}
        />
      </DraftSurfaceProvider>,
    );
    await waitForEditorReady();
    const editor = screen.getByRole("textbox", {
      name: "Ask Traycer anything. @ mention for context",
    });
    expect(editorDocument()).toEqual(bodyA);

    const storageFailure = new Error("landing localStorage write failed");
    const originalSetItem = window.localStorage.setItem.bind(
      window.localStorage,
    );
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem");
    let refusedWrite = false;
    setItemSpy.mockImplementation((key, value) => {
      if (key === LANDING_DRAFT_PERSIST_KEY && !refusedWrite) {
        refusedWrite = true;
        throw storageFailure;
      }
      originalSetItem(key, value);
    });

    try {
      const failedHostB = landingDocument(draftId, 2, bodyB);
      const failedResult = applyLandingHostDocuments([failedHostB]);
      setItemSpy.mockRestore();
      expect(refusedWrite).toBe(true);
      expect(failedResult).toHaveLength(1);
      expect(failedResult[0]).toEqual({ error: storageFailure });
      expect(
        useLandingDraftStore
          .getState()
          .drafts.find((draft) => draft.id === draftId),
      ).toMatchObject({ hostRevision: 2, content: bodyB, generation: 0 });
      await waitFor(() => expect(editorDocument()).toEqual(bodyB));

      await userEvent.type(editor, " typed");
      act(() => draftRuntimeRegistry.flush(draftId));
      const visibleDocument = editorDocument();
      expect(
        useLandingDraftStore
          .getState()
          .drafts.find((draft) => draft.id === draftId)?.content,
      ).toEqual(visibleDocument);
      const nextWrite = collectDraftMirrorDirtyWrites("host-test").find(
        (entry) => entry.write.draftId === draftId,
      )?.write;
      if (nextWrite?.kind !== "landing")
        throw new Error("expected the mounted landing draft write");
      expect(nextWrite.portable.content).toEqual(visibleDocument);
      expect(nextWrite.portable.content).toEqual(
        typed("accepted host body typed"),
      );
    } finally {
      setItemSpy.mockRestore();
    }
  });

  it("applies a host body received before editor readiness over a null mount selection", async () => {
    resetDraftMirrorCoordinatorForTests();
    bindLandingAdoptionHost("host-test");
    const draftId = "landing-host-update-before-ready";
    const initialBase = landingDocument(draftId, 1, typed("body B"));
    const initial = {
      ...initialBase,
      portable: { ...initialBase.portable, selection: null },
    };
    await applyIncomingDraftDocument(initial);
    mocks.deferEditorReady = true;

    const mounted = render(
      <LandingComposer
        draftId={draftId}
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    await waitFor(() => {
      expect(screen.getByTestId("composer-editor")).toBeTruthy();
      expect(mocks.capturedHandle.current).not.toBeNull();
      expect(mocks.deferredEditorReady).not.toBeNull();
    });
    expect(mocks.capturedHandle.current?.isReady()).toBe(false);
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === draftId)?.selection,
    ).toBeNull();

    const accepted = landingDocument(draftId, 2, typed("body C"));
    const acceptedSelection = { from: 5, to: 5 };
    await applyIncomingDraftDocument({
      ...accepted,
      portable: { ...accepted.portable, selection: acceptedSelection },
    });
    expect(JSON.stringify(editorDocument())).toContain("body B");
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === draftId)?.selection,
    ).toEqual(acceptedSelection);

    const ready = mocks.deferredEditorReady;
    mocks.deferEditorReady = false;
    if (ready === null) throw new Error("expected deferred editor readiness");
    act(() => ready());
    await waitFor(() => {
      expect(JSON.stringify(editorDocument())).toContain("body C");
      expect(mocks.capturedHandle.current?.isReady()).toBe(true);
    });
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === draftId)?.selection,
    ).toEqual(acceptedSelection);

    const editor = screen.getByRole("textbox", {
      name: "Ask Traycer anything. @ mention for context",
    });
    await userEvent.type(editor, " typed");
    act(() => draftRuntimeRegistry.flush(draftId));
    expect(
      JSON.stringify(collectDraftMirrorDirtyWrites("host-test")),
    ).toContain("body C typed");

    mounted.unmount();
    render(
      <LandingComposer
        draftId={draftId}
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    await waitForEditorReady();
    expect(JSON.stringify(editorDocument())).toContain("body C typed");
    await userEvent.type(
      screen.getByRole("textbox", {
        name: "Ask Traycer anything. @ mention for context",
      }),
      " again",
    );
    act(() => draftRuntimeRegistry.flush(draftId));
    expect(
      JSON.stringify(collectDraftMirrorDirtyWrites("host-test")),
    ).toContain("body C typed again");
  });

  it("places a null host caret at the end of the paragraph appended after a changed list", async () => {
    resetDraftMirrorCoordinatorForTests();
    bindLandingAdoptionHost("host-test");
    const draftId = "landing-host-list-with-null-caret";
    const initialBase = landingDocument(draftId, 1, typed("body A"));
    const initial = {
      ...initialBase,
      portable: { ...initialBase.portable, selection: null },
    };
    await applyIncomingDraftDocument(initial);
    mocks.deferEditorReady = true;

    render(
      <LandingComposer
        draftId={draftId}
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    await waitFor(() => {
      expect(screen.getByTestId("composer-editor")).toBeTruthy();
      expect(mocks.capturedHandle.current?.isReady()).toBe(false);
      expect(mocks.deferredEditorReady).not.toBeNull();
    });

    const hostList = orderedListContent("host list body");
    const acceptedBase = landingDocument(draftId, 2, hostList);
    await applyIncomingDraftDocument({
      ...acceptedBase,
      portable: { ...acceptedBase.portable, selection: null },
    });
    expect(editorDocument()).toEqual(initial.portable.content);

    const ready = mocks.deferredEditorReady;
    mocks.deferEditorReady = false;
    if (ready === null) throw new Error("expected deferred editor readiness");
    act(() => ready());
    await waitForEditorReady();

    const editor = editorOf(
      screen.getByRole("textbox", {
        name: "Ask Traycer anything. @ mention for context",
      }),
    );
    const mountedContent = editorDocument();
    expect(mountedContent.content?.map((node) => node.type)).toEqual([
      "orderedList",
      "paragraph",
    ]);
    expect(mountedContent.content?.[0]?.type).toBe("orderedList");
    expect(JSON.stringify(mountedContent.content?.[0])).toContain(
      "host list body",
    );
    expect(mountedContent.content?.at(-1)).toMatchObject({
      type: "paragraph",
    });
    expect(mountedContent.content?.at(-1)?.content).toBeUndefined();
    expect(editor.state.selection.empty).toBe(true);
    expect(editor.state.selection.$from.parent.type.name).toBe("paragraph");
    expect(editor.state.selection.$from.parent.content.size).toBe(0);
    expect(editor.state.selection.from).toBe(editor.state.doc.content.size - 1);
    act(() => draftRuntimeRegistry.flush(draftId));
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === draftId),
    ).toMatchObject({ content: hostList, selection: null, hostRevision: 2 });
    expect(collectDraftMirrorDirtyWrites("host-test")).toEqual([]);
  });

  it("applies the final caret from a batched A-to-B-to-A host listing without changing Send validity", async () => {
    resetDraftMirrorCoordinatorForTests();
    bindLandingAdoptionHost("host-test");
    const draftId = "landing-host-caret-only";
    await applyIncomingDraftDocument(
      landingDocument(draftId, 1, typed("stable host body")),
    );
    render(
      <LandingComposer
        draftId={draftId}
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    await waitForEditorReady();
    const runtime = draftRuntimeRegistry.getOrHydrate(draftId);
    const handle = mocks.capturedHandle.current;
    if (runtime === null || handle === null)
      throw new Error("expected the mounted landing runtime and editor");
    const contentRevision = runtime.store.getState().contentRevision;
    const editorGeneration = handle.draftGeneration();
    const attempt = runtime.startSubmission(
      {
        refKey: "landing-host-caret-only",
        activeItemId: null,
        focusedRefKey: null,
        layoutRevision: "layout-1",
      },
      null,
    );
    if (attempt === null) throw new Error("expected a pending Send attempt");
    act(() => handle.focusAtEnd("hold-view"));
    const editorElement = screen.getByRole("textbox", {
      name: "Ask Traycer anything. @ mention for context",
    });
    await waitFor(() => {
      expect(editorOf(editorElement).state.selection.from).toBeGreaterThan(4);
    });

    const finalSelection = { from: 4, to: 4 };
    const firstA = landingDocument(draftId, 2, typed("stable host body"));
    const intermediateB = landingDocument(
      draftId,
      3,
      typed("intermediate host body"),
    );
    const finalA = landingDocument(draftId, 4, typed("stable host body"));
    act(() => {
      expect(
        applyLandingHostDocuments([
          firstA,
          intermediateB,
          {
            ...finalA,
            lastTouchedAt: 20,
            portable: { ...finalA.portable, selection: finalSelection },
          },
        ]),
      ).toEqual([{ taken: true }, { taken: true }, { taken: true }]);
    });

    expect(editorOf(editorElement).state.selection.from).toBe(
      finalSelection.from,
    );
    expect(editorOf(editorElement).state.selection.to).toBe(finalSelection.to);
    expect(runtime.canStartCreate(attempt)).toBe(true);
    expect(runtime.store.getState().contentRevision).toBe(contentRevision);
    expect(handle.draftGeneration()).toBe(editorGeneration);
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === draftId),
    ).toMatchObject({ lastTouchedAt: 20, generation: 0, syncedGeneration: 0 });
    expect(collectDraftMirrorDirtyWrites("host-test")).toEqual([]);
    expect(runtime.finishSubmission(attempt)).toBe(true);
  });

  it("matches the mounted legacy caret control after a forced host echo", async () => {
    resetDraftMirrorCoordinatorForTests();
    bindLandingAdoptionHost("host-test");
    const draftId = "landing-legacy-host-caret";
    const legacyA = legacyAttachmentGroupContent("abcdef");
    const initialBase = landingDocument(draftId, 1, legacyA);
    await applyIncomingDraftDocument({
      ...initialBase,
      portable: {
        ...initialBase.portable,
        selection: { from: 7, to: 7 },
      },
    });
    const seededRow = useLandingDraftStore
      .getState()
      .drafts.find((draft) => draft.id === draftId);
    expect(seededRow).toMatchObject({
      content: legacyA,
      selection: { from: 7, to: 7 },
      lastTouchedAt: initialBase.lastTouchedAt,
      hostRevision: 1,
      generation: seededRow?.syncedGeneration,
    });
    render(
      <LandingComposer
        draftId={draftId}
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    await waitForEditorReady();
    const editorElement = screen.getByRole("textbox", {
      name: "Ask Traycer anything. @ mention for context",
    });
    const handle = mocks.capturedHandle.current;
    if (handle === null) throw new Error("the landing editor is not mounted");
    const initialSelection = editorOf(editorElement).state.selection;
    const initialControlCaret = initialSelection.from;
    const initialText = initialSelection.$from.parent.textContent;
    const textBeforeCaret = initialSelection.$from.parent.textBetween(
      0,
      initialSelection.$from.parentOffset,
      "",
      "",
    );
    expect(initialText).toBe("abcdef");
    expect(initialControlCaret).not.toBe(7);
    expect(editorOf(editorElement).state.selection.to).toBe(
      initialControlCaret,
    );

    const firstA = landingDocument(draftId, 2, legacyA);
    const intermediateB = landingDocument(
      draftId,
      3,
      typed("intermediate body B"),
    );
    const finalABase = landingDocument(draftId, 4, legacyA);
    act(() => {
      expect(
        applyLandingHostDocuments([
          firstA,
          intermediateB,
          {
            ...finalABase,
            lastTouchedAt: 40,
            portable: {
              ...finalABase.portable,
              selection: { from: 7, to: 7 },
            },
          },
        ]),
      ).toEqual([{ taken: true }, { taken: true }, { taken: true }]);
    });
    const acceptedFinalRow = useLandingDraftStore
      .getState()
      .drafts.find((draft) => draft.id === draftId);
    expect(acceptedFinalRow).toMatchObject({
      content: legacyA,
      selection: { from: 7, to: 7 },
      lastTouchedAt: 40,
      hostRevision: 4,
      generation: acceptedFinalRow?.syncedGeneration,
    });

    expect
      .soft(editorOf(editorElement).state.selection.from)
      .toBe(initialControlCaret);
    expect
      .soft(editorOf(editorElement).state.selection.to)
      .toBe(initialControlCaret);
    act(() => handle.focus());
    await userEvent.keyboard("!");
    act(() => draftRuntimeRegistry.flush(draftId));
    const write = collectDraftMirrorDirtyWrites("host-test").find(
      (entry) => entry.write.draftId === draftId,
    );
    if (write === undefined || write.write.kind !== "landing")
      throw new Error("expected the landing draft's next mirror write");
    const expectedText = `${textBeforeCaret}!${initialText.slice(textBeforeCaret.length)}`;
    expect
      .soft(JSON.stringify(write.write.portable.content))
      .toContain(expectedText);
    expect(write.write.portable.content).toEqual(handle.getJSON());
    expect(write.write.portable.selection).toEqual({
      from: initialControlCaret + 1,
      to: initialControlCaret + 1,
    });
    expect(write.write.portable.selection).toEqual({
      from: editorOf(editorElement).state.selection.from,
      to: editorOf(editorElement).state.selection.to,
    });
  });

  it("projects a batched recovery echo at readiness without local caret recency", async () => {
    resetDraftMirrorCoordinatorForTests();
    bindLandingAdoptionHost("host-test");
    const draftId = "landing-recovery-listing-before-ready";
    const bodyA = typed("pre-recovery host body A");
    const bodyB = typed("recovered host body B");
    const initialBase = landingDocument(draftId, 1, bodyA);
    const initial = {
      ...initialBase,
      portable: { ...initialBase.portable, selection: null },
    };
    await applyIncomingDraftDocument(initial);
    mocks.deferEditorReady = true;

    render(
      <DraftSurfaceProvider draftId={draftId}>
        <LandingComposer
          draftId={draftId}
          pendingCreateId={null}
          initialSettings={null}
          workspaceControls={() => null}
        />
      </DraftSurfaceProvider>,
    );
    await waitFor(() => {
      expect(screen.getByTestId("composer-editor")).toBeTruthy();
      expect(mocks.capturedHandle.current).not.toBeNull();
      expect(mocks.deferredEditorReady).not.toBeNull();
    });
    const runtime = draftRuntimeRegistry.getOrHydrate(draftId);
    const handle = mocks.capturedHandle.current;
    if (runtime === null || handle === null)
      throw new Error("expected the mounted landing runtime and editor");
    expect(runtime.attached()).toBe(true);
    const editorGeneration = handle.draftGeneration();
    const recoveryConfirmed = vi.fn();
    expect(
      runtime.applyRecoveryUpgrade(
        landingDraftContentFingerprint(bodyA),
        bodyB,
        recoveryConfirmed,
      ),
    ).toBe(true);
    const recoveryRevision = runtime.store.getState().contentRevision;
    const intermediateC = landingDocument(
      draftId,
      2,
      typed("intermediate host body C"),
    );
    const hostBBase = landingDocument(draftId, 3, bodyB);
    const hostB = {
      ...hostBBase,
      lastTouchedAt: 20,
      portable: {
        ...hostBBase.portable,
        selection: null,
      },
    };
    const focusSentinel = document.createElement("button");
    document.body.appendChild(focusSentinel);
    focusSentinel.focus();

    expect(applyLandingHostDocuments([intermediateC, hostB])).toEqual([
      { taken: true },
      { taken: true },
    ]);
    expect(recoveryConfirmed).not.toHaveBeenCalled();
    expect(runtime.store.getState().contentRevision).toBe(recoveryRevision);
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === draftId),
    ).toMatchObject({ lastTouchedAt: 20, generation: 0, syncedGeneration: 0 });

    const ready = mocks.deferredEditorReady;
    mocks.deferEditorReady = false;
    if (ready === null) throw new Error("expected deferred editor readiness");
    act(() => ready());

    await waitFor(() => {
      expect(recoveryConfirmed).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(editorDocument())).toContain(
        "recovered host body B",
      );
    });
    expect(handle.draftGeneration()).toBe(editorGeneration + 1);
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === draftId)?.selection,
    ).toBeNull();
    expect(document.activeElement).toBe(focusSentinel);
    expect(runtime.store.getState().contentRevision).toBe(recoveryRevision);
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === draftId),
    ).toMatchObject({ lastTouchedAt: 20, generation: 0, syncedGeneration: 0 });
    focusSentinel.remove();
  });
});

describe("paste and drop on a Start page waiting for its host", () => {
  beforeEach(() => {
    mocks.localHostId = "host-test";
    mocks.placementClient = putOnlyRequester(mocks.putBlob);
    mocks.putBlob.mockResolvedValue({ ok: true });
    mocks.resolveDroppedFilePaths.mockResolvedValue(["/repo/notes.pdf"]);
    mocks.readNativeClipboardFilePaths.mockResolvedValue([]);
  });

  function awaitingTree(startPageAwaitingHost: boolean): ReactElement {
    return (
      <WindowHostLatches
        startPageAwaitingHost={startPageAwaitingHost}
        hasBeenDefaultHostReady={!startPageAwaitingHost}
      >
        <KeyedLandingComposerHarness />
      </WindowHostLatches>
    );
  }

  it("attaches pasted and dropped images while awaiting host and fires no Starting Traycer… toast", async () => {
    const double = installDecodeOrderDouble();
    render(awaitingTree(true));
    await waitForEditorReady();
    const zone = screen.getByTestId("composer-editor");

    const bytesA = distinctPngBytes(11);
    const hashA = await sha256Hex(bytesA);
    perform(
      "paste",
      zone,
      fileTransfer([new File([bytesA], "pasted.png", { type: "image/png" })]),
    );
    await waitFor(() => expect(double.gates).toHaveLength(1));
    double.gates[0]?.();
    await waitFor(() => expect(setGates.has(hashA)).toBe(true));
    setGates.get(hashA)?.release();
    await waitForPasteToSettle();

    const bytesB = distinctPngBytes(12);
    const hashB = await sha256Hex(bytesB);
    perform(
      "drop",
      zone,
      fileTransfer([new File([bytesB], "dropped.png", { type: "image/png" })]),
    );
    await waitFor(() => expect(double.gates).toHaveLength(2));
    double.gates[1]?.();
    await waitFor(() => expect(setGates.has(hashB)).toBe(true));
    setGates.get(hashB)?.release();
    await waitForPasteToSettle();

    await waitFor(() => {
      expect(
        collectImageAtoms(editorDocument()).map((atom) => atom.hash),
      ).toEqual([hashA, hashB]);
    });
    expect(mocks.toast).not.toHaveBeenCalledWith(HOST_PROGRESS_IDLE_HEADING);
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it.each([
    {
      label: "non-image file paste",
      fire: (zone: HTMLElement) =>
        perform("paste", zone, fileTransfer([pdfFile("notes.pdf")])),
    },
    {
      label: "non-image file drop",
      fire: (zone: HTMLElement) =>
        perform("drop", zone, fileTransfer([pdfFile("notes.pdf")])),
    },
    {
      label: "folder drop",
      fire: (zone: HTMLElement) =>
        performWithEntries(
          "drop",
          zone,
          [folderFile("repo")],
          new Set(["repo"]),
        ),
    },
    {
      label: "file:// URL transfer",
      fire: (zone: HTMLElement) =>
        perform("drop", zone, uriOnlyTransfer("file:///repo/notes.txt")),
    },
    {
      label: "native clipboard file path paste",
      fire: (zone: HTMLElement) => {
        mocks.readNativeClipboardFilePaths.mockResolvedValueOnce([
          "/repo/notes.txt",
        ]);
        perform("paste", zone, emptyTransfer());
      },
    },
  ])(
    "blocks $label while awaiting host, inserts or uploads nothing, and toasts Starting Traycer…",
    async ({ fire }) => {
      render(awaitingTree(true));
      await waitForEditorReady();
      const zone = screen.getByTestId("composer-editor");

      fire(zone);

      await waitFor(() => {
        expect(mocks.toast).toHaveBeenCalledWith(HOST_PROGRESS_IDLE_HEADING);
      });
      expect(typedPathSpans(editorDocument())).toEqual([]);
      expect(attachedFileNames(editorDocument())).toEqual([]);
      expect(mocks.putBlob).not.toHaveBeenCalled();
    },
  );

  it("allows non-image and native clipboard path paste once startPageAwaitingHost becomes false", async () => {
    const view = render(awaitingTree(true));
    await waitForEditorReady();
    const zone = screen.getByTestId("composer-editor");

    mocks.readNativeClipboardFilePaths.mockResolvedValueOnce([
      "/repo/notes.txt",
    ]);
    perform("paste", zone, emptyTransfer());
    await waitFor(() => {
      expect(mocks.toast).toHaveBeenCalledWith(HOST_PROGRESS_IDLE_HEADING);
    });
    expect(typedPathSpans(editorDocument())).toEqual([]);

    mocks.toast.mockClear();
    view.rerender(awaitingTree(false));

    mocks.readNativeClipboardFilePaths.mockResolvedValueOnce([
      "/repo/notes.txt",
    ]);
    perform("paste", zone, emptyTransfer());
    await waitFor(() => {
      expect(typedPathSpans(editorDocument())).toEqual(["/repo/notes.txt"]);
    });

    perform("paste", zone, fileTransfer([pdfFile("notes.pdf")]));
    await waitFor(() => {
      expect(typedPathSpans(editorDocument())).toEqual([
        "/repo/notes.txt",
        "/repo/notes.pdf",
      ]);
    });
    expect(mocks.toast).not.toHaveBeenCalledWith(HOST_PROGRESS_IDLE_HEADING);
  });
});

describe("landing paste lifecycle (real draft-runtime registry + keyed LandingComposer)", () => {
  it("replaces the ordinary composer on the pool and restores its persisted draft when a computer is ready", async () => {
    const authority = mountTestSelectionAuthority({
      hosts: [
        {
          hostId: "host-test",
          kind: "remote",
          teamOwned: false,
          route: "relay" as const,
        },
      ],
      savedPick: "host-test",
      readyComputers: ["host-test"],
    });
    const draftId = useLandingDraftStore.getState().createDraft(null);
    const workspace = {
      path: "/fake/repo",
      name: "fake-repo",
      repoIdentifier: null,
      hostId: "host-test",
    };
    useLandingDraftStore
      .getState()
      .addDraftResolvedFolders(draftId, [workspace]);

    const view = render(
      <LandingComposer
        draftId={draftId}
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    await waitForEditorReady();
    const editor = screen.getByRole("textbox", {
      name: "Ask Traycer anything. @ mention for context",
    });
    await userEvent.type(editor, "fake landing draft");
    await waitFor(() =>
      expect(
        JSON.stringify(useLandingDraftStore.getState().drafts[0]?.content),
      ).toContain("fake landing draft"),
    );
    const savedBytes = window.localStorage.getItem(LANDING_DRAFT_PERSIST_KEY);
    if (savedBytes === null) throw new Error("landing draft was not persisted");
    const savedDraft = useLandingDraftStore
      .getState()
      .drafts.find((draft) => draft.id === draftId);
    if (savedDraft === undefined) throw new Error("landing draft was lost");

    act(() => {
      authority.goCold("host-test");
    });
    expect(
      screen.getByRole("button", { name: "Connect a computer" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("textbox", {
        name: "Ask Traycer anything. @ mention for context",
      }),
    ).toBeNull();

    view.unmount();
    draftRuntimeRegistry.resetForTesting();
    useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
    window.localStorage.setItem(LANDING_DRAFT_PERSIST_KEY, savedBytes);
    vi.resetModules();
    const freshLandingDraftModule =
      await import("@/stores/home/landing-draft-store");
    expect(freshLandingDraftModule.useLandingDraftStore).not.toBe(
      useLandingDraftStore,
    );
    await freshLandingDraftModule.useLandingDraftStore.persist.rehydrate();
    const freshDraft = freshLandingDraftModule.useLandingDraftStore
      .getState()
      .drafts.find((draft) => draft.id === draftId);
    expect(freshDraft?.content).toEqual(savedDraft.content);
    expect(freshDraft?.workspace.folders).toEqual([workspace.path]);

    await useLandingDraftStore.persist.rehydrate();
    const restoredView = render(
      <LandingComposer
        draftId={draftId}
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    act(() => {
      authority.connectComputer("host-test");
      authority.finishReturnDamping();
    });
    await waitForEditorReady();
    expect(
      useLandingDraftStore.getState().drafts[0]?.workspace.folders,
    ).toEqual([workspace.path]);
    expect(
      screen.getByRole("textbox", {
        name: "Ask Traycer anything. @ mention for context",
      }).textContent,
    ).toContain("fake landing draft");
    restoredView.unmount();
  });

  // Pre-mint mount identity: the null→id activeDraftId flip must not remount
  // the editor. Assert DOM node identity survives the first image-atom
  // snapshot that creates the draft (the exact seam the pre-mint fix targets).
  it("preserves the editor DOM node across the null→id activeDraftId flip", async () => {
    render(<KeyedLandingComposerHarness />);
    await waitForEditorReady();

    const editorBefore = screen.getByRole("textbox", {
      name: "Ask Traycer anything. @ mention for context",
    });

    const bytes = bytesOf([8, 8, 8]);
    pasteComposerContent(imageOnlyContent(bytesToBase64(bytes), "stable.png"));

    await waitFor(() => {
      expect(useLandingDraftStore.getState().activeDraftId).not.toBeNull();
    });

    const editorAfter = screen.getByRole("textbox", {
      name: "Ask Traycer anything. @ mention for context",
    });
    expect(editorAfter).toBe(editorBefore);
  });

  // Seam 1: null-bound paste → pre-minted draft create (no remount) →
  // pending survives → resolve write → hash-only in editor, draft store, and
  // both serializers.
  it("null-bound mixed paste creates a draft without remounting and converges to hash-only everywhere", async () => {
    // localStorage is only written when NO desktop bridge is installed
    // (`setLandingDraftDesktopProjectionBridge` disables local persistence).
    // Exercise localStorage first, then the desktop seam, then settle.
    const bytes1 = bytesOf([1, 1, 1]);
    const bytes2 = bytesOf([2, 2, 2]);
    const hash1 = await sha256Hex(bytes1);
    const hash2 = await sha256Hex(bytes2);

    render(<KeyedLandingComposerHarness />);
    await waitForEditorReady();

    pasteComposerContent(
      mixedContent(bytesToBase64(bytes1), bytesToBase64(bytes2)),
    );

    // Synchronous draft creation for image-bearing null-bound edit.
    await waitFor(() => {
      expect(useLandingDraftStore.getState().activeDraftId).not.toBeNull();
    });
    const draftId = useLandingDraftStore.getState().activeDraftId;
    expect(draftId).not.toBeNull();

    // The pre-minted id becomes the draft's real id (no remount): the
    // in-memory draft is written directly from the live edit and keeps the
    // still-pending b64 nodes verbatim (canonical in-memory content).
    await waitFor(() => {
      const draft = useLandingDraftStore
        .getState()
        .drafts.find((entry) => entry.id === draftId);
      const atoms = collectImageAtoms(draft?.content ?? emptyDoc());
      expect(atoms).toHaveLength(2);
      expect(atoms.every((atom) => atom.b64content !== null)).toBe(true);
      expect(atoms.every((atom) => atom.hash === null)).toBe(true);
    });

    // Seam 2a (localStorage partialize while pending): drops still-pending nodes.
    await waitFor(() => {
      const raw = window.localStorage.getItem(LANDING_DRAFT_PERSIST_KEY);
      expect(raw).not.toBeNull();
      expect(serializedHasStringB64(raw)).toBe(false);
      // Pending-only paste: both images stripped → no imageAttachment remains.
      expect(raw).not.toContain("imageAttachment");
    });

    // Seam 2b (desktop projection while pending): same strip.
    // Installing the bridge disables further localStorage writes (desktop mode).
    const desktopPatches: DesktopPerWindowStatePatch[] = [];
    setLandingDraftDesktopProjectionBridge({
      update: (patch) => {
        desktopPatches.push(patch);
        return Promise.resolve();
      },
      flush: () => Promise.resolve(),
      dispose: () => undefined,
    });
    // Touch the draft so the store subscription projects outbound.
    const pendingContent = useLandingDraftStore
      .getState()
      .drafts.find((entry) => entry.id === draftId)?.content;
    expect(pendingContent).toBeDefined();
    useLandingDraftStore.getState().setDraftContent(
      draftId ?? "",
      {
        type: "doc",
        content: [
          ...(pendingContent?.content ?? []),
          {
            type: "paragraph",
            content: [{ type: "text", text: "Project pending paste" }],
          },
        ],
      },
      null,
    );
    await waitFor(() => {
      expect(desktopPatches.length).toBeGreaterThan(0);
    });
    const latestDesktop = latestProjectedContent(desktopPatches);
    expect(serializedHasStringB64(JSON.stringify(latestDesktop ?? {}))).toBe(
      false,
    );
    expect(JSON.stringify(latestDesktop)).toContain("Project pending paste");
    expect(JSON.stringify(latestDesktop)).not.toContain("imageAttachment");

    // Submit stays gated while ingest is in flight (across the flip).
    await waitFor(() => {
      expect(
        screen.getByTestId("lifecycle-attachment-pending").textContent,
      ).toBe("true");
    });

    // Release durable writes (order reversed) and wait for rewrite.
    await waitFor(() => {
      expect(setGates.has(hash1)).toBe(true);
      expect(setGates.has(hash2)).toBe(true);
    });
    setGates.get(hash2)?.release();
    setGates.get(hash1)?.release();

    // Live per-draft runtime mirror (replaces the deleted global
    // `useLandingComposerStore`) converges synchronously with the editor.
    await waitFor(() => {
      const atoms = collectImageAtoms(
        draftRuntimeRegistry.getOrHydrate(draftId)?.store.getState().content ??
          emptyDoc(),
      );
      expect(atoms.map((atom) => atom.hash)).toEqual([hash1, hash2]);
      expect(atoms.every((atom) => atom.b64content === null)).toBe(true);
    });

    // Draft store (after debounce flush) holds hash-only.
    await act(async () => {
      draftRuntimeRegistry.flush(draftId);
      await Promise.resolve();
    });
    await waitFor(() => {
      const draft = useLandingDraftStore
        .getState()
        .drafts.find((entry) => entry.id === draftId);
      const atoms = collectImageAtoms(draft?.content ?? emptyDoc());
      expect(atoms.map((atom) => atom.hash)).toEqual([hash1, hash2]);
      expect(atoms.every((atom) => atom.b64content === null)).toBe(true);
    });

    // Desktop projection after settle is hash-only (no string b64 payload).
    await waitFor(() => {
      const projected = latestProjectedContent(desktopPatches);
      const text = JSON.stringify(projected ?? {});
      expect(text).toContain(hash1);
      expect(text).toContain(hash2);
      expect(serializedHasStringB64(text)).toBe(false);
    });

    // localStorage after settle: re-enable local persistence (drop bridge) and
    // force one write so the partialize path records the hash-only draft.
    setLandingDraftDesktopProjectionBridge(null);
    const settledContent = useLandingDraftStore
      .getState()
      .drafts.find((entry) => entry.id === draftId)?.content;
    useLandingDraftStore
      .getState()
      .setDraftContent(draftId ?? "", settledContent ?? emptyDoc(), null);
    await waitFor(() => {
      const raw = window.localStorage.getItem(LANDING_DRAFT_PERSIST_KEY);
      expect(raw).toContain(hash1);
      expect(raw).toContain(hash2);
      expect(serializedHasStringB64(raw)).toBe(false);
    });

    await waitFor(() => {
      expect(
        screen.getByTestId("lifecycle-attachment-pending").textContent,
      ).toBe("false");
    });

    // Editor handle converges too (read-back path through the live runtime).
    const handle = mocks.capturedHandle.current;
    expect(handle).not.toBeNull();
    const editorAtoms = collectImageAtoms(handle?.getJSON() ?? emptyDoc());
    expect(editorAtoms.map((atom) => atom.hash)).toEqual([hash1, hash2]);
  });

  it("null-bound image-only paste creates a draft without remounting and converges hash-only", async () => {
    const bytes = bytesOf([9, 9, 9]);
    const hash = await sha256Hex(bytes);

    render(<KeyedLandingComposerHarness />);
    await waitForEditorReady();

    pasteComposerContent(imageOnlyContent(bytesToBase64(bytes), "only.png"));

    await waitFor(() => {
      expect(useLandingDraftStore.getState().activeDraftId).not.toBeNull();
    });
    const draftId = useLandingDraftStore.getState().activeDraftId;

    await waitFor(() => {
      const draft = useLandingDraftStore
        .getState()
        .drafts.find((entry) => entry.id === draftId);
      const atoms = collectImageAtoms(draft?.content ?? emptyDoc());
      expect(atoms).toHaveLength(1);
      expect(atoms[0]?.b64content).not.toBeNull();
      expect(atoms[0]?.hash).toBeNull();
    });

    await waitFor(() => expect(setGates.has(hash)).toBe(true));
    setGates.get(hash)?.release();

    await waitFor(() => {
      const atoms = collectImageAtoms(
        draftRuntimeRegistry.getOrHydrate(draftId)?.store.getState().content ??
          emptyDoc(),
      );
      expect(atoms).toHaveLength(1);
      expect(atoms[0]?.hash).toBe(hash);
      expect(atoms[0]?.b64content).toBeNull();
    });
  });

  it("keeps a pasted image whose draft another draft was opened over before the debounce flush, listed in the Drafts control, with one open draft once it settles", async () => {
    const bytes = bytesOf([7, 7, 7]);
    const hash = await sha256Hex(bytes);
    const first = useLandingDraftStore.getState().createDraft(null);

    render(<OpenDraftsHarness />);
    await waitForEditorReady();
    pasteComposerContent(imageOnlyContent(bytesToBase64(bytes), "held.png"));
    // The image is being stored: the editor's live snapshot is ahead of the
    // stored draft, and the debounce has not flushed it.
    await waitFor(() => expect(setGates.has(hash)).toBe(true));

    const second = useLandingDraftStore.getState().createDraft(null);

    expect(
      useLandingDraftStore
        .getState()
        .drafts.filter(isOpenLandingDraft)
        .map(({ id }) => id)
        .sort(),
    ).toEqual([first, second].sort());

    await act(async () => {
      setGates.get(hash)?.release();
      await Promise.resolve();
    });
    await act(async () => {
      draftRuntimeRegistry.flushAll();
      await Promise.resolve();
    });
    const storedHashes = (draftId: string) =>
      collectImageAtoms(
        useLandingDraftStore.getState().drafts.find((d) => d.id === draftId)
          ?.content ?? emptyDoc(),
      ).map((atom) => atom.hash);
    await waitFor(() => expect(storedHashes(first)).toEqual([hash]));
    await waitFor(() =>
      expect(
        useLandingDraftStore
          .getState()
          .drafts.filter(isOpenLandingDraft)
          .map(({ id }) => id),
      ).toEqual([second]),
    );

    // A reload: the image is in the saved draft, which the control lists.
    const saved = window.localStorage.getItem(LANDING_DRAFT_PERSIST_KEY);
    if (saved === null) throw new Error("expected the saved drafts");
    cleanup();
    draftRuntimeRegistry.resetForTesting();
    useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
    window.localStorage.setItem(LANDING_DRAFT_PERSIST_KEY, saved);
    await useLandingDraftStore.persist.rehydrate();

    expect(storedHashes(first)).toEqual([hash]);
    expect(
      listDraftInventory({
        scope: {
          surface: "landing",
          activeDraftId: useLandingDraftStore.getState().activeDraftId,
        },
        filter: "current",
        landing: useLandingDraftStore.getState().drafts,
        composer: {},
        newChat: {},
        openChatDraftKeys: new Set(),
        liveSessionHostIds: new Set(),
      }).map(({ id }) => id),
    ).toContain(first);
    expect(
      useLandingDraftStore.getState().drafts.filter(isOpenLandingDraft),
    ).toHaveLength(1);
  });

  it("leaves a non-storable format INLINE and stores no bytes for it", async () => {
    // The landing composer long carried its own copy of the pending-image
    // ingest, and that copy had no notion of a storable format: it started a
    // store job for any decodable image, so a pasted BMP was hashed here and
    // then refused by the host's writer, while its budget reservation was taken
    // and never released.
    //
    // The shared hook's rule - a format the host refuses stays INLINE, reserves
    // nothing and starts no job - is what this asserts on the landing surface.
    const bytes = bytesOf([7, 7, 7]);
    const hash = await sha256Hex(bytes);

    render(<KeyedLandingComposerHarness />);
    await waitForEditorReady();

    pasteComposerContent(nonStorableContent(bytesToBase64(bytes)));

    await waitFor(() => {
      expect(useLandingDraftStore.getState().activeDraftId).not.toBeNull();
    });
    const draftId = useLandingDraftStore.getState().activeDraftId;

    // The DISCRIMINATOR, and the reason this is not merely a same-tick read:
    // an ingest job in flight holds the pending indicator true, and this test
    // releases no gate, so a BMP job that wrongly started would hold it true
    // until this `waitFor` gave up. Settling to "false" is therefore positive
    // evidence that no job is outstanding - not just that none had registered
    // yet when the assertion ran.
    await waitFor(() => {
      expect(
        screen.getByTestId("lifecycle-attachment-pending").textContent,
      ).toBe("false");
    });

    // And nothing reached the store under its hash. `setGates` records every
    // `LandingImageWrite.put` that got that far, so an entry here would mean a job ran.
    expect(setGates.has(hash)).toBe(false);

    // Inline is the ACCEPTED outcome, not a rejection: the draft still sends
    // this image, just not hash-only.
    const atoms = collectImageAtoms(
      draftRuntimeRegistry.getOrHydrate(draftId)?.store.getState().content ??
        emptyDoc(),
    );
    expect(atoms).toHaveLength(1);
    expect(atoms[0]?.b64content).not.toBeNull();
    expect(atoms[0]?.hash).toBeNull();
  });

  // Seam 2 standalone (also covered above while pending): partialize + desktop.
  it("serialization seams strip pending b64 while the in-memory draft keeps it", async () => {
    const desktopPatches: DesktopPerWindowStatePatch[] = [];
    setLandingDraftDesktopProjectionBridge({
      update: (patch) => {
        desktopPatches.push(patch);
        return Promise.resolve();
      },
      flush: () => Promise.resolve(),
      dispose: () => undefined,
    });

    const bytes = bytesOf([3, 3, 3]);
    render(<KeyedLandingComposerHarness />);
    await waitForEditorReady();
    pasteComposerContent(imageOnlyContent(bytesToBase64(bytes), "pending.png"));

    await waitFor(() => {
      expect(useLandingDraftStore.getState().drafts).toHaveLength(1);
      const atoms = collectImageAtoms(
        useLandingDraftStore.getState().drafts[0]?.content ?? emptyDoc(),
      );
      expect(atoms[0]?.b64content).not.toBeNull();
    });

    // In-memory keeps a real string b64 payload.
    const inMemoryAtoms = collectImageAtoms(
      useLandingDraftStore.getState().drafts[0]?.content ?? emptyDoc(),
    );
    expect(inMemoryAtoms[0]?.b64content).not.toBeNull();

    // localStorage partialize strips the pending node entirely.
    await waitFor(() => {
      const raw = window.localStorage.getItem(LANDING_DRAFT_PERSIST_KEY);
      expect(raw).not.toBeNull();
      expect(serializedHasStringB64(raw)).toBe(false);
      expect(raw).not.toContain("imageAttachment");
    });

    // Desktop projection strips the pending node entirely.
    const outbound = latestProjectedContent(desktopPatches);
    expect(serializedHasStringB64(JSON.stringify(outbound ?? {}))).toBe(false);
    expect(JSON.stringify(outbound ?? {})).not.toContain("imageAttachment");
  });

  // Seam 3: unmount mid-ingest → remount restarts job, stays gated, converges.
  it("unmount mid-ingest remount restarts ingest, gates submit, and converges", async () => {
    const bytes = bytesOf([4, 4, 4]);
    const hash = await sha256Hex(bytes);

    const view = render(<KeyedLandingComposerHarness />);
    await waitForEditorReady();
    pasteComposerContent(imageOnlyContent(bytesToBase64(bytes), "mid.png"));

    await waitFor(() => {
      expect(useLandingDraftStore.getState().activeDraftId).not.toBeNull();
    });
    const draftId = useLandingDraftStore.getState().activeDraftId;

    // Hold the durable write open so remount must start a NEW job.
    await waitFor(() => expect(setGates.has(hash)).toBe(true));
    expect(screen.getByTestId("lifecycle-attachment-pending").textContent).toBe(
      "true",
    );

    // Full unmount of the keyed composer (navigate-away).
    view.unmount();
    // Aborting the first mount schedules reclaim; keep that as a spy only so
    // we don't race a deleting sweep against the still-pending remount.
    mocks.scheduleLandingImageReconcile.mockClear();

    // Remount on the same draft id (navigate-back) — the registry runtime
    // (and the real draft store it mirrors) still holds the pending b64 node.
    render(
      <LandingComposer
        key={draftId}
        draftId={draftId}
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    await waitForEditorReady();

    await waitFor(() => {
      const atoms = collectImageAtoms(
        draftRuntimeRegistry.getOrHydrate(draftId)?.store.getState().content ??
          emptyDoc(),
      );
      expect(atoms).toHaveLength(1);
      expect(atoms[0]?.b64content).not.toBeNull();
    });
    await waitFor(() => {
      expect(
        screen.getByTestId("lifecycle-attachment-pending").textContent,
      ).toBe("true");
    });

    // Remount re-entry started a new image write flight; release it.
    await waitFor(() => expect(setGates.has(hash)).toBe(true));
    setGates.get(hash)?.release();

    await waitFor(() => {
      const atoms = collectImageAtoms(
        draftRuntimeRegistry.getOrHydrate(draftId)?.store.getState().content ??
          emptyDoc(),
      );
      expect(atoms[0]?.hash).toBe(hash);
      expect(atoms[0]?.b64content).toBeNull();
    });
    await waitFor(() => {
      expect(
        screen.getByTestId("lifecycle-attachment-pending").textContent,
      ).toBe("false");
    });
  });

  it("releases each pasted image reservation before staggered remount re-entry", async () => {
    const bytesA = bytesOf([1, 2, 3]);
    const bytesB = bytesOf([4, 5, 6]);
    const hashA = await sha256Hex(bytesA);
    const hashB = await sha256Hex(bytesB);
    const competing = reserveLandingImageBudget("near-cap", [
      { hash: null, bytes: LANDING_IMAGE_BUDGET_BYTES - 6 },
    ]);
    expect(competing).not.toBeNull();

    const view = render(<KeyedLandingComposerHarness />);
    await waitForEditorReady();
    pasteComposerContent(
      mixedContent(bytesToBase64(bytesA), bytesToBase64(bytesB)),
    );
    await waitFor(() => {
      expect(setGates.has(hashA)).toBe(true);
      expect(setGates.has(hashB)).toBe(true);
    });
    const draftId = useLandingDraftStore.getState().activeDraftId;
    expect(draftId).not.toBeNull();

    view.unmount();
    render(
      <LandingComposer
        key={draftId}
        draftId={draftId}
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    await waitForEditorReady();

    // Settle only A. Its original job must release A's anonymous share before
    // the remounted job reserves the hash-aware share; B remains fully pending
    // and keeps its own reservation throughout.
    setGates.get(hashA)?.release();
    await waitFor(() => {
      const atoms = collectImageAtoms(
        draftRuntimeRegistry.getOrHydrate(draftId)?.store.getState().content ??
          emptyDoc(),
      );
      expect(atoms).toHaveLength(2);
      expect(atoms[0]?.hash).toBe(hashA);
      expect(atoms[0]?.b64content).toBeNull();
      expect(atoms[1]?.hash).toBeNull();
      expect(atoms[1]?.b64content).not.toBeNull();
    });

    setGates.get(hashB)?.release();
    await waitFor(() => {
      const atoms = collectImageAtoms(
        draftRuntimeRegistry.getOrHydrate(draftId)?.store.getState().content ??
          emptyDoc(),
      );
      expect(atoms[1]?.hash).toBe(hashB);
      expect(atoms[1]?.b64content).toBeNull();
    });
    competing?.release();
  });

  it("re-reserves a pending image after an inactive gap and KEEPS it when capacity was consumed", async () => {
    const bytes = bytesOf([6, 6, 6]);
    const hash = await sha256Hex(bytes);

    const view = render(<KeyedLandingComposerHarness />);
    await waitForEditorReady();
    pasteComposerContent(imageOnlyContent(bytesToBase64(bytes), "gap.png"));

    await waitFor(() => expect(setGates.has(hash)).toBe(true));
    const draftId = useLandingDraftStore.getState().activeDraftId;
    expect(draftId).not.toBeNull();

    view.unmount();
    await act(async () => {
      setGates.get(hash)?.release();
      await Promise.resolve();
      await Promise.resolve();
    });

    const competingReservation = reserveLandingImageBudget("other-draft", [
      { hash: null, bytes: LANDING_IMAGE_BUDGET_BYTES },
    ]);
    expect(competingReservation).not.toBeNull();

    render(
      <LandingComposer
        key={draftId}
        draftId={draftId}
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    await waitForEditorReady();

    // The user is TOLD - the refusal still toasts - and the image STAYS.
    //
    // This is a migration of bytes the draft already holds inline, not a paste
    // being admitted: `b64content` is the durable copy and the draft sends with
    // it exactly as it is. Deleting the node here destroyed an attachment the
    // user may no longer have anywhere, for no reason but a full budget at the
    // moment they reopened the draft.
    //
    // The accepted cost, stated because it is real: an inline node keeps this
    // draft out of `collectDirtyWrites` (`containsPendingInlineImageNode`), so
    // the row does not SYNC until a later mount migrates it. The draft is still
    // local, still editable, still sendable - and the toast names the exact
    // action that clears it. Every mount retries.
    await waitFor(() => {
      expect(mocks.reportableErrorToast).toHaveBeenCalledWith(
        "Couldn't add the image.",
        expect.objectContaining({
          description:
            "Remove images or close a draft yourself, then try again.",
        }),
        expect.objectContaining({
          message: "The image storage budget was exceeded.",
        }),
      );
    });
    const atoms = collectImageAtoms(
      draftRuntimeRegistry.getOrHydrate(draftId)?.store.getState().content ??
        emptyDoc(),
    );
    expect(atoms).toHaveLength(1);
    // Still INLINE: not rewritten to a hash whose bytes were never charged.
    expect(atoms[0]?.b64content).not.toBeNull();
    competingReservation?.release();
  });

  // Seam 4: delete-before-write → rewrite false, reconcile, zero unrooted keys.
  it("delete-before-write returns rewrite false, schedules reconcile, and sweeps IDB", async () => {
    // Call through to the real scheduler so the sweep actually reclaims.
    mocks.scheduleLandingImageReconcile.mockImplementation(() => {
      mocks.actualScheduleLandingImageReconcile?.();
    });

    const bytes = bytesOf([5, 5, 5]);
    const hash = await sha256Hex(bytes);

    render(<KeyedLandingComposerHarness />);
    await waitForEditorReady();
    pasteComposerContent(imageOnlyContent(bytesToBase64(bytes), "delete.png"));

    await waitFor(() => {
      expect(useLandingDraftStore.getState().activeDraftId).not.toBeNull();
    });
    const draftId = useLandingDraftStore.getState().activeDraftId;
    await waitFor(() => expect(setGates.has(hash)).toBe(true));

    const pendingAtoms = collectImageAtoms(
      draftRuntimeRegistry.getOrHydrate(draftId)?.store.getState().content ??
        emptyDoc(),
    );
    expect(pendingAtoms).toHaveLength(1);
    const pendingId = pendingAtoms[0].id;

    mocks.rewriteResults.length = 0;
    mocks.scheduleLandingImageReconcile.mockClear();
    // Re-arm call-through after clear.
    mocks.scheduleLandingImageReconcile.mockImplementation(() => {
      mocks.actualScheduleLandingImageReconcile?.();
    });

    // Remove the pending node before the durable write settles.
    const handle = mocks.capturedHandle.current;
    expect(handle).not.toBeNull();
    handle?.removeImageAttachmentById(pendingId);

    await waitFor(() => {
      expect(
        collectImageAtoms(
          draftRuntimeRegistry.getOrHydrate(draftId)?.store.getState()
            .content ?? emptyDoc(),
        ),
      ).toHaveLength(0);
    });

    setGates.get(hash)?.release();

    await waitFor(() => {
      expect(mocks.rewriteResults).toContain(false);
    });
    await waitFor(() => {
      expect(mocks.scheduleLandingImageReconcile).toHaveBeenCalled();
    });

    // Session release + follow-up IDB delete (debounced reconcile chain).
    await waitFor(
      async () => {
        // Force any pending debounced reconcile to run under real timers.
        await act(async () => {
          await new Promise<void>((resolve) => setTimeout(resolve, 300));
        });
        // A second pass clears keys that were session-protected on the first.
        await mocks.actualReconcile?.();
        await mocks.actualReconcile?.();
        const keys = await imageHashKeys();
        expect(keys).toEqual([]);
      },
      { timeout: 3000 },
    );
  });

  // Seam 5: budget rejection → exactly one toast with the budget copy.
  it("budget rejection toasts exactly once with the budget copy (no double toast)", async () => {
    // Fill the partition budget with a large hash-only atom on an inactive draft
    // while activeDraftId stays null (unattributed paste cannot evict).
    const bigSize = 64 * 1024 * 1024;
    useLandingDraftStore.setState({
      drafts: [
        {
          id: "budget-filler",
          content: {
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [
                  {
                    type: "imageAttachment",
                    attrs: {
                      id: "filler",
                      fileName: "filler.png",
                      hash: "a".repeat(64),
                      mimeType: "image/png",
                      size: bigSize,
                    },
                  },
                ],
              },
            ],
          },
          selection: null,
          lastTouchedAt: 1,
          settings: null,
          workspace: emptyLandingDraftWorkspaceSnapshot(),
          ...freshLandingMirrorState(),
        },
      ],
      activeDraftId: null,
    });

    render(<KeyedLandingComposerHarness />);
    await waitForEditorReady();

    const bytes = bytesOf([6, 6, 6]);
    pasteComposerContent(imageOnlyContent(bytesToBase64(bytes), "blocked.png"));

    await waitFor(() => {
      expect(mocks.reportableErrorToast).toHaveBeenCalledTimes(1);
    });
    expect(mocks.reportableErrorToast).toHaveBeenCalledWith(
      "Couldn't add the image.",
      {
        description: "Create a draft or remove images before trying again.",
      },
      {
        title: "Could not add image",
        message: "The image storage budget was exceeded.",
        code: null,
        source: "Composer",
      },
    );
    // No pending image was admitted — read back through the live editor
    // handle (a null-bound paste never attaches a registry runtime to
    // inspect, since no draft was created for it).
    const handle = mocks.capturedHandle.current;
    expect(handle).not.toBeNull();
    expect(collectImageAtoms(handle?.getJSON() ?? emptyDoc())).toHaveLength(0);
    // Budget path must not also fire the generic corrupted/too-large toast.
    expect(mocks.reportableErrorToast).toHaveBeenCalledTimes(1);
  });

  // Seam 6: restart simulation — rehydrate from stripped serialized state;
  // the pending image is absent (accepted imperfection: process exit mid-ingest).
  it("restart from serialized stripped state drops the pending image (accepted imperfection)", async () => {
    const bytes = bytesOf([7, 7, 7]);

    render(<KeyedLandingComposerHarness />);
    await waitForEditorReady();
    pasteComposerContent(imageOnlyContent(bytesToBase64(bytes), "restart.png"));

    await waitFor(() => {
      expect(useLandingDraftStore.getState().drafts).toHaveLength(1);
      expect(
        collectImageAtoms(
          useLandingDraftStore.getState().drafts[0]?.content ?? emptyDoc(),
        )[0]?.b64content,
      ).not.toBeNull();
    });

    // Capture the serialized (stripped) payload — process-exit durable form.
    await waitFor(() => {
      const raw = window.localStorage.getItem(LANDING_DRAFT_PERSIST_KEY);
      expect(raw).not.toBeNull();
      expect(raw).not.toContain("b64content");
    });
    const serialized = window.localStorage.getItem(LANDING_DRAFT_PERSIST_KEY);
    expect(serialized).not.toBeNull();

    // Simulate restart: wipe live stores, keep only the serialized form.
    cleanup();
    draftRuntimeRegistry.resetForTesting();
    useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
    window.localStorage.setItem(LANDING_DRAFT_PERSIST_KEY, serialized ?? "{}");
    await useLandingDraftStore.persist.rehydrate();

    const rehydrated = useLandingDraftStore.getState().drafts;
    expect(rehydrated).toHaveLength(1);
    // Accepted imperfection: pending b64 was never in the serialized form, so
    // the image is gone after process restart mid-ingest.
    expect(
      collectImageAtoms(rehydrated[0]?.content ?? emptyDoc()),
    ).toHaveLength(0);
    expect(
      serializedHasStringB64(JSON.stringify(rehydrated[0]?.content ?? {})),
    ).toBe(false);
  });

  // Concurrency fix: structured paste launches ONE background job per pending
  // image node, synchronously and without awaiting one another
  // (`runPendingImageJob`/`trackPendingImageJob`). Before the mount's
  // preparation session serialized `prepare` calls, two pasted inline images
  // both called `createImageBitmap` in the SAME tick. `mixedContent` below
  // uses PNG-magic-but-header-less bytes (`distinctPngBytes`, via
  // `pngBytesOfSize`) specifically so the fallback DECODE path is reached -
  // the file's other fixtures (`bytesOf([...])`) deliberately mismatch their
  // declared MIME and never reach `createImageBitmap` at all.
  it("serializes structured-paste decodes: two pasted images never hold two bitmaps at once", async () => {
    const bytesA = distinctPngBytes(1);
    const bytesB = distinctPngBytes(2);
    const hashA = await sha256Hex(bytesA);
    const hashB = await sha256Hex(bytesB);
    const double = installDecodeOrderDouble();

    render(<KeyedLandingComposerHarness />);
    await waitForEditorReady();
    pasteComposerContent(
      mixedContent(bytesToBase64(bytesA), bytesToBase64(bytesB)),
    );

    // Both images were accepted into the document, but the OLD code would
    // have called `createImageBitmap` for BOTH in this same tick. With the
    // session queue, only the first has started.
    await waitFor(() => expect(double.gates).toHaveLength(1));
    expect(double.events).toEqual(["decode-call:0"]);

    double.gates[0]?.();
    await waitFor(() => expect(double.gates).toHaveLength(2));
    // The second decode only starts after the first bitmap's close ran -
    // this is the assertion an unserialized (both-in-one-tick) launch fails.
    expect(double.events).toEqual([
      "decode-call:0",
      "close:0",
      "decode-call:1",
    ]);

    double.gates[1]?.();

    // Drive the rest to completion through the existing durable-write gate
    // (both images are verbatim after decode: small dims, under the output
    // ceiling, so the prepared bytes equal the source bytes and hash the
    // same as `bytesOf`-based cases elsewhere in this file).
    await waitFor(() => {
      expect(setGates.has(hashA)).toBe(true);
      expect(setGates.has(hashB)).toBe(true);
    });
    setGates.get(hashA)?.release();
    setGates.get(hashB)?.release();

    const draftId = useLandingDraftStore.getState().activeDraftId;
    await waitFor(() => {
      const atoms = collectImageAtoms(
        draftRuntimeRegistry.getOrHydrate(draftId)?.store.getState().content ??
          emptyDoc(),
      );
      expect(atoms.map((atom) => atom.hash)).toEqual([hashA, hashB]);
    });
  });

  // Same defect, the remount re-entry path: `reingestPendingImages` loops
  // synchronously over every still-pending atom and calls
  // `startPendingImageIngest` for each - the second mount's own launch site
  // that does not await between jobs.
  it("serializes remount re-entry decodes: two still-pending images decode one at a time on the new mount", async () => {
    const bytesA = distinctPngBytes(3);
    const bytesB = distinctPngBytes(4);
    const double = installDecodeOrderDouble();

    const view = render(<KeyedLandingComposerHarness />);
    await waitForEditorReady();
    pasteComposerContent(
      mixedContent(bytesToBase64(bytesA), bytesToBase64(bytesB)),
    );

    // Only the first mount's first decode has started; leave it (and the
    // still-queued second image) unsettled and navigate away, exactly like
    // "unmount mid-ingest remount restarts ingest" above.
    await waitFor(() => expect(double.gates).toHaveLength(1));
    expect(double.events).toEqual(["decode-call:0"]);
    const draftId = useLandingDraftStore.getState().activeDraftId;
    expect(draftId).not.toBeNull();

    view.unmount();
    mocks.scheduleLandingImageReconcile.mockClear();

    render(
      <LandingComposer
        key={draftId}
        draftId={draftId}
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    await waitForEditorReady();

    // The remount's re-entry has two still-pending atoms (both b64, neither
    // hashed) and launches a job for each. The OLD code would have started
    // BOTH new decodes in this same tick; the queue means only one more.
    await waitFor(() => expect(double.gates).toHaveLength(2));
    expect(double.events).toEqual(["decode-call:0", "decode-call:1"]);

    double.gates[1]?.();
    await waitFor(() => expect(double.gates).toHaveLength(3));
    expect(double.events).toEqual([
      "decode-call:0",
      "decode-call:1",
      "close:1",
      "decode-call:2",
    ]);
  });

  // Follow-on defect in the queue itself: `startPendingImageIngest` used to
  // release a paste's anonymous batch reservation only in `finally` -
  // i.e. once preparation/storage settled. With the per-mount queue, a
  // second job can't even START preparing until the first job's decode
  // settles, so unmounting while the first is still pending held BOTH
  // anonymous charges far longer than before the queue existed. Anonymous
  // charges can't dedupe against the successor's hash-keyed charge, so near
  // the cap the remount's post-store reservation fails and the job REMOVES
  // an image the user already had. The fix binds release to the job's abort,
  // not its settlement. The byte math below is exact (no slack): the budget
  // is seeded so the two pasted images fill it precisely, so the remount's
  // two hash-aware reservations can succeed ONLY if both original anonymous
  // charges are gone by the time it reserves - proving the abort release
  // actually ran, not merely that capacity happened to be available.
  it("keeps a remounted image whose anonymous reservation was released on abort, at the exact budget cap", async () => {
    const IMAGE_BYTES = 3 * 1024 * 1024;
    const bytesA = distinctPngBytesOfSize(1, IMAGE_BYTES);
    const bytesB = distinctPngBytesOfSize(2, IMAGE_BYTES);
    const hashA = await sha256Hex(bytesA);
    const hashB = await sha256Hex(bytesB);
    const double = installDecodeOrderDouble();

    const competing = reserveLandingImageBudget("near-cap-abort-release", [
      { hash: null, bytes: LANDING_IMAGE_BUDGET_BYTES - IMAGE_BYTES * 2 },
    ]);
    expect(competing).not.toBeNull();

    const view = render(<KeyedLandingComposerHarness />);
    await waitForEditorReady();
    pasteComposerContent(
      mixedContent(bytesToBase64(bytesA), bytesToBase64(bytesB)),
    );

    // Only the first image's decode has started - the second job's own
    // `prepare` call is queued behind it on the same mount's session,
    // so NEITHER original job has settled, and both still
    // hold their own anonymous reservation.
    await waitFor(() => expect(double.gates).toHaveLength(1));
    expect(double.events).toEqual(["decode-call:0"]);
    const draftId = useLandingDraftStore.getState().activeDraftId;
    expect(draftId).not.toBeNull();

    // Tightness check: the budget is exactly full right now - a third byte
    // cannot be reserved.
    const probeBeforeUnmount = reserveLandingImageBudget("probe-before", [
      { hash: null, bytes: 1 },
    ]);
    expect(probeBeforeUnmount).toBeNull();

    view.unmount();
    mocks.scheduleLandingImageReconcile.mockClear();

    // Tightness check: unmounting aborts both original jobs, and with the
    // abort-bound release BOTH anonymous charges free immediately - neither
    // job's decode or store had to settle first. Exactly `IMAGE_BYTES * 2`
    // fits now; not one byte more was freed, and not one byte less.
    const probeAfterUnmount = reserveLandingImageBudget("probe-after-unmount", [
      { hash: null, bytes: IMAGE_BYTES * 2 },
    ]);
    expect(probeAfterUnmount).not.toBeNull();
    const probeOverAfterUnmount = reserveLandingImageBudget("probe-over", [
      { hash: null, bytes: 1 },
    ]);
    expect(probeOverAfterUnmount).toBeNull();
    probeAfterUnmount?.release();

    render(
      <LandingComposer
        key={draftId}
        draftId={draftId}
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    await waitForEditorReady();

    // Remount re-entry launches a new job for each still-pending atom.
    await waitFor(() => expect(double.gates).toHaveLength(2));

    double.gates[1]?.();
    await waitFor(() => expect(setGates.has(hashA)).toBe(true));
    setGates.get(hashA)?.release();

    await waitFor(() => expect(double.gates).toHaveLength(3));
    double.gates[2]?.();
    await waitFor(() => expect(setGates.has(hashB)).toBe(true));
    setGates.get(hashB)?.release();

    // Both images SURVIVE remount: rewritten to a hash and still in the
    // document, never removed by a `postStoreReservation === null` refusal.
    await waitFor(() => {
      const atoms = collectImageAtoms(
        draftRuntimeRegistry.getOrHydrate(draftId)?.store.getState().content ??
          emptyDoc(),
      );
      expect(atoms.map((atom) => atom.hash)).toEqual([hashA, hashB]);
      expect(atoms.every((atom) => atom.b64content === null)).toBe(true);
    });
    // Budget is exactly full again (no slack) after both hash-aware charges.
    const probeAfterRemount = reserveLandingImageBudget("probe-after-remount", [
      { hash: null, bytes: 1 },
    ]);
    expect(probeAfterRemount).toBeNull();

    competing?.release();
  });
});

// A staged sandbox is where the staged send runs the draft, though the
// placement has not moved. The placement host is this machine here, so a path
// typed into the draft would be one the placement can read and the sandbox
// cannot: the dropped file travels as an attachment instead.
describe("landing composer: a file dropped while a sandbox is staged", () => {
  const REPORT_PATH = "/Users/me/report.pdf";

  beforeEach(() => {
    mocks.localHostId = "host-test";
    mocks.placementClient = putOnlyRequester(mocks.putBlob);
    mocks.putBlob.mockResolvedValue({ ok: true });
    mocks.resolveDroppedFilePaths.mockResolvedValue([REPORT_PATH]);
  });

  it("is typed as a path, and not uploaded, when nothing is staged", async () => {
    render(<KeyedLandingComposerHarness />);
    await waitForEditorReady();

    dropReport();
    await waitForPasteToSettle();

    expect(typedPathSpans(editorDocument())).toEqual([REPORT_PATH]);
    expect(attachedFileNames(editorDocument())).toEqual([]);
    expect(mocks.putBlob).not.toHaveBeenCalled();
  });

  it.each([
    { staged: "a new sandbox", target: STAGED_NEW_TARGET },
    {
      staged: "a resting sandbox on another computer",
      target: stagedExistingTarget("sandbox-host"),
    },
  ])(
    "is uploaded as an attachment, with no path typed, when $staged is staged",
    async ({ target }) => {
      render(<KeyedLandingComposerHarness />);
      await waitForEditorReady();
      stageOnLandingSurface(target);

      dropReport();
      await waitForPasteToSettle();

      expect(typedPathSpans(editorDocument())).toEqual([]);
      expect(attachedFileNames(editorDocument())).toEqual(["report.pdf"]);
      expect(mocks.putBlob).toHaveBeenCalledTimes(1);
      expect(mocks.putBlob.mock.calls[0][1]).toMatchObject({
        kind: "file",
        fileName: "report.pdf",
        mediaType: "application/pdf",
      });
    },
  );
});

describe("attachment work and dictation keep their draft open on this device", () => {
  const REPORT_PATH = "/Users/me/report.pdf";

  function rowOfDraft(draftId: string) {
    return useLandingDraftStore
      .getState()
      .drafts.find((entry) => entry.id === draftId);
  }

  /** The person opens one draft, then a second, over the source draft. */
  function openTwoOtherDrafts(): void {
    useLandingDraftStore.getState().createDraft(null);
    useLandingDraftStore.getState().createDraft(null);
  }

  /** The source draft is still open and its editor is still mounted. */
  function expectHeldOpen(draftId: string): void {
    expect(rowOfDraft(draftId)?.closedOnThisDevice).toBeUndefined();
    expect(screen.getByTestId(`open-draft-${draftId}`)).toBeTruthy();
  }

  async function reloadFromSaved(): Promise<void> {
    const saved = window.localStorage.getItem(LANDING_DRAFT_PERSIST_KEY);
    if (saved === null) throw new Error("expected the saved drafts");
    cleanup();
    draftRuntimeRegistry.resetForTesting();
    useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
    window.localStorage.setItem(LANDING_DRAFT_PERSIST_KEY, saved);
    await useLandingDraftStore.persist.rehydrate();
  }

  /**
   * Starts the work held at its first async step, opens two other drafts,
   * checks the source stays open, lets the work land, and checks the content
   * is in the draft, in the saved drafts after a reload, and that only then
   * is the draft closed on this device.
   */
  async function expectHeldThenLanded(args: {
    readonly draftId: string;
    readonly start: () => Promise<void> | void;
    readonly finish: () => Promise<void>;
    readonly landed: (content: JsonContent) => boolean;
  }): Promise<void> {
    const { draftId } = args;
    await args.start();
    openTwoOtherDrafts();
    expectHeldOpen(draftId);

    await args.finish();
    await act(async () => {
      draftRuntimeRegistry.flushAll();
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(args.landed(rowOfDraft(draftId)?.content ?? emptyDoc())).toBe(
        true,
      ),
    );
    await waitFor(() =>
      expect(rowOfDraft(draftId)?.closedOnThisDevice).toBe(true),
    );

    await reloadFromSaved();
    expect(args.landed(rowOfDraft(draftId)?.content ?? emptyDoc())).toBe(true);
    expect(rowOfDraft(draftId)?.closed).toBe(false);
  }

  function pngFile(bytes: Uint8Array<ArrayBuffer>, name: string): File {
    return new File([bytes], name, { type: "image/png" });
  }

  function hasImageHash(hash: string): (content: JsonContent) => boolean {
    return (content) =>
      collectImageAtoms(content).some((atom) => atom.hash === hash);
  }

  it("holds a clipboard image file through its decode and its store write, then keeps it in the draft and the saved drafts", async () => {
    const bytes = distinctPngBytes(21);
    const hash = await sha256Hex(bytes);
    const double = installDecodeOrderDouble();
    const first = useLandingDraftStore.getState().createDraft(null);
    render(<OpenDraftsHarness />);
    await waitForEditorReady();

    await expectHeldThenLanded({
      draftId: first,
      start: async () => {
        fireEvent.paste(screen.getByTestId("composer-editor"), {
          clipboardData: fileTransfer([pngFile(bytes, "clip.png")]),
        });
        await waitFor(() => expect(double.gates).toHaveLength(1));
      },
      finish: async () => {
        double.gates[0]?.();
        await waitFor(() => expect(setGates.has(hash)).toBe(true));
        // Still held at the store write, after the decode is over.
        expectHeldOpen(first);
        await act(async () => {
          setGates.get(hash)?.release();
          await Promise.resolve();
        });
      },
      landed: hasImageHash(hash),
    });
  });

  it("holds a dropped file through its read and upload on the staged sandbox route, attaches it once, and keeps it in the saved drafts", async () => {
    mocks.localHostId = "host-test";
    mocks.placementClient = putOnlyRequester(mocks.putBlob);
    mocks.putBlob.mockResolvedValue({ ok: true });
    mocks.resolveDroppedFilePaths.mockResolvedValue([REPORT_PATH]);
    const read = Promise.withResolvers<ArrayBuffer>();
    const report = pdfFile("report.pdf");
    Object.defineProperty(report, "arrayBuffer", { value: () => read.promise });
    const first = useLandingDraftStore.getState().createDraft(null);
    render(<OpenDraftsHarness />);
    await waitForEditorReady();
    stageOnLandingSurface(STAGED_NEW_TARGET);

    await expectHeldThenLanded({
      draftId: first,
      start: () => {
        fireEvent.drop(screen.getByTestId("composer-editor"), {
          dataTransfer: fileTransfer([report]),
        });
      },
      finish: async () => {
        read.resolve(new TextEncoder().encode("pdf body").buffer);
        await waitFor(() => expect(mocks.putBlob).toHaveBeenCalledTimes(1));
      },
      landed: (content) => JSON.stringify(content).includes("report.pdf"),
    });
    expect(mocks.putBlob).toHaveBeenCalledTimes(1);
  });

  it("holds a dropped path while it resolves, then types it into the draft and the saved drafts", async () => {
    mocks.localHostId = "host-test";
    mocks.placementClient = putOnlyRequester(mocks.putBlob);
    const resolved = Promise.withResolvers<string[]>();
    mocks.resolveDroppedFilePaths.mockReturnValue(resolved.promise);
    const first = useLandingDraftStore.getState().createDraft(null);
    render(<OpenDraftsHarness />);
    await waitForEditorReady();

    await expectHeldThenLanded({
      draftId: first,
      start: () => {
        dropReport();
      },
      finish: async () => {
        resolved.resolve([REPORT_PATH]);
        await Promise.resolve();
      },
      landed: (content) => JSON.stringify(content).includes(REPORT_PATH),
    });
  });

  it("holds the draft for an image the attach picker hands over, as for a paste", async () => {
    const bytes = distinctPngBytes(22);
    const hash = await sha256Hex(bytes);
    mocks.pickedImage.current = pngFile(bytes, "picked.png");
    const double = installDecodeOrderDouble();
    const first = useLandingDraftStore.getState().createDraft(null);
    render(<OpenDraftsHarness />);
    await waitForEditorReady();

    await expectHeldThenLanded({
      draftId: first,
      start: async () => {
        fireEvent.click(screen.getByTestId("lifecycle-attach-images"));
        await waitFor(() => expect(double.gates).toHaveLength(1));
      },
      finish: async () => {
        double.gates[0]?.();
        await waitFor(() => expect(setGates.has(hash)).toBe(true));
        await act(async () => {
          setGates.get(hash)?.release();
          await Promise.resolve();
        });
      },
      landed: hasImageHash(hash),
    });
  });

  it.each(["requesting", "recording", "transcribing"] as const)(
    "keeps the draft open while dictation is %s, then lands the transcript in it before the draft is closed here",
    async (state) => {
      const first = useLandingDraftStore.getState().createDraft(null);
      render(<OpenDraftsHarness />);
      await waitForEditorReady();
      const editor = mocks.capturedHandle.current;
      if (editor === null) throw new Error("expected the editor");

      await expectHeldThenLanded({
        draftId: first,
        start: () => {
          act(() => {
            mocks.dictation.state = state;
            for (const listener of mocks.dictation.listeners) listener();
          });
        },
        finish: async () => {
          editor.insertDictatedText("spoken words");
          await act(async () => {
            mocks.dictation.state = "idle";
            for (const listener of mocks.dictation.listeners) listener();
            await Promise.resolve();
          });
        },
        landed: (content) => JSON.stringify(content).includes("spoken words"),
      });
    },
  );

  describe("a dictation whose session outlives its button", () => {
    const FALLBACK_MS = 15_000;
    const CAP_MS = 60_000;
    const globalWithAudio = globalThis as { AudioContext?: unknown };
    let originalAudioContext: unknown;
    let originalMediaDevices: PropertyDescriptor | undefined;

    class FakeScriptProcessor {
      onaudioprocess: unknown = null;
      connect(): void {}
      disconnect(): void {}
    }
    class FakeAudioContext {
      state = "running";
      readonly sampleRate = 16_000;
      readonly destination = {};
      createMediaStreamSource(): {
        connect(): void;
        disconnect(): void;
      } {
        return { connect: () => undefined, disconnect: () => undefined };
      }
      createScriptProcessor(): FakeScriptProcessor {
        return new FakeScriptProcessor();
      }
      resume(): Promise<void> {
        return Promise.resolve();
      }
      close(): Promise<void> {
        return Promise.resolve();
      }
    }

    beforeEach(() => {
      mocks.dictation.real = true;
      useSettingsStore.setState({ voiceInputEnabled: true });
      originalAudioContext = globalWithAudio.AudioContext;
      globalWithAudio.AudioContext = FakeAudioContext;
      originalMediaDevices = Object.getOwnPropertyDescriptor(
        navigator,
        "mediaDevices",
      );
      Object.defineProperty(navigator, "mediaDevices", {
        configurable: true,
        value: {
          getUserMedia: () =>
            Promise.resolve({ getTracks: () => [{ stop: () => undefined }] }),
        },
      });
    });

    afterEach(() => {
      vi.useRealTimers();
      globalWithAudio.AudioContext = originalAudioContext;
      if (originalMediaDevices !== undefined) {
        Object.defineProperty(navigator, "mediaDevices", originalMediaDevices);
      } else {
        Reflect.deleteProperty(navigator, "mediaDevices");
      }
    });

    /** Runs the clock, and the work-settled pass the store queues behind it. */
    async function advance(ms: number): Promise<void> {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    }

    /**
     * Dictation in draft A, stopped, then the person opens another draft and
     * the clock runs to `finalAtMs` after Stop (`null`: past the cap with no
     * transcript). Returns what the speech client was told.
     */
    async function dictateThenSwitch(args: {
      readonly finalAtMs: number | null;
    }): Promise<{ readonly draftId: string; readonly closeCalls: number }> {
      const first = useLandingDraftStore.getState().createDraft(null);
      useLandingDraftStore
        .getState()
        .setDraftContent(first, typed("Prior text"), null);
      render(<OpenDraftsHarness />);
      await waitForEditorReady();

      fireEvent.click(screen.getByTestId("lifecycle-dictation-toggle"));
      await waitFor(() =>
        expect(speech.FakeSpeechStreamClient.instances).toHaveLength(1),
      );
      const client = speech.FakeSpeechStreamClient.instances[0];
      act(() => {
        client.callbacks.onReady();
      });
      await waitFor(() => {
        expect(screen.getByTestId("lifecycle-dictation-stop")).toBeTruthy();
      });
      // Edits made so far are written before the clock is faked, so no write
      // from before it is left waiting on a timer that never runs.
      await act(async () => {
        draftRuntimeRegistry.flushAll();
        await Promise.resolve();
      });
      vi.useFakeTimers();
      fireEvent.click(screen.getByTestId("lifecycle-dictation-stop"));
      expect(client.flushCalls).toBe(1);

      // The person opens another draft while the transcript is on its way.
      useLandingDraftStore.getState().createDraft(null);
      await advance(0);
      expectHeldOpen(first);

      // The button gives up waiting at the fallback; the session does not.
      await advance(FALLBACK_MS);
      expectHeldOpen(first);
      if (args.finalAtMs === null) {
        await advance(CAP_MS);
      } else {
        await advance(args.finalAtMs - FALLBACK_MS);
        expectHeldOpen(first);
        await act(async () => {
          client.callbacks.onTranscript({
            text: "late words",
            isFinal: true,
          });
          await Promise.resolve();
        });
        // The words are in, but the host has not said it is done.
        expectHeldOpen(first);
        await act(async () => {
          client.callbacks.onFlushed();
          await Promise.resolve();
        });
      }
      // The inserted words are written to the draft after the edit debounce.
      await advance(1_000);
      vi.useRealTimers();
      return { draftId: first, closeCalls: client.closeCalls };
    }

    it.each([16_000, 59_000])(
      "keeps the draft open for a final transcript that arrives %i ms after Stop, lands it, and closes the draft only once the session has ended",
      async (finalAtMs) => {
        const { draftId, closeCalls } = await dictateThenSwitch({ finalAtMs });

        await waitFor(() =>
          expect(rowOfDraft(draftId)?.closedOnThisDevice).toBe(true),
        );
        expect(closeCalls).toBe(1);
        await act(async () => {
          draftRuntimeRegistry.flushAll();
          await Promise.resolve();
        });
        const landed = (content: JsonContent | undefined) =>
          JSON.stringify(content).includes("late words");
        expect(landed(rowOfDraft(draftId)?.content)).toBe(true);
        await reloadFromSaved();
        expect(landed(rowOfDraft(draftId)?.content)).toBe(true);
        expect(JSON.stringify(rowOfDraft(draftId)?.content)).toContain(
          "Prior text",
        );
      },
    );

    it("lets go of the draft at the late-final cap when no transcript comes, keeping its prior text", async () => {
      const { draftId, closeCalls } = await dictateThenSwitch({
        finalAtMs: null,
      });

      await waitFor(() =>
        expect(rowOfDraft(draftId)?.closedOnThisDevice).toBe(true),
      );
      expect(closeCalls).toBe(1);
      expect(JSON.stringify(rowOfDraft(draftId)?.content)).toContain(
        "Prior text",
      );
      expect(JSON.stringify(rowOfDraft(draftId)?.content)).not.toContain(
        "late words",
      );
    });
  });

  it("releases the hold when the image store rejects, keeps the prior text, and then closes the draft here", async () => {
    const bytes = distinctPngBytes(23);
    const hash = await sha256Hex(bytes);
    const double = installDecodeOrderDouble();
    const first = useLandingDraftStore.getState().createDraft(null);
    useLandingDraftStore
      .getState()
      .setDraftContent(first, typed("Prior text"), null);
    render(<OpenDraftsHarness />);
    await waitForEditorReady();
    fireEvent.paste(screen.getByTestId("composer-editor"), {
      clipboardData: fileTransfer([pngFile(bytes, "clip.png")]),
    });
    await waitFor(() => expect(double.gates).toHaveLength(1));
    openTwoOtherDrafts();
    expectHeldOpen(first);

    double.gates[0]?.();
    await waitFor(() => expect(setGates.has(hash)).toBe(true));
    await act(async () => {
      setGates.get(hash)?.reject(new Error("the image store refused it"));
      await Promise.resolve();
    });

    await waitFor(() =>
      expect(rowOfDraft(first)?.closedOnThisDevice).toBe(true),
    );
    expect(JSON.stringify(rowOfDraft(first)?.content)).toContain("Prior text");
    expect(collectImageAtoms(rowOfDraft(first)?.content ?? emptyDoc())).toEqual(
      [],
    );
  });
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function waitForEditorReady(): Promise<void> {
  await waitFor(() => {
    expect(screen.getByTestId("composer-editor")).toBeTruthy();
    expect(mocks.capturedHandle.current?.isReady()).toBe(true);
  });
}

function pasteComposerContent(content: JsonContent): void {
  const html = buildComposerClipboardHtml(
    content,
    composerClipboardPlainText(content),
  );
  fireEvent.paste(screen.getByTestId("composer-editor"), {
    clipboardData: {
      files: [],
      items: [],
      types: ["text/html"],
      getData: (type: string) => (type === "text/html" ? html : ""),
    },
  });
}

function editorDocument(): JsonContent {
  const handle = mocks.capturedHandle.current;
  if (handle === null) throw new Error("the composer's editor is not mounted");
  return handle.getJSON();
}

function dropReport(): void {
  fireEvent.drop(screen.getByTestId("composer-editor"), {
    dataTransfer: fileTransfer([pdfFile("report.pdf")]),
  });
}

/** Resolves once the drop's path resolution and upload are over: send is no longer held. */
async function waitForPasteToSettle(): Promise<void> {
  await waitFor(() => {
    expect(screen.getByTestId("lifecycle-attachment-pending").textContent).toBe(
      "false",
    );
  });
}

/** Stages `target` under the key the landing composer stages under. */
function stageOnLandingSurface(target: StagedSandboxTarget): void {
  const surfaceKey = renderHook(() => useComposerSurfaceHostKey());
  act(() => {
    useStagedSandboxStore.getState().stage(surfaceKey.result.current, target);
  });
  surfaceKey.unmount();
}

function mixedContent(b64a: string, b64b: string): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          { type: "text", text: "A" },
          {
            type: "imageAttachment",
            attrs: {
              id: "src-1",
              fileName: "one.png",
              b64content: b64a,
              mimeType: "image/png",
              size: 3,
            },
          },
          { type: "text", text: "B" },
          {
            type: "imageAttachment",
            attrs: {
              id: "src-2",
              fileName: "two.png",
              b64content: b64b,
              mimeType: "image/png",
              size: 3,
            },
          },
        ],
      },
    ],
  };
}

function imageOnlyContent(b64: string, fileName: string): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "imageAttachment",
            attrs: {
              id: `src-${fileName}`,
              fileName,
              b64content: b64,
              mimeType: "image/png",
              size: 3,
            },
          },
        ],
      },
    ],
  };
}

/** A single non-storable (BMP) image node - a format the host's writer refuses. */
function nonStorableContent(b64: string): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "imageAttachment",
            attrs: {
              id: "src-bmp",
              fileName: "shot.bmp",
              b64content: b64,
              mimeType: "image/bmp",
              size: 3,
            },
          },
        ],
      },
    ],
  };
}

function emptyDoc(): JsonContent {
  return { type: "doc", content: [{ type: "paragraph" }] };
}

/** True when any image atom carries a non-null string `b64content` payload. */
function latestProjectedContent(
  patches: readonly DesktopPerWindowStatePatch[],
) {
  for (const patch of [...patches].reverse()) {
    for (const edit of [...(patch.landingDraftEdits ?? [])].reverse()) {
      if (edit.kind === "create") return edit.draft.content;
      if (edit.kind === "set" && edit.fields.content !== undefined)
        return edit.fields.content;
    }
  }
  throw new Error("No draft content was projected");
}

function serializedHasStringB64(serialized: string | null): boolean {
  if (serialized === null) return false;
  // Match only real base64 payloads, not the `"b64content":null` attr that a
  // hash-only node may still carry after rewrite.
  return /"b64content"\s*:\s*"[^"]+"/.test(serialized);
}

function bytesOf(values: readonly number[]): Uint8Array<ArrayBuffer> {
  return new Uint8Array(values);
}

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

/** Distinct valid-PNG-magic, header-less bytes so two pasted images hash
 * differently while both still reach the DECODE fallback (no parseable
 * IHDR), unlike this file's other `bytesOf([...])` fixtures, whose bytes
 * mismatch their declared MIME and never reach `createImageBitmap`. */
function distinctPngBytes(tag: number): Uint8Array<ArrayBuffer> {
  const bytes = pngBytesOfSize(16);
  bytes[15] = tag;
  return bytes;
}

/** Same as `distinctPngBytes`, at a caller-chosen size - for budget-math
 * cases that need the pasted (SOURCE, pre-preparation) byte count to land on
 * an exact number. */
function distinctPngBytesOfSize(
  tag: number,
  byteLength: number,
): Uint8Array<ArrayBuffer> {
  const bytes = pngBytesOfSize(byteLength);
  bytes[byteLength - 1] = tag;
  return bytes;
}

interface DecodeOrderDouble {
  readonly events: string[];
  readonly gates: Array<() => void>;
}

/**
 * Doubles `createImageBitmap` so a decode's START is recorded synchronously
 * (before its promise resolves) and its settlement is held open until the
 * test releases it - the shape needed to prove call ORDER, not just eventual
 * completion. Canvas encode is never reached by these fixtures (small
 * headerless-PNG bytes that fit the edge/ceiling verbatim after decode), so
 * no canvas double is needed.
 */
function installDecodeOrderDouble(): DecodeOrderDouble {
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

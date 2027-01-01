import "../../../../../__tests__/test-browser-apis";
import type { ReactNode } from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { HostRpcRegistry } from "@traycer/protocol/host";
import type { ChatActiveTurn } from "@traycer/protocol/host/agent/gui/subscribe";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";

import type { ChatComposerSubmitInput } from "@/components/chat/composer/chat-composer";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { useChatComposerSubmit } from "@/components/chat/composer/use-chat-composer-submit";
import { useWritePress, writePressEnded } from "@/hooks/use-write-press";
import { HostRuntimeContext } from "@/lib/host/runtime";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { ComposerImageJobs } from "@/lib/composer/composer-image-jobs";
import { createComposerEditorIncarnation } from "@/lib/composer/composer-editor-incarnation";
import {
  __resetHostHeldImageHashesForTests,
  setHostHeldImageHashes,
} from "@/lib/composer/host-held-image-hashes";
import { collectImageAtoms } from "@/lib/composer/image-atoms";
import { resetDraftBlobTransportForTests } from "@/lib/drafts/draft-blob-transport";
import { epic1Chat } from "@/lib/drafts/__tests__/epic-1-chat";
import {
  ACCOUNT_B,
  createAccountHost,
  type AccountHost,
} from "@/lib/host/__tests__/account-host-fixtures";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { createComposerToolbarStore } from "@/stores/composer/composer-toolbar-store";

const surface = vi.hoisted(() => ({
  binding: null as HostRuntimeBinding<HostRpcRegistry> | null,
  resolveImage: vi.fn<(hash: string) => Promise<Uint8Array | null>>(),
}));
let signIn: RealSignInBinding | null = null;

vi.mock("@/lib/drafts/resolve-draft-image-bytes", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/lib/drafts/resolve-draft-image-bytes")
    >();
  return { ...actual, resolveDraftImageBytes: surface.resolveImage };
});

const IMAGE_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
const IMAGE_HASH = "a".repeat(64);
const IMAGE_NODE: JsonContent = {
  type: "imageAttachment",
  attrs: {
    id: "img-1",
    fileName: "screenshot.png",
    mimeType: "image/png",
    size: 4,
    hash: IMAGE_HASH,
  },
};

function paragraph(text: string): JsonContent {
  return { type: "paragraph", content: [{ type: "text", text }] };
}

const PRESSED: JsonContent = {
  type: "doc",
  content: [IMAGE_NODE, paragraph("pressed")],
};
const ACTIVE_TURN: ChatActiveTurn = {
  agentMode: "regular",
  sameTurnSteeringSupported: true,
  turnId: "turn-running",
  status: "running",
  harnessId: "codex",
  model: "previous-model",
  profileId: null,
  userMessageId: null,
  startedAt: 0,
  updatedAt: 0,
  reasoningEffort: null,
  serviceTier: null,
};

/** An editor whose live document and clears can be watched. */
function watchedEditor(): {
  readonly handle: ComposerPromptEditorHandle;
  readonly type: (next: JsonContent) => void;
  readonly cleared: () => number;
} {
  let content = PRESSED;
  let clears = 0;
  const incarnation = createComposerEditorIncarnation();
  return {
    handle: {
      isReady: () => true,
      getEditorIncarnation: () => incarnation,
      hasFocus: () => false,
      focus: () => undefined,
      focusAtEnd: () => undefined,
      getJSON: () => content,
      isEmpty: () => false,
      clear: () => {
        clears += 1;
      },
      setContent: () => undefined,
      syncContent: () => undefined,
      projectHostDraft: (next, _selection, bodyChanged) => {
        if (bodyChanged) content = next;
        return true;
      },
      resetContent: () => undefined,
      insertFileAttachment: () => false,
      settleFileAttachment: () => false,
      insertImageAttachments: () => undefined,
      insertMentionAttachment: () => false,
      beginPathInsertion: () => null,
      removeImageAttachmentById: () => undefined,
      changeAttachments: () => undefined,
      rewriteImageAttachmentHashById: () => false,
      insertDictatedText: () => undefined,
      insertPlainText: () => undefined,
      draftGeneration: () => 0,
      dismissActiveSuggestion: () => false,
    },
    type: (next) => {
      content = next;
    },
    cleared: () => clears,
  };
}

/** Parks the first image read until released; later reads answer at once. */
function holdImageRead(heldRead: number): {
  readonly started: Promise<void>;
  readonly release: () => void;
} {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let reads = 0;
  surface.resolveImage.mockResolvedValue(IMAGE_BYTES);
  surface.resolveImage.mockImplementation(async () => {
    reads += 1;
    if (reads === heldRead) {
      started.resolve();
      await release.promise;
    }
    return IMAGE_BYTES;
  });
  return { started: started.promise, release: () => release.resolve() };
}

function mountComposer(
  host: AccountHost,
  editor: ComposerPromptEditorHandle,
  options: {
    readonly activeTurnStatus: "running" | null;
    readonly activeTurn: ChatActiveTurn | null;
    readonly steerCapable: boolean;
    readonly imageJobs?: ComposerImageJobs;
  },
) {
  const binding = surface.binding;
  if (binding === null) throw new Error("host runtime binding is missing");
  const sentAs: Array<string | null> = [];
  const submit = vi.fn((_input: ChatComposerSubmitInput) => {
    sentAs.push(host.client.getRequestContextUserId());
    return true;
  });
  const toolbarStore = createComposerToolbarStore({
    purpose: "run",
    reasoningFallback: "model-default",
    seedKey: "account-submit",
    values: {
      ultracode: false,
      permission: "supervised",
      selection: { harnessId: "codex", modelSlug: "gpt-5", profileId: null },
      reasoning: "medium",
      serviceTier: "auto",
    },
    onSettingsChange: null,
    chatLineCarriesAutoMode: null,
    ultracodeCarried: false,
    hostId: null,
  });
  const pickerStore = createComposerPickerStore();
  const view = renderHook(
    () =>
      useChatComposerSubmit({
        taskId: "chat-account",
        draftAddress: epic1Chat("chat-account"),
        draftStored: true,
        textOnly: false,
        editorRef: { current: editor },
        pickerStore,
        toolbarStore,
        activeTurnStatus: options.activeTurnStatus,
        steerCapable: options.steerCapable,
        steerEnabled: true,
        steerProtocolSupported: true,
        getActiveTurnForSteer: () => options.activeTurn,
        hasPendingApprovals: false,
        sendDisabled: false,
        sendDisabledHint: null,
        sendNoticeRef: null,
        workspaceBlocked: false,
        imagesUnsupported: false,
        attachmentPreparationPending: options.imageJobs?.pending ?? false,
        isIngestingImages: options.imageJobs?.pending ?? false,
        imageJobs: options.imageJobs,
        onSubmitMessage: submit,
        onSideChat: null,
        targetHostId: host.hostId,
        queueEditTargetId: null,
        supplyFiles: () => null,
        getDraftBlobBridgeSupported: () => false,
      }),
    {
      wrapper: ({ children }: { readonly children: ReactNode }) => (
        <HostRuntimeContext.Provider value={binding}>
          {children}
        </HostRuntimeContext.Provider>
      ),
    },
  );
  const press = (source: "enter" | "mod-enter"): void => {
    act(() => {
      view.result.current.submitDraft(source);
    });
  };
  /** Waits for the preparation, and any re-entry it led to, to end. */
  const finish = async (release: () => void): Promise<void> => {
    act(() => {
      release();
    });
    await waitFor(() => {
      expect(view.result.current.annotationPreparationPending).toBe(false);
    });
  };
  return { press, finish, submit, sentAs, view };
}

beforeEach(async () => {
  signIn = await createRealSignInBinding();
  surface.binding = signIn.binding;
  installFreshIndexedDb();
  __resetHostHeldImageHashesForTests();
  surface.resolveImage.mockReset();
});

afterEach(() => {
  cleanup();
  signIn?.dispose();
  signIn = null;
  surface.binding = null;
  useComposerDraftStore.setState({ drafts: {} });
  resetDraftBlobTransportForTests();
  useAuthStore.getState().setSignedOut();
});

describe("chat composer Send across an account change", () => {
  it("drops a press made during paste even if the same account signs back in", async () => {
    const host = createAccountHost({});
    const editor = watchedEditor();
    const imageJobs = new ComposerImageJobs();
    const release = Promise.withResolvers<void>();
    const job = imageJobs.run(
      new AbortController().signal,
      async (_signal, apply) => {
        await release.promise;
        apply(() => true);
      },
    );
    const composer = mountComposer(host, editor.handle, {
      activeTurnStatus: null,
      activeTurn: null,
      steerCapable: false,
      imageJobs,
    });
    const activeSignIn = signIn;
    if (activeSignIn === null) throw new Error("sign-in binding is missing");
    composer.press("enter");
    await act(async () => {
      await activeSignIn.reenter();
      release.resolve();
      await job;
    });
    composer.view.rerender();
    expect(surface.resolveImage).not.toHaveBeenCalled();
    expect(composer.submit).not.toHaveBeenCalled();
    expect(editor.cleared()).toBe(0);
  });

  it("posts nothing as B, keeps the composer, and the next press goes out as B once", async () => {
    const host = createAccountHost({});
    const editor = watchedEditor();
    const read = holdImageRead(1);
    const composer = mountComposer(host, editor.handle, {
      activeTurnStatus: null,
      activeTurn: null,
      steerCapable: false,
    });
    const binding = surface.binding;
    if (binding === null) throw new Error("host runtime binding is missing");
    const writePressView = renderHook(() => useWritePress(), {
      wrapper: ({ children }: { readonly children: ReactNode }) => (
        <HostRuntimeContext.Provider value={binding}>
          {children}
        </HostRuntimeContext.Provider>
      ),
    });
    const capturedWritePress = writePressView.result.current();
    expect(capturedWritePress.signIn).not.toBeNull();
    const activeSignIn = signIn;
    if (activeSignIn === null) throw new Error("sign-in binding is missing");
    const pressedSignIn = activeSignIn.auth.chosenSignIn();
    composer.press("enter");
    await read.started;
    expect(composer.submit).not.toHaveBeenCalled();

    await act(async () => {
      await activeSignIn.switchTo("user-b");
      host.signIn(ACCOUNT_B);
    });
    expect(activeSignIn.auth.signInCurrent(pressedSignIn)).toBe(false);
    expect(writePressEnded(capturedWritePress)).toBe(true);
    await composer.finish(read.release);

    expect(composer.submit).not.toHaveBeenCalled();
    expect(editor.cleared()).toBe(0);
    expect(editor.handle.getJSON()).toEqual(PRESSED);

    composer.press("enter");
    await waitFor(() => {
      expect(composer.submit).toHaveBeenCalledTimes(1);
    });
    expect(composer.sentAs).toEqual([ACCOUNT_B]);
    expect(
      collectImageAtoms(composer.submit.mock.calls[0][0].content),
    ).toHaveLength(1);
  });

  it.each([
    {
      kept: "keeping the image",
      typed: { type: "doc", content: [IMAGE_NODE, paragraph("typed")] },
    },
    {
      kept: "replacing the image",
      typed: { type: "doc", content: [paragraph("typed")] },
    },
  ])(
    "sends nothing as B from the re-entry after typing during the read, $kept",
    async ({ typed }) => {
      const host = createAccountHost({});
      const editor = watchedEditor();
      const read = holdImageRead(1);
      const composer = mountComposer(host, editor.handle, {
        activeTurnStatus: null,
        activeTurn: null,
        steerCapable: false,
      });
      const activeSignIn = signIn;
      if (activeSignIn === null) throw new Error("sign-in binding is missing");
      const pressedSignIn = activeSignIn.auth.chosenSignIn();
      composer.press("enter");
      await read.started;
      expect(composer.submit).not.toHaveBeenCalled();

      act(() => {
        editor.type(typed);
        // The editor's change signal, which marks the draft as moved.
        useComposerDraftStore
          .getState()
          .setSnapshot(epic1Chat("chat-account"), typed, null);
      });
      await act(async () => {
        await activeSignIn.switchTo("user-b");
        host.signIn(ACCOUNT_B);
      });
      expect(activeSignIn.auth.signInCurrent(pressedSignIn)).toBe(false);
      await composer.finish(read.release);

      expect(composer.submit).not.toHaveBeenCalled();
      expect(editor.cleared()).toBe(0);
    },
  );

  it("does not submit a steer confirmation when sign-in ends during its held re-inline", async () => {
    const host = createAccountHost({});
    const editor = watchedEditor();
    const read = holdImageRead(1);
    const composer = mountComposer(host, editor.handle, {
      activeTurnStatus: "running",
      activeTurn: ACTIVE_TURN,
      steerCapable: true,
    });
    setHostHeldImageHashes("chat-account", null, [IMAGE_HASH]);
    composer.press("mod-enter");
    await waitFor(() => {
      expect(composer.view.result.current.steerConflict.open).toBe(true);
    });
    expect(composer.submit).not.toHaveBeenCalled();
    setHostHeldImageHashes("chat-account", null, []);
    act(() => {
      composer.view.result.current.steerConflict.onRestart();
    });
    await read.started;
    expect(composer.submit).not.toHaveBeenCalled();
    const activeSignIn = signIn;
    if (activeSignIn === null) throw new Error("sign-in binding is missing");

    await act(async () => {
      await activeSignIn.switchTo("user-b");
      host.signIn(ACCOUNT_B);
      read.release();
    });
    await waitFor(() => {
      expect(composer.view.result.current.steerConflict.open).toBe(false);
    });

    expect(composer.submit).not.toHaveBeenCalled();
  });
});

import { landingSiblingFingerprint } from "@traycer-clients/shared/landing-send-operations";
import "../../../../__tests__/test-browser-apis";
import {
  defaultToolbar,
  editorHandleForPrompt,
  hostRuntimeWrapper,
  imageStoreMocks,
  landingMocks,
  pollMocks,
  queryClientWrapper,
  setupLandingComposerActions,
} from "./use-landing-composer-actions.fixture";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import * as routing from "@traycer-clients/shared/host-client/host-rpc-routing";
import * as hostRuntime from "@/lib/host/runtime";
import { CLOUD_DRAFT_STORE_ID } from "@/lib/drafts/draft-place";
import {
  landingSaveFor,
  rememberLandingSave,
} from "@/lib/drafts/landing-save-evidence";
import { FakeDraftCloud } from "@/lib/drafts/__tests__/fake-draft-cloud";

import { untilAborted } from "@traycer-clients/shared/auth/request-abort";
import {
  act,
  cleanup,
  render,
  renderHook,
  waitFor,
} from "@testing-library/react";
import { createRef, type ReactNode } from "react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  HostRpcError,
  HostTransportFailureError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { DraftDocument } from "@traycer/protocol/host";
import type { GetTaskContextsResponse } from "@traycer/protocol/host/epic/unary-schemas";
import type { HostOwnershipResult } from "@traycer-clients/shared/host-client/host-ownership";

import * as landingStore from "@/stores/home/landing-draft-store";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import {
  acquireDraftMirrorSession,
  releaseDraftMirrorSession,
} from "@/lib/drafts/draft-mirror-coordinator";
import { drivenDraftStreamClient } from "@/lib/drafts/__tests__/draft-mirror-test-stream";
import { tabItemId } from "@/stores/tabs/layout";
import { selectHostFocusedRef } from "@/stores/tabs/selectors";
import { useTabsStore } from "@/stores/tabs/store";
import {
  ComposerPromptEditor,
  type ComposerPromptEditorHandle,
} from "@/components/chat/composer/composer-prompt-editor";
import { useLandingComposerActions } from "@/components/home/hooks/use-landing-composer-actions";
import type { LandingPlacementTarget } from "@/lib/composer/landing-placement";
import { scopedPersistKey, STORE_KEYS } from "@/lib/persist";
import * as landingSendsPort from "@/lib/persist/landing-sends-port";
import { DesktopStateTestAuthSession } from "@/lib/persist/__tests__/desktop-state-test-bridge";
import {
  applyDesktopClear,
  requestDesktopClear,
} from "@/lib/persist/preference-storage";
import { EpicSessionLifecycleBridge } from "@/providers/auth-lifecycle-bridge";
import {
  createAccountHost,
  type AccountHost,
} from "@/lib/host/__tests__/account-host-fixtures";
import {
  finishLandingFixture,
  openBoundLandingWindow,
  type BoundLandingWindow,
} from "./bound-landing-window.fixture";
import {
  draftRuntimeRegistry,
  type DraftSubmissionAttempt,
} from "@/stores/home/draft-runtime-registry";
import {
  landingDraftRememberSynced,
  applyLandingHostDocument,
  flushLandingDraftProjection,
  resetLandingDraftsForTests,
  setLandingDraftDesktopProjectionBridge,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import {
  selectInitialChatHandoff,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";
import { startHeldLandingSends } from "@/lib/epics/held-landing-sends";
import { setLandingPlacementHostReader } from "@/lib/drafts/draft-local-edits";
import {
  forgetDraftComputers,
  registerPersonalDraftComputers,
} from "@/lib/drafts/__tests__/draft-computers";

const IMAGE_BYTES = new Uint8Array([104, 101, 108, 108, 111]);
const IMAGE_HASH = "d".repeat(64);
const PROMPT = "send this across the switch";
let signIn: RealSignInBinding | null = null;
let boundWindow: BoundLandingWindow | null = null;

function imageEditor(byHashEligible: boolean): ComposerPromptEditorHandle {
  const content: JsonContent = {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "imageAttachment",
            attrs: {
              id: "img-1",
              fileName: "shot.png",
              hash: IMAGE_HASH,
              mimeType: "image/png",
              size: IMAGE_BYTES.byteLength,
              ...(byHashEligible ? { byHashEligible: true } : {}),
            },
          },
          { type: "text", text: PROMPT },
        ],
      },
    ],
  };
  return { ...editorHandleForPrompt(PROMPT), getJSON: () => content };
}

/** Holds the local image read numbered `held` until released. */
function holdImageRead(
  held: number,
  result: Uint8Array<ArrayBuffer> | undefined,
): {
  readonly started: Promise<void>;
  readonly release: () => void;
} {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let reads = 0;
  imageStoreMocks.getImageBytes.mockImplementation(async () => {
    reads += 1;
    if (reads === held) {
      started.resolve();
      await release.promise;
    }
    return result;
  });
  return { started: started.promise, release: () => release.resolve() };
}

/** The home composer over a real host client. */
function mountLanding(host: AccountHost) {
  return mountLandingInContext(host, false);
}

function mountLandingWithLifecycleBridge(host: AccountHost) {
  return mountLandingInContext(host, true);
}

function mountLandingInContext(
  host: AccountHost,
  withLifecycleBridge: boolean,
) {
  recordNegotiatedHostManifest(host.hostId, {
    "epic.create": { major: 1, minor: 2 },
  });
  const target: LandingPlacementTarget = {
    resolvedHostId: host.hostId,
    client: host.client,
    hostLabel: "Local",
    isPinned: false,
    namedHostDead: false,
  };
  const HostWrapper = hostRuntimeWrapper(signIn?.binding ?? null);
  const QueryWrapper = queryClientWrapper(host.queryClient);
  const view = renderHook(() => useLandingComposerActions(target), {
    wrapper: ({ children }: { readonly children: ReactNode }) => (
      <HostWrapper>
        {withLifecycleBridge ? (
          <EpicSessionLifecycleBridge>
            <QueryWrapper>{children}</QueryWrapper>
          </EpicSessionLifecycleBridge>
        ) : (
          <QueryWrapper>{children}</QueryWrapper>
        )}
      </HostWrapper>
    ),
  });
  const settled = vi.fn<(dispatched: boolean) => void>();
  const send = (editor: ComposerPromptEditorHandle): void => {
    act(() => {
      view.result.current.submit({
        draftId: useLandingDraftStore.getState().drafts.at(0)?.id ?? null,
        editor,
        slashCatalog: null,
        owner: null,
        settled,
        toolbar: defaultToolbar(),
      });
    });
  };
  return { view, send, settled };
}

function observeSubmissionCompletion(): Promise<void> {
  const completed = Promise.withResolvers<void>();
  const finish = draftRuntimeRegistry.complete.bind(draftRuntimeRegistry);
  vi.spyOn(draftRuntimeRegistry, "complete").mockImplementation((attempt) => {
    finish(attempt);
    completed.resolve();
  });
  return completed.promise;
}

/** Track only the attempt actually started by this synchronous submit. */
function sendBoundDraft(
  bound: BoundLandingWindow,
  draftId: string,
  submit: () => void,
): Promise<void> {
  const runtime = draftRuntimeRegistry.getOrHydrate(draftId);
  if (runtime === null) throw new Error("missing submitted runtime");
  const completed = Promise.withResolvers<void>();
  const start = runtime.startSubmission.bind(runtime);
  const finish = draftRuntimeRegistry.complete.bind(draftRuntimeRegistry);
  const tracked: { attempt: DraftSubmissionAttempt | null } = { attempt: null };
  const startSpy = vi
    .spyOn(runtime, "startSubmission")
    .mockImplementation((placement, settled) => {
      const attempt = start(placement, settled);
      if (attempt !== null) {
        tracked.attempt = attempt;
        bound.track(completed.promise);
      }
      return attempt;
    });
  vi.spyOn(draftRuntimeRegistry, "complete").mockImplementation((attempt) => {
    try {
      finish(attempt);
      if (attempt === tracked.attempt) completed.resolve();
    } catch (error) {
      if (attempt === tracked.attempt) completed.reject(error);
      throw error;
    }
  });
  try {
    submit();
  } finally {
    startSpy.mockRestore();
  }
  if (tracked.attempt === null)
    throw new Error("Send refused before starting a draft submission");
  return completed.promise;
}

function holdLandingProjectionFlush(): {
  readonly started: Promise<void>;
  readonly reject: (error: Error) => void;
} {
  const flush = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  vi.spyOn(landingSendsPort, "desktopLandingSends").mockReturnValue(true);
  setLandingDraftDesktopProjectionBridge({
    update: () => Promise.resolve(),
    flush: () => {
      started.resolve();
      return flush.promise;
    },
    dispose: () => undefined,
  });
  return { started: started.promise, reject: flush.reject };
}

function draftContainingPrompt() {
  return useLandingDraftStore
    .getState()
    .drafts.find((draft) => JSON.stringify(draft.content).includes(PROMPT));
}

/** How many drafts hold the sent text with its image. */
function draftsHoldingTheSend(): number {
  return useLandingDraftStore.getState().drafts.filter((draft) => {
    const content = JSON.stringify(draft.content);
    return content.includes(PROMPT) && content.includes(IMAGE_HASH);
  }).length;
}

function draftsHoldingPrompt(): number {
  return useLandingDraftStore
    .getState()
    .drafts.filter((draft) => JSON.stringify(draft.content).includes(PROMPT))
    .length;
}

async function editBoundDraftBeforeSubmit(
  draftId: string,
  content: JsonContent,
): Promise<{
  readonly contentRevision: number;
  readonly draftGeneration: number;
}> {
  const owner = boundWindow;
  if (owner === null) throw new Error("expected bound window");
  const runtime = draftRuntimeRegistry.attach(draftId);
  if (runtime === null) throw new Error("draft runtime was not bound");
  owner.beforeClose(() => draftRuntimeRegistry.detachRuntime(runtime));
  runtime.setSnapshot(content, null);
  runtime.flush();
  await flushLandingDraftProjection();

  const runtimeState = runtime.store.getState();
  expect(runtimeState.content).toEqual(content);
  const localDraft = useLandingDraftStore
    .getState()
    .drafts.find(({ id }) => id === draftId);
  expect(localDraft?.content).toEqual(content);
  const mainSnapshot =
    boundWindow?.desktop.windows.landingProjection("account-switch");
  const mainDraft = mainSnapshot?.landingDrafts.find(
    ({ id }) => id === draftId,
  );
  expect(mainDraft?.content).toEqual(content);
  if (localDraft === undefined || mainDraft === undefined)
    throw new Error("edited draft was not projected to desktop main");
  return {
    contentRevision: runtimeState.contentRevision,
    draftGeneration: localDraft.generation,
  };
}

describe("home Send across an account change", () => {
  setupLandingComposerActions();

  let testSignal: AbortSignal;
  beforeEach(async ({ signal }) => {
    testSignal = signal;
    signIn = await createRealSignInBinding();
    landingMocks.writePressBinding = signIn.binding;
  });

  afterEach(async () => {
    const window = boundWindow;
    const binding = signIn;
    boundWindow = null;
    signIn = null;
    landingMocks.writePressBinding = null;
    await finishLandingFixture(
      () => {
        vi.useRealTimers();
      },
      () => window?.close(false),
      () => cleanup(),
      () => setLandingDraftDesktopProjectionBridge(null),
      () => {
        // Each directory begins at Clear revision zero.
        if (window !== null) resetLandingDraftsForTests();
      },
      () => setLandingPlacementHostReader(null),
      () => forgetDraftComputers(),
      () => {
        vi.restoreAllMocks();
      },
      () => binding?.dispose(),
    );
  });

  async function installAccountLandingSendsMain(
    bindSends: boolean,
  ): Promise<BoundLandingWindow> {
    landingMocks.imagePartition = "account-switch";
    const bound = await openBoundLandingWindow(testSignal, {
      accountId: "user-a",
      windowId: "account-switch",
      directory: null,
      bindSends,
    });
    boundWindow = bound;
    return bound;
  }

  function landingHostDocument(input: {
    readonly draftId: string;
    readonly ownerHostId: string;
    readonly origin: "own" | "replica";
    readonly revision: number;
    readonly content: JsonContent;
  }): Extract<DraftDocument, { readonly kind: "landing" }> {
    return {
      draftId: input.draftId,
      kind: "landing",
      target: { epicId: null, chatId: null, blockId: null },
      revision: input.revision,
      lastTouchedAt: 1,
      workspace: null,
      supersedes: null,
      ownerHostId: input.ownerHostId,
      origin: input.origin,
      adoption: { state: "adopted", hostId: input.ownerHostId },
      publication: {
        status: "unpublished",
        lastPublishedAt: null,
        publishedRevision: null,
        halted: null,
      },
      portable: {
        content: input.content,
        selection: null,
        runSettings: null,
        composerMode: "chat",
        blobHashes: [],
        closed: false,
      },
    };
  }

  function holdOwnerRead(hostId: string): {
    readonly started: Promise<void>;
    readonly resolve: () => void;
  } {
    if (signIn === null) throw new Error("sign-in binding is missing");
    const started = Promise.withResolvers<void>();
    const result = Promise.withResolvers<HostOwnershipResult>();
    vi.spyOn(signIn.auth, "readHostOwnership").mockImplementation(() => {
      started.resolve();
      return result.promise;
    });
    return {
      started: started.promise,
      resolve: () =>
        result.resolve({
          kind: "ok",
          host: {
            hostId,
            owner: { kind: "user", id: "user-a" },
            kind: "personal",
            sharingGeneration: null,
            environmentId: null,
          },
        }),
    };
  }

  it.each([
    {
      path: "by-hash",
      byHashEligible: true,
      resent: ["drafts.putBlob", "epic.create"],
    },
    { path: "inline", byHashEligible: false, resent: ["epic.create"] },
  ])(
    "creates nothing as B on the $path path, keeps the draft, and the next press goes out as B once",
    async ({ byHashEligible, resent }) => {
      const host = createAccountHost({
        "drafts.putBlob": () => ({ ok: true }),
        "epic.create": () => ({ roomInfo: null, task: null }),
      });
      host.signIn("user-a");
      const read = holdImageRead(1, IMAGE_BYTES);
      const { send, settled } = mountLanding(host);
      const editor = imageEditor(byHashEligible);
      send(editor);
      await read.started;
      expect(host.sent()).toEqual([]);

      await act(async () => {
        if (signIn === null) throw new Error("sign-in binding is missing");
        await signIn.switchTo("user-b");
        host.signIn("user-b");
      });
      await act(async () => {
        read.release();
        await waitFor(() => {
          expect(settled.mock.calls).toEqual([[false]]);
        });
      });

      expect(host.sent()).toEqual([]);
      expect(draftsHoldingTheSend()).toBe(0);
      expect(
        window.localStorage.getItem(
          scopedPersistKey(STORE_KEYS.landingDraft, "account", "user-a"),
        ),
      ).toContain(PROMPT);

      send(editor);
      await waitFor(() => {
        expect(settled).toHaveBeenCalledTimes(2);
      });
      expect(
        host.sent().filter((request) => request.method !== "drafts.delete"),
      ).toEqual(resent.map((method) => ({ method, account: "user-b" })));
    },
  );

  it("returns the text once as a draft when the account changes during the retry's re-upload, sending nothing as B", async () => {
    const host = createAccountHost({
      "drafts.putBlob": () => ({ ok: true }),
      "epic.create": () => ({
        roomInfo: null,
        task: null,
        refusal: {
          kind: "missing-attachment-bytes",
          message: "Traycer couldn't find the bytes for one of these images.",
          remedy: "Re-upload the image and try again.",
        },
      }),
    });
    host.signIn("user-a");
    // The first read is the press's upload; the second is the retry's.
    const reread = holdImageRead(2, IMAGE_BYTES);
    const { send, settled } = mountLanding(host);
    send(imageEditor(true));
    await reread.started;

    await act(async () => {
      if (signIn === null) throw new Error("sign-in binding is missing");
      await signIn.switchTo("user-b");
      host.signIn("user-b");
    });
    await act(async () => {
      reread.release();
      await waitFor(() => {
        expect(host.queryClient.isMutating()).toBe(0);
        expect(settled).toHaveBeenCalled();
      });
    });

    expect(host.sent()).toEqual([
      { method: "drafts.putBlob", account: "user-a" },
      { method: "epic.create", account: "user-a" },
    ]);
    expect(draftsHoldingTheSend()).toBe(0);
    await act(async () => {
      if (signIn === null) throw new Error("sign-in binding is missing");
      await signIn.switchTo("user-a");
      host.signIn("user-a");
    });
    expect(draftsHoldingTheSend()).toBe(1);
    expect(useLandingDraftStore.getState().drafts).toHaveLength(1);
  });

  it("settles without an image error or create when the held read is missing after the switch", async () => {
    const host = createAccountHost({
      "drafts.putBlob": () => ({ ok: true }),
      "epic.create": () => ({ roomInfo: null, task: null }),
    });
    host.signIn("user-a");
    const read = holdImageRead(1, undefined);
    const { send, settled } = mountLanding(host);
    send(imageEditor(true));
    await read.started;
    expect(host.sent()).toEqual([]);

    await act(async () => {
      if (signIn === null) throw new Error("sign-in binding is missing");
      await signIn.switchTo("user-b");
      host.signIn("user-b");
    });
    await act(async () => {
      read.release();
      await waitFor(() => expect(settled.mock.calls).toEqual([[false]]));
    });

    expect(host.sent()).toEqual([]);
    expect(vi.mocked(toast.error)).not.toHaveBeenCalled();
    expect(draftsHoldingTheSend()).toBe(0);
    await act(async () => {
      if (signIn === null) throw new Error("sign-in binding is missing");
      await signIn.switchTo("user-a");
      host.signIn("user-a");
    });
    expect(draftsHoldingTheSend()).toBe(1);
  });

  it("ends the first press after A to B to A while its image read is held", async () => {
    const host = createAccountHost({
      "drafts.putBlob": () => ({ ok: true }),
      "epic.create": () => ({ roomInfo: null, task: null }),
    });
    host.signIn("user-a");
    const read = holdImageRead(1, IMAGE_BYTES);
    const { send, settled } = mountLanding(host);
    send(imageEditor(true));
    await read.started;
    expect(host.sent()).toEqual([]);

    await act(async () => {
      if (signIn === null) throw new Error("sign-in binding is missing");
      await signIn.switchTo("user-b");
      host.signIn("user-b");
      await signIn.switchTo("user-a");
      host.signIn("user-a");
    });
    await act(async () => {
      read.release();
      await waitFor(() => expect(settled.mock.calls).toEqual([[false]]));
    });

    expect(host.sent()).toEqual([]);
    expect(draftsHoldingTheSend()).toBe(1);
  });

  it("does not start a B-side poll when the ambiguous A create answers after the switch", async () => {
    const createStarted = Promise.withResolvers<void>();
    const createReply = Promise.withResolvers<never>();
    const completion = observeSubmissionCompletion();
    const pollEntered = vi.fn();
    const host = createAccountHost({
      "epic.create": () => {
        createStarted.resolve();
        return createReply.promise;
      },
      "epic.getTaskContexts": () => ({ tasks: {} }),
    });
    pollMocks.useRealPoll = true;
    pollMocks.onRealPoll = pollEntered;
    host.signIn("user-a");
    const { send } = mountLandingWithLifecycleBridge(host);
    recordNegotiatedHostManifest(host.hostId, {
      "epic.create": { major: 1, minor: 2 },
      "epic.getTaskContexts": { major: 1, minor: 5 },
    });
    send(editorHandleForPrompt(PROMPT));
    await createStarted.promise;
    const originalHandoffs = Object.values(
      useInitialChatHandoffStore.getState().handoffs,
    );
    const originalHandoff = originalHandoffs.at(0);
    const originalDraft = draftContainingPrompt();
    expect(originalHandoffs).toHaveLength(1);
    if (originalHandoff === undefined)
      throw new Error("handoff was not registered");
    expect(originalHandoff).toMatchObject({
      userId: "user-a",
      status: "pending",
    });
    expect(originalDraft).toBeDefined();
    expect(host.sent()).toEqual([{ method: "epic.create", account: "user-a" }]);

    await act(async () => {
      if (signIn === null) throw new Error("sign-in binding is missing");
      await signIn.switchTo("user-b");
      host.signIn("user-b");
      createReply.reject(
        new HostTransportFailureError({
          code: "RPC_ERROR",
          message: "The create reply was lost after dispatch.",
          requestId: "home-create-lost-after-switch",
          method: "epic.create",
          fatalDetails: null,
        }),
      );
    });
    await completion;

    expect(host.sent()).toEqual([{ method: "epic.create", account: "user-a" }]);
    expect(landingMocks.navigate).not.toHaveBeenCalled();
    expect(pollEntered).not.toHaveBeenCalled();
    expect(vi.mocked(toast.error)).not.toHaveBeenCalled();
    const handoffState = useInitialChatHandoffStore.getState();
    expect(Object.values(handoffState.handoffs)).toEqual(originalHandoffs);
    expect(
      selectInitialChatHandoff(handoffState, {
        hostId: host.hostId,
        userId: "user-a",
        epicId: originalHandoff.epicId,
      }),
    ).toEqual(originalHandoff);
    expect(
      selectInitialChatHandoff(handoffState, {
        hostId: host.hostId,
        userId: "user-b",
        epicId: originalHandoff.epicId,
      }),
    ).toBeNull();
    expect(draftContainingPrompt()).toBeUndefined();
    await act(async () => {
      if (signIn === null) throw new Error("sign-in binding is missing");
      await signIn.switchTo("user-a");
      host.signIn("user-a");
    });
    expect(draftContainingPrompt()?.id).toBe(originalDraft?.id);
  });

  it("ignores a late A poll answer after the original Send press ends", async () => {
    const pollStarted = Promise.withResolvers<void>();
    const pollReply = Promise.withResolvers<GetTaskContextsResponse>();
    const completion = observeSubmissionCompletion();
    const polledTaskIds: Array<ReadonlyArray<string>> = [];
    const host = createAccountHost({
      "epic.create": () =>
        Promise.reject(
          new HostTransportFailureError({
            code: "RPC_ERROR",
            message: "The create reply was lost after dispatch.",
            requestId: "home-create-lost-before-poll",
            method: "epic.create",
            fatalDetails: null,
          }),
        ),
      "epic.getTaskContexts": ({ taskIds }) => {
        polledTaskIds.push(taskIds);
        pollStarted.resolve();
        return pollReply.promise;
      },
    });
    pollMocks.useRealPoll = true;
    host.signIn("user-a");
    recordNegotiatedHostManifest(host.hostId, {
      "epic.create": { major: 1, minor: 2 },
      "epic.getTaskContexts": { major: 1, minor: 5 },
    });
    const { send } = mountLandingWithLifecycleBridge(host);
    recordNegotiatedHostManifest(host.hostId, {
      "epic.create": { major: 1, minor: 2 },
      "epic.getTaskContexts": { major: 1, minor: 5 },
    });
    send(editorHandleForPrompt(PROMPT));
    await pollStarted.promise;
    const originalHandoffs = Object.values(
      useInitialChatHandoffStore.getState().handoffs,
    );
    const originalHandoff = originalHandoffs.at(0);
    const originalDraft = draftContainingPrompt();
    expect(originalHandoffs).toHaveLength(1);
    if (originalHandoff === undefined)
      throw new Error("handoff was not registered");
    expect(polledTaskIds).toEqual([[originalHandoff.epicId]]);
    expect(originalHandoff).toMatchObject({
      userId: "user-a",
      status: "pending",
    });
    expect(originalDraft).toBeDefined();
    expect(host.sent()).toEqual([
      { method: "epic.create", account: "user-a" },
      { method: "epic.getTaskContexts", account: "user-a" },
    ]);

    await act(async () => {
      if (signIn === null) throw new Error("sign-in binding is missing");
      await signIn.switchTo("user-b");
      host.signIn("user-b");
      pollReply.resolve({
        tasks: {
          [originalHandoff.epicId]: {
            status: "found",
            task: {
              epic: {
                light: {
                  id: originalHandoff.epicId,
                  title: "Epic",
                  initialUserPrompt: PROMPT,
                  ticketCount: 0,
                  specCount: 0,
                  storyCount: 0,
                  reviewCount: 0,
                  status: "draft",
                  createdAt: 1,
                  updatedAt: 1,
                  createdBy: "user-a",
                  version: "1",
                },
                permission: null,
                repos: [],
                workspaces: [],
                roomInfo: null,
              },
              phase: null,
            },
          },
        },
      });
    });
    await completion;

    expect(host.sent()).toEqual([
      { method: "epic.create", account: "user-a" },
      { method: "epic.getTaskContexts", account: "user-a" },
    ]);
    expect(landingMocks.navigate).not.toHaveBeenCalled();
    const handoffState = useInitialChatHandoffStore.getState();
    expect(Object.values(handoffState.handoffs)).toEqual(originalHandoffs);
    expect(
      selectInitialChatHandoff(handoffState, {
        hostId: host.hostId,
        userId: "user-a",
        epicId: originalHandoff.epicId,
      }),
    ).toEqual(originalHandoff);
    expect(
      selectInitialChatHandoff(handoffState, {
        hostId: host.hostId,
        userId: "user-b",
        epicId: originalHandoff.epicId,
      }),
    ).toBeNull();
    expect(draftContainingPrompt()).toBeUndefined();
    await act(async () => {
      if (signIn === null) throw new Error("sign-in binding is missing");
      await signIn.switchTo("user-a");
      host.signIn("user-a");
    });
    expect(draftContainingPrompt()?.id).toBe(originalDraft?.id);
    expect(vi.mocked(toast.error)).not.toHaveBeenCalled();
  });

  it("keeps the projection failure notice off B after its Send ends", async () => {
    const host = createAccountHost({
      "epic.create": () => ({ roomInfo: null, task: null }),
    });
    host.signIn("user-a");
    const flush = holdLandingProjectionFlush();
    const { send, settled } = mountLanding(host);
    send(editorHandleForPrompt(PROMPT));
    await flush.started;
    const originalDraftId = draftContainingPrompt()?.id;
    expect(originalDraftId).toBeDefined();
    expect(host.sent()).toEqual([]);

    await act(async () => {
      if (signIn === null) throw new Error("sign-in binding is missing");
      await signIn.switchTo("user-b");
      host.signIn("user-b");
      flush.reject(new Error("desktop projection failed"));
      await waitFor(() => expect(settled.mock.calls).toEqual([[false]]));
    });

    expect(host.sent()).toEqual([]);
    expect(draftContainingPrompt()?.id).toBe(originalDraftId);
    expect(vi.mocked(toast.error)).not.toHaveBeenCalled();
  });

  it("reports a projection failure while the original sign-in remains active", async () => {
    const host = createAccountHost({
      "epic.create": () => ({ roomInfo: null, task: null }),
    });
    host.signIn("user-a");
    const flush = holdLandingProjectionFlush();
    const { send, settled } = mountLanding(host);
    send(editorHandleForPrompt(PROMPT));
    await flush.started;
    expect(host.sent()).toEqual([]);

    await act(async () => {
      flush.reject(new Error("desktop projection failed"));
      await waitFor(() => expect(settled.mock.calls).toEqual([[false]]));
    });

    expect(host.sent()).toEqual([]);
    expect(vi.mocked(toast.error)).toHaveBeenCalledWith(
      "Couldn't create task.",
      expect.objectContaining({
        description: "Your message couldn't be saved. Try again.",
      }),
    );
  });

  it("does not create after the same user re-enters while owner is unresolved", async () => {
    const host = createAccountHost({
      "epic.create": () => ({ roomInfo: null, task: null }),
    });
    host.signIn("user-a");
    const bound = await installAccountLandingSendsMain(true);
    useLandingDraftStore.getState().createDraftWithId("owner-read-send", null);
    await flushLandingDraftProjection();
    const ownerRead = holdOwnerRead(host.hostId);
    testSignal.addEventListener("abort", ownerRead.resolve, { once: true });
    try {
      const { send } = mountLanding(host);
      await untilAborted(ownerRead.started, testSignal);
      const generation = signIn?.auth.chosenSignIn().identityGeneration;

      const draftId = useLandingDraftStore.getState().drafts.at(0)?.id;
      if (draftId === undefined) throw new Error("draft was not created");
      const editor = editorHandleForPrompt(PROMPT);
      const seeded = await editBoundDraftBeforeSubmit(
        draftId,
        editor.getJSON(),
      );
      const completion = sendBoundDraft(bound, draftId, () => send(editor));
      expect(host.sent()).toEqual([]);
      expect(useInitialChatHandoffStore.getState().handoffs).toEqual({});

      await act(async () => {
        if (signIn === null) throw new Error("sign-in binding is missing");
        await signIn.reenter();
        expect(signIn.auth.chosenSignIn().userId).toBe("user-a");
        expect(signIn.auth.chosenSignIn().identityGeneration).toBeGreaterThan(
          generation ?? 0,
        );
        ownerRead.resolve();
        await untilAborted(completion, testSignal);
      });

      expect(host.sent()).toEqual([]);
      expect(useInitialChatHandoffStore.getState().handoffs).toEqual({});
      expect(draftContainingPrompt()?.id).toBe(draftId);
      expect(draftsHoldingPrompt()).toBe(1);
      expect(
        draftRuntimeRegistry.getOrHydrate(draftId)?.store.getState(),
      ).toMatchObject({
        content: editor.getJSON(),
        contentRevision: seeded.contentRevision,
      });
      expect(
        useLandingDraftStore.getState().drafts.find(({ id }) => id === draftId)
          ?.generation,
      ).toBe(seeded.draftGeneration);
      expect(
        boundWindow?.desktop.windows
          .landingProjection("account-switch")
          .landingDrafts.find(({ id }) => id === draftId)?.content,
      ).toEqual(editor.getJSON());
    } finally {
      testSignal.removeEventListener("abort", ownerRead.resolve);
      ownerRead.resolve();
    }
  });
  it("settles an unadopted published Send after Clear and same-account retry", async () => {
    const createStarted = Promise.withResolvers<void>();
    const createReply = Promise.withResolvers<{ roomInfo: null; task: null }>();
    const host = createAccountHost({
      "epic.create": () => {
        createStarted.resolve();
        return createReply.promise;
      },
    });
    host.signIn("user-a");
    registerPersonalDraftComputers("user-a", [host.hostId]);
    const bound = await installAccountLandingSendsMain(true);
    const { desktop: main, preferences: preferenceMain, session } = bound;
    setLandingPlacementHostReader(() => host.hostId);

    const editor = editorHandleForPrompt(PROMPT);
    const draftId = "account-start-clear-receipt";
    useLandingDraftStore.getState().createDraftWithId(draftId, null);
    await editBoundDraftBeforeSubmit(draftId, editor.getJSON());
    expect(
      landingSendsPort.admitDesktopDraftPublication(draftId, {
        hostId: host.hostId,
        accountId: "user-a",
      }),
    ).toBe(true);

    const { send, settled } = mountLanding(host);
    recordNegotiatedHostManifest(host.hostId, {
      "epic.create": { major: 1, minor: 2 },
      "drafts.delete": { major: 1, minor: 0 },
      "drafts.retract": { major: 1, minor: 0 },
    });
    const admission = preferenceMain.admissions.current();
    const calls = vi.spyOn(bound.sends, "call");
    const releaseCreate = () =>
      createReply.resolve({ roomInfo: null, task: null });
    testSignal.addEventListener("abort", releaseCreate, { once: true });
    try {
      const completion = sendBoundDraft(bound, draftId, () => send(editor));
      const first = await untilAborted(
        Promise.race([
          createStarted.promise.then(() => "started"),
          completion.then(() => "settled"),
        ]),
        testSignal,
      );
      expect(first).toBe("started");
      expect(host.sent()).toEqual([
        { method: "epic.create", account: "user-a" },
      ]);

      const submittedFingerprint = landingSiblingFingerprint(
        main.windows
          .landingProjection("account-switch")
          .landingDrafts.find((row) => row.id === draftId),
      );
      const clearing = requestDesktopClear();
      bound.track(clearing.then(() => undefined));
      const clear = await untilAborted(clearing, testSignal);
      if (clear === null) throw new Error("desktop Clear was unavailable");
      expect(clear.revision).toBeGreaterThan(admission.clearRevision ?? 0);
      main.fs.failNext = "write";
      applyDesktopClear(clear);

      createReply.resolve({ roomInfo: null, task: null });
      await untilAborted(completion, testSignal);
      const retirement = calls.mock.calls.find(
        ([input]) => input.kind === "retire-draft" && input.draftId === draftId,
      );
      expect(retirement?.[0]).toMatchObject({
        kind: "retire-draft",
        draftId,
        confirmedAccountId: "user-a",
        confirmedSource: {
          kind: "after-clear",
          sentLanding: {
            accountId: "user-a",
            hostId: host.hostId,
            landing: { storeId: null, expectedRevision: null },
          },
          submittedFingerprint,
          clearRevision: admission.clearRevision ?? 0,
          writeAdmissionId: admission.writeAdmissionId ?? admission.admissionId,
          ownershipEpoch: null,
        },
      });
    } finally {
      testSignal.removeEventListener("abort", releaseCreate);
      releaseCreate();
    }
    expect(settled).toHaveBeenCalledWith(true);

    expect(useLandingDraftStore.getState().drafts).not.toContainEqual(
      expect.objectContaining({ id: draftId }),
    );
    expect(landingMocks.navigate).not.toHaveBeenCalled();
    expect(main.fs.failNext).toBeNull();
    expect(main.store.retirementSnapshot().pendingIds).toContain(draftId);
    expect(main.view().deliveries).not.toContainEqual(
      expect.objectContaining({ draftId }),
    );

    const originalSession = session.get();
    preferenceMain.setSignedOut();
    if (signIn === null) throw new Error("account session is missing");
    const reentering = signIn.reenter();
    bound.track(reentering);
    await untilAborted(reentering, testSignal);
    session.set(originalSession);
    const targeted = main.whenView((view) =>
      view.deliveries.some(
        (delivery) =>
          delivery.draftId === draftId &&
          delivery.deleteTarget?.hostId === host.hostId,
      ),
    );
    main.clock.advance(1_000);
    await untilAborted(targeted, testSignal);
    expect(
      main.view().deliveries.find((delivery) => delivery.draftId === draftId),
    ).toMatchObject({
      deleteTarget: { hostId: host.hostId, accountId: "user-a" },
    });

    const stopSends = startHeldLandingSends({
      clientFor: () => host.client,
      deleteClientFor: () => host.client,
    });
    try {
      // Clear left no submitted host revision. Only the local copy may go.
      await waitFor(() =>
        expect(
          main.view().deliveries.find((item) => item.draftId === draftId),
        ).toMatchObject({
          final: true,
          deleteTarget: { landing: { storeId: null, expectedRevision: null } },
          sentLanding: { landing: { expectedRevision: null } },
        }),
      );
      expect(
        host.sent().filter(({ method }) => method.startsWith("drafts.")),
      ).toEqual([]);
    } finally {
      stopSends();
    }
  });

  it("preserves the draft in the receiving window when the original Send finishes after a move", () =>
    settleMovingDraft("destination"));

  it("keeps the rolled-back draft when the original Send completes before either move notice", () =>
    settleMovingDraft("rollback"));

  async function prepareTwoWindowSend() {
    const createStarted = Promise.withResolvers<void>();
    const createReply = Promise.withResolvers<{ roomInfo: null; task: null }>();
    const draftId = "moved-during-send";
    const hostRows = new Set([draftId]);
    const host = createAccountHost({
      "epic.create": () => {
        createStarted.resolve();
        return createReply.promise;
      },
      "drafts.delete": ({ draftId: id }) => {
        return { deleted: hostRows.delete(id) };
      },
    });
    host.signIn("user-a");
    const bound = await installAccountLandingSendsMain(true);
    const { desktop: main, preferences } = bound;
    setLandingPlacementHostReader(() => host.hostId);
    recordNegotiatedHostManifest(host.hostId, {
      "epic.create": { major: 1, minor: 2 },
      "drafts.delete": { major: 1, minor: 0 },
      "drafts.retract": { major: 1, minor: 0 },
    });

    const editor = editorHandleForPrompt(PROMPT);
    expect(
      applyLandingHostDocument(
        landingHostDocument({
          draftId,
          ownerHostId: host.hostId,
          origin: "own",
          revision: 0,
          content: editor.getJSON(),
        }),
        editor.getJSON(),
      ),
    ).toBe(true);
    await editBoundDraftBeforeSubmit(draftId, editor.getJSON());
    const destinationId = "move-destination";
    const destination = main.openWindow(destinationId);
    preferences.openWindow(destinationId);
    const admission = preferences.admissions.current();
    expect(
      preferences.admissions.bind(
        destinationId,
        admission.admissionId,
        "user-a",
        admission.clearRevision ?? 0,
      ),
    ).toBe(true);
    expect(
      await main.windows.bindLandingAccount(
        destinationId,
        "user-a",
        admission.admissionId,
      ),
    ).toBe(true);

    return {
      main,
      host,
      bound,
      destination,
      destinationId,
      admission,
      createStarted,
      createReply,
      editor,
      draftId,
      hostRows,
    };
  }

  it("refuses Send while the sibling decision is unavailable and retries it without another notice", async () => {
    const {
      main,
      host,
      bound,
      destination,
      admission,
      createReply,
      editor,
      draftId,
      destinationId,
    } = await prepareTwoWindowSend();
    useLandingDraftStore.getState().openDraft(draftId);
    const {
      localContentEditId: _marker,
      localContentEdit: _dirty,
      ...source
    } = main.windows.get("account-switch").landingDrafts[0];
    const writeAdmissionId =
      admission.writeAdmissionId ?? admission.admissionId;
    await main.windows.update(destinationId, {
      landingAdmissionId: writeAdmissionId,
      landingDraftEdits: [{ kind: "create", draft: source, clearRevision: 0 }],
    });
    const { send, settled, view } = mountLanding(host);
    const runtime = draftRuntimeRegistry.getOrHydrate(draftId);
    if (!runtime) throw new Error("Missing held draft");
    const attempt = runtime.startSubmission(
      {
        refKey: draftId,
        activeItemId: null,
        focusedRefKey: null,
        layoutRevision: "initial",
      },
      null,
    );
    if (!attempt) throw new Error("Expected the initial press to be admitted");
    expect(runtime.canStartCreate(attempt)).toBe(true);
    const call = bound.sends.call.bind(bound.sends);
    let available = false;
    const spy = vi.spyOn(bound.sends, "call").mockImplementation((request) => {
      if (request.kind === "landing-sibling" && !available)
        throw Error("unavailable");
      return call(request);
    });
    main.hold("account-switch");
    expect(
      destination.landingSends.call({
        kind: "retire-draft",
        draftId,
        clearRevision: 0,
        hostDeleted: false,
        hostDelivered: true,
        deleteTarget: { accountId: "user-a", hostId: host.hostId },
        confirmedAccountId: "user-a",
        confirmedSource: {
          kind: "row",
          ownershipEpoch: null,
          writeAdmissionId,
          clearRevision: 0,
          submittedFingerprint: landingSiblingFingerprint(source),
        },
      }).kind,
    ).toBe("draft-retired");
    act(() => main.deliver("account-switch"));
    expect(main.store.retiredState(draftId)).toBe("retired");
    expect(spy.mock.calls.some(([r]) => r.kind === "landing-sibling")).toBe(
      true,
    );
    expect(useLandingDraftStore.getState().drafts.map((r) => r.id)).toEqual([
      draftId,
    ]);
    expect(runtime.markCreateStarted(attempt)).toBe(false);
    act(() => draftRuntimeRegistry.complete(attempt));
    const hand = vi.fn(() => null);
    act(() => {
      void view.result.current.startTaskOnStagedSandbox({
        draftId,
        stagedDesktop: true,
        stagedCurrent: () => true,
        stagedIssueCurrent: () => true,
        stagedRecoveryCurrent: () => true,
        stagedConsumeCurrent: () => true,
        onTransferStopped: vi.fn(),
        owner: null,
        sandboxTeamId: null,
        text: PROMPT,
        hand,
      });
    });
    expect(hand).not.toHaveBeenCalled();
    createReply.resolve({ roomInfo: null, task: null });
    send(editor);
    await waitFor(() => expect(settled).toHaveBeenCalled());
    expect(
      host.sent().filter(({ method }) => method === "epic.create"),
    ).toEqual([]);
    expect(settled).toHaveBeenCalledWith(false);
    available = true;
    await waitFor(() =>
      expect(useLandingDraftStore.getState().drafts).toHaveLength(0),
    );
  });

  async function settleMovingDraft(outcome: "destination" | "rollback") {
    const {
      main,
      host,
      bound,
      destination,
      destinationId,
      createStarted,
      createReply,
      editor,
      draftId,
      hostRows,
    } = await prepareTwoWindowSend();
    const { send, settled } = mountLanding(host);
    const releaseCreate = () =>
      createReply.resolve({ roomInfo: null, task: null });
    testSignal.addEventListener("abort", releaseCreate, { once: true });
    try {
      const completion = sendBoundDraft(bound, draftId, () => send(editor));
      const first = await untilAborted(
        Promise.race([
          createStarted.promise.then(() => "started" as const),
          completion.then(() => "settled" as const),
        ]),
        testSignal,
      );
      expect(first).toBe("started");
      if (outcome === "rollback") main.hold("account-switch");
      const moved = main.windows.moveLandingDraft(
        "account-switch",
        destinationId,
        draftId,
      );
      if (moved === null) throw new Error("draft did not move");
      bound.track(moved.accepted);
      await untilAborted(moved.accepted, testSignal);
      const received = destination
        .firstSnapshot()
        .landingDrafts.find((row) => row.id === draftId);
      if (!received?.ownershipEpoch)
        throw new Error("destination did not receive ownership");
      expect(received.content).toEqual(editor.getJSON());
      expect(main.draftIds("account-switch")).not.toContain(draftId);
      let owner = destinationId;
      let saved = received;
      const receipts: { epoch: string | null; answer: string }[] = [];
      const rollBackToSource = async () => {
        const rollback = main.windows.rollbackLandingDraftMove(moved);
        if (rollback === null) throw new Error("rollback refused");
        bound.track(rollback);
        await untilAborted(rollback, testSignal);
        const row = main.windows
          .landingProjection("account-switch")
          .landingDrafts.find((draft) => draft.id === draftId);
        if (!row?.ownershipEpoch) throw new Error("no restored owner");
        expect(row.ownershipEpoch).not.toBe(received.ownershipEpoch);
        expect(destination.firstSnapshot().landingDrafts).toEqual([]);
        const stale = useLandingDraftStore
          .getState()
          .drafts.find((draft) => draft.id === draftId);
        if (stale === undefined) throw new Error("source notice was not held");
        expect(stale.ownershipEpoch ?? null).toBeNull();
        const call = bound.sends.call.bind(bound.sends);
        vi.spyOn(bound.sends, "call").mockImplementation((request) => {
          const answer = call(request);
          if (
            request.kind === "retire-draft" &&
            request.draftId === draftId &&
            request.confirmedSource?.kind === "row"
          )
            receipts.push({
              epoch: request.confirmedSource.ownershipEpoch,
              answer: answer.kind,
            });
          return answer;
        });
        return row;
      };
      if (outcome === "rollback") {
        saved = await rollBackToSource();
        owner = "account-switch";
      } else {
        expect(useLandingDraftStore.getState().drafts).not.toContainEqual(
          expect.objectContaining({ id: draftId }),
        );
      }

      createReply.resolve({ roomInfo: null, task: null });
      await untilAborted(completion, testSignal);
      expect(settled).toHaveBeenCalledWith(true);
      await main.disk.flush();
      expect(main.store.retiredState(draftId)).toBe("live");
      const retirement = main.store.retirementSnapshot();
      expect(retirement.retiredIds).not.toBeNull();
      expect(retirement.pendingIds ?? []).not.toContain(draftId);
      expect(
        main.view().deliveries.some((delivery) => delivery.draftId === draftId),
      ).toBe(false);
      if (outcome === "rollback") {
        expect(receipts).toEqual([{ epoch: null, answer: "unavailable" }]);
        expect(landingMocks.navigate).not.toHaveBeenCalled();
        main.deliver("account-switch");
        expect(useLandingDraftStore.getState().drafts).toContainEqual(
          expect.objectContaining({
            id: draftId,
            ownershipEpoch: saved.ownershipEpoch,
            content: editor.getJSON(),
          }),
        );
      }
      expect(
        main.windows.landingProjection(owner).landingDrafts,
      ).toContainEqual(saved);
      expect(
        main.disk.durableWindowSnapshots()?.[owner]?.landingDrafts,
      ).toContainEqual(
        expect.objectContaining({
          id: draftId,
          ownershipEpoch: saved.ownershipEpoch,
          content: editor.getJSON(),
        }),
      );
      expect(hostRows.has(draftId)).toBe(true);
      expect(
        host.sent().filter(({ method }) => method === "epic.create"),
      ).toHaveLength(1);
    } finally {
      testSignal.removeEventListener("abort", releaseCreate);
      releaseCreate();
      if (outcome === "rollback" && !testSignal.aborted)
        main.deliver("account-switch");
    }
  }

  it("rejects a confirmed receipt before account binding and while signed out", async () => {
    const {
      desktop: main,
      preferences,
      session,
      sends,
    } = await installAccountLandingSendsMain(false);
    const windowId = "account-switch";
    const draftId = "unbound-confirmed-receipt";
    useLandingDraftStore.getState().createDraftWithId(draftId, null);
    await editBoundDraftBeforeSubmit(
      draftId,
      editorHandleForPrompt(PROMPT).getJSON(),
    );
    const admission = preferences.admissions.current();
    const clearRevision = admission.clearRevision ?? 0;
    const confirmedSource = {
      kind: "row",
      ownershipEpoch: null,
      writeAdmissionId: admission.writeAdmissionId ?? admission.admissionId,
      clearRevision,
    } as const;
    const request = {
      kind: "retire-draft",
      draftId,
      clearRevision,
      deleteTarget: null,
      hostDeleted: false,
      hostDelivered: true,
      confirmedAccountId: "user-a",
      confirmedSource,
    } as const;
    expect(
      main.windows.canRetireConfirmedLandingDraft(
        windowId,
        draftId,
        "user-a",
        confirmedSource,
      ),
    ).toBe(true);
    const call = () => sends.call(request);
    expect(call().kind).toBe("unavailable");
    const storeSession = new DesktopStateTestAuthSession();
    main.store.bindDraftAccountSession(storeSession);
    expect(call().kind).toBe("unavailable");
    expect(main.store.retiredState(draftId)).toBe("live");
    storeSession.set(session.get());
    expect(call().kind).toBe("draft-retired");
    expect(main.store.retiredState(draftId)).toBe("retired");
  });

  function bindCloud() {
    vi.spyOn(routing, "readProcessHostRpcTierPlan").mockReturnValue(
      routing.createHostRpcTierPlan(poolEntry),
    );
    const cloud = new FakeDraftCloud("user-a");
    if (!signIn) throw new Error("missing account binding");
    vi.spyOn(hostRuntime, "getHostBindingSnapshot").mockReturnValue({
      ...signIn.binding,
      hostClient: cloud.hostClient,
    });
    return cloud;
  }
  async function installSavedVersion({
    draftId,
    hostId,
    storeId,
    content,
    state,
    pending,
    cloudRoute,
  }: {
    draftId: string;
    hostId: string;
    storeId: string;
    content: JsonContent;
    state: string;
    pending: boolean;
    cloudRoute: boolean;
  }) {
    const listed = landingHostDocument({
      draftId,
      ownerHostId: hostId,
      origin: "own",
      revision: 4,
      content:
        state === "clean"
          ? content
          : editorHandleForPrompt("old draft").getJSON(),
    });
    expect(applyLandingHostDocument(listed, listed.portable.content)).toBe(
      true,
    );
    const { draftGeneration } = await editBoundDraftBeforeSubmit(
      draftId,
      content,
    );

    landingDraftRememberSynced(
      draftId,
      4,
      state === "clean" ? draftGeneration : 0,
      {
        ownerHostId: hostId,
        numberedBy: cloudRoute ? "cloud" : undefined,
      },
    );
    rememberLandingSave(listed, {
      hostId,
      owner: "user-a",
      storeId: cloudRoute ? CLOUD_DRAFT_STORE_ID : storeId,
      generation: null,
    });
    if (pending) {
      const base = landingSaveFor(draftId, hostId)?.proof;
      if (!base) throw new Error("missing acknowledged base");
      landingDraftRememberSynced(draftId, 4, 0, {
        ownerHostId: hostId,
        numberedBy: cloudRoute ? "cloud" : undefined,
        mirrorBase: base,
      });
    }
    const saving = {
      ...listed,
      lastTouchedAt: 2,
      portable: { ...listed.portable, content: content },
    };
    if (pending)
      rememberLandingSave(saving, {
        hostId,
        owner: "user-a",
        storeId: cloudRoute ? CLOUD_DRAFT_STORE_ID : storeId,
        generation: draftGeneration,
      });
    const stored =
      state === "outstanding" ? { ...saving, revision: 5 } : listed;
    return stored;
  }
  it.each(
    ["checked", "rc1", "cloud"].flatMap((route) =>
      ["clean", "dirty", "outstanding", "uncommitted"].map((state) => ({
        route,
        state,
      })),
    ),
  )(
    "cleans up only the submitted revision after a desktop $route Send ($state)",
    async ({ route, state }) => {
      const pending = state === "outstanding" || state === "uncommitted";
      const expectedRevision = state === "outstanding" ? 5 : 4;
      const storeId = "7b1e74b5-7538-4ad8-b3af-c8905608523c";
      const draftId = "sent-at-revision-four";
      const editor = editorHandleForPrompt(PROMPT);
      let rows: DraftDocument[] = [];
      const host = createAccountHost({
        "epic.create": () => ({ roomInfo: null, task: null }),
        "drafts.list": () => ({
          scopeId: null,
          storeId,
          drafts: rows,
          tombstones: [],
          snapshotSeq: 0,
        }),
        "drafts.delete": () => {
          rows = [];
          return { deleted: true };
        },
        "drafts.deleteChecked": (request) => {
          if (
            !("kind" in request) ||
            request.expectedRevision !== expectedRevision ||
            request.storeId !== storeId ||
            request.draftId !== draftId
          )
            throw new Error("wrong cleanup");
          rows = [];
          return { operationId: request.operationId, status: "deleted" };
        },
      });
      host.signIn("user-a");
      registerPersonalDraftComputers("user-a", [host.hostId]);
      const bound = await installAccountLandingSendsMain(true);
      setLandingPlacementHostReader(() => host.hostId);
      const cloudRoute = route === "cloud";
      const stored = await installSavedVersion({
        draftId,
        hostId: host.hostId,
        storeId,
        content: editor.getJSON(),
        state,
        pending,
        cloudRoute,
      });
      const { send, settled } = mountLanding(host);
      recordNegotiatedHostManifest(host.hostId, {
        "epic.create": { major: 1, minor: 2 },
        "drafts.list": { major: 2, minor: 2 },
        "drafts.deleteChecked": { major: 1, minor: route === "rc1" ? 0 : 1 },
        "drafts.delete": { major: 1, minor: 0 },
      });
      await untilAborted(
        sendBoundDraft(bound, draftId, () => send(editor)),
        testSignal,
      );
      expect(settled).toHaveBeenCalledWith(true);
      expect(host.sent().map((item) => item.method)).toEqual(["epic.create"]);
      expect(
        bound.desktop.view().deliveries.find((item) => item.draftId === draftId)
          ?.deleteTarget?.landing?.expectedRevision,
      ).toBe(pending ? 5 : 4);
      const cloud = cloudRoute ? bindCloud() : null;
      if (cloud) cloud.put(stored);
      else rows = [stored];
      const stop = startHeldLandingSends({
        clientFor: () => host.client,
        deleteClientFor: () => host.client,
      });
      try {
        await waitFor(() =>
          expect(
            bound.desktop
              .view()
              .deliveries.find((item) => item.draftId === draftId),
          ).toMatchObject({ deleteTarget: null, final: true }),
        );
        expect(rows).toEqual([]);
        if (cloud) {
          expect(cloud.deletes).toEqual([{ draftId, expectedRevision }]);
          expect(cloud.document(draftId)).toBeNull();
        } else {
          expect(
            host
              .sent()
              .slice(1)
              .map((item) => item.method),
          ).toEqual(
            route === "rc1"
              ? ["drafts.list", "drafts.delete"]
              : [...(pending ? ["drafts.list"] : []), "drafts.deleteChecked"],
          );
        }
        expect(
          useLandingDraftStore.getState().drafts.map((row) => row.id),
        ).not.toContain(draftId);
      } finally {
        stop();
      }
    },
  );

  it("removes a foreign Send through its original cloud revision and retries only that version", async () => {
    const host = createAccountHost({
      "epic.create": () => ({ roomInfo: null, task: null }),
    });
    host.signIn("user-a");
    registerPersonalDraftComputers("user-a", [host.hostId]);
    const bound = await installAccountLandingSendsMain(true);
    const { desktop: main } = bound;
    setLandingPlacementHostReader(() => host.hostId);
    recordNegotiatedHostManifest(host.hostId, {
      "epic.create": { major: 1, minor: 2 },
      "drafts.delete": { major: 1, minor: 0 },
      "drafts.retract": { major: 1, minor: 0 },
    });

    const editor = editorHandleForPrompt(PROMPT);
    const draftId = "unchanged-foreign-send";
    expect(
      applyLandingHostDocument(
        {
          ...landingHostDocument({
            draftId,
            ownerHostId: "offline-owner-a",
            origin: "replica",
            revision: 0,
            content: editor.getJSON(),
          }),
          workspace: { folders: [], primaryPath: null, folderInfoByPath: {} },
        },
        editor.getJSON(),
      ),
    ).toBe(true);
    await editBoundDraftBeforeSubmit(draftId, editor.getJSON());
    await flushLandingDraftProjection();
    expect(
      useLandingDraftStore.getState().drafts.find(({ id }) => id === draftId),
    ).toMatchObject({
      id: draftId,
      ownerHostId: "offline-owner-a",
      origin: "replica",
      hostRevision: 0,
      content: editor.getJSON(),
    });

    const { send, settled } = mountLanding(host);
    recordNegotiatedHostManifest(host.hostId, {
      "epic.create": { major: 1, minor: 2 },
      "drafts.delete": { major: 1, minor: 0 },
      "drafts.retract": { major: 1, minor: 0 },
    });
    const completion = sendBoundDraft(bound, draftId, () => send(editor));
    await untilAborted(completion, testSignal);
    expect(settled).toHaveBeenCalledWith(true);

    await untilAborted(
      main.whenView((view) =>
        view.deliveries.some(
          (delivery) =>
            delivery.draftId === draftId &&
            delivery.deleteTarget?.hostId === "offline-owner-a",
        ),
      ),
      testSignal,
    );
    expect(
      main.view().deliveries.find((delivery) => delivery.draftId === draftId),
    ).toMatchObject({
      deleteTarget: {
        hostId: "offline-owner-a",
        accountId: "user-a",
      },
    });
    expect(host.sent()).toContainEqual({
      method: "epic.create",
      account: "user-a",
    });
    const cloud = bindCloud();
    cloud.put(
      landingHostDocument({
        draftId,
        ownerHostId: "offline-owner-a",
        origin: "own",
        revision: 6,
        content: editor.getJSON(),
      }),
    );
    const attempted = Promise.withResolvers<void>();
    cloud.handlers.delete = (request) => {
      if (cloud.deletes.length === 1) {
        attempted.resolve();
        throw new Error("temporary cloud failure");
      }
      return cloud.serve.delete(request);
    };
    const follow = () =>
      startHeldLandingSends({
        clientFor: () => null,
        deleteClientFor: () => null,
      });
    const stop = follow();
    try {
      await waitFor(() => expect(cloud.deletes).toHaveLength(1));
      await untilAborted(attempted.promise, testSignal);
      expect(
        main.view().deliveries.find((item) => item.draftId === draftId),
      ).toMatchObject({
        final: true,
        deleteTarget: { landing: { boundRevision: 6 } },
      });
    } finally {
      stop();
    }
    const retry = follow();
    try {
      await waitFor(() =>
        expect(
          main.view().deliveries.find((item) => item.draftId === draftId),
        ).toMatchObject({ final: true, deleteTarget: null }),
      );
      expect(cloud.document(draftId)).toBeNull();
      expect(cloud.deletes).toEqual([
        { draftId, expectedRevision: 6 },
        { draftId, expectedRevision: 6 },
      ]);
      expect(cloud.listings).toHaveLength(1);
      expect(
        host.sent().filter(({ method }) => method.startsWith("drafts.")),
      ).toEqual([]);
    } finally {
      retry();
    }
  });

  async function openOtherDevice(
    document: Extract<DraftDocument, { kind: "landing" }>,
  ) {
    vi.resetModules();
    const other = await import("@/stores/home/landing-draft-store");
    const { useTabsStore: tabs } = await import("@/stores/tabs/store");
    const commands = await import("@/stores/tabs/tab-command-coordinator");
    commands.tabCommandCoordinator.installSourceReconciliation();
    const id = document.draftId;
    expect(
      other.applyLandingHostDocument(document, document.portable.content),
    ).toBe(true);
    other.useLandingDraftStore.getState().openDraft(id);
    const ref = { kind: "draft" as const, id };
    tabs.setState({
      items: [{ kind: "tab", id: tabItemId(ref), ref }],
      activeItemId: tabItemId(ref),
      stripOrder: [ref],
    });
    const check = () => {
      expect(selectHostFocusedRef(tabs.getState())).toEqual(ref);
      expect(
        other.useLandingDraftStore.getState().drafts.find((d) => d.id === id)
          ?.content,
      ).toEqual(document.portable.content);
    };
    check();
    return check;
  }
  async function mountSendingEditor(
    host: AccountHost,
    draftId: string,
    initial: JsonContent,
  ) {
    const runtime = draftRuntimeRegistry.getOrHydrate(draftId);
    if (!runtime) throw new Error("missing draft runtime");
    tabCommandCoordinator.installSourceReconciliation();
    useLandingDraftStore.getState().openDraft(draftId);
    const ref = { kind: "draft" as const, id: draftId };
    useTabsStore.setState({
      items: [{ kind: "tab", id: tabItemId(ref), ref }],
      activeItemId: tabItemId(ref),
      stripOrder: [ref],
    });
    const ready = Promise.withResolvers<void>();
    const editor = createRef<ComposerPromptEditorHandle>();
    render(
      <ComposerPromptEditor
        ref={editor}
        initialContent={initial}
        initialSelection={null}
        pickerStore={createComposerPickerStore()}
        placeholder="test"
        editorClassName={undefined}
        stabilizeImageAttachmentCaret={false}
        isActive
        disabled={false}
        slashProviderId={null}
        hasPastedImageBytes={null}
        ingestPastedComposerImages={null}
        onDocumentChange={(content, selection) =>
          runtime.setSnapshot(content, selection)
        }
        onSelectionChange={(selection, changed) => {
          if (!changed) runtime.setSelection(selection);
        }}
        onSubmit={() => undefined}
        onPaste={() => undefined}
        onDragOver={() => undefined}
        onDrop={() => undefined}
        onKeyDown={undefined}
        onFocus={() => undefined}
        onBlur={() => undefined}
        onEditorReady={() => ready.resolve()}
      />,
      { wrapper: queryClientWrapper(host.queryClient) },
    );
    await untilAborted(ready.promise, testSignal);
    const handle = editor.current;
    if (!handle) throw new Error("missing mounted editor");
    return handle;
  }

  it.each([
    { minor: 1, success: true },
    { minor: 0, success: true },
    { minor: 1, success: false },
    { minor: 0, success: false },
  ])(
    "keeps the submitting tab through a competing draft with delete 1.$minor (created=$success)",
    async ({ minor, success }) => {
      const draftId = "held-during-create";
      const storeId = "7b1e74b5-7538-4ad8-b3af-c8905608523c";
      const started = Promise.withResolvers<void>();
      const answer = Promise.withResolvers<void>();
      const initial = editorHandleForPrompt(PROMPT).getJSON();
      const phone = editorHandleForPrompt("newer on phone").getJSON();
      let rows: DraftDocument[] = [];
      const host = createAccountHost({
        "epic.create": async () => {
          started.resolve();
          await answer.promise;
          if (!success)
            throw new HostRpcError({
              code: "FORBIDDEN",
              message: "create refused",
              method: "epic.create",
              requestId: "refused",
              fatalDetails: null,
            });
          return { roomInfo: null, task: null };
        },
        "drafts.list": () => ({
          scopeId: null,
          storeId,
          drafts: rows,
          tombstones: [],
          snapshotSeq: 0,
        }),
        "drafts.deleteChecked": ({ operationId }) => ({
          operationId,
          status: "conflict",
        }),
      });
      host.signIn("user-a");
      registerPersonalDraftComputers("user-a", [host.hostId]);
      const bound = await installAccountLandingSendsMain(true);
      setLandingPlacementHostReader(() => host.hostId);
      const original = await installSavedVersion({
        draftId,
        hostId: host.hostId,
        storeId,
        content: initial,
        state: "clean",
        pending: false,
        cloudRoute: false,
      });
      rows = [original];
      const { send } = mountLanding(host);
      recordNegotiatedHostManifest(host.hostId, {
        "epic.create": { major: 1, minor: 2 },
        "drafts.list": { major: 2, minor: 2 },
        "drafts.upsert": { major: 2, minor: 1 },
        "drafts.deleteChecked": { major: 1, minor },
        "drafts.delete": { major: 1, minor: 0 },
      });
      const ready = Promise.withResolvers<void>();
      const stream = drivenDraftStreamClient(() => ready.resolve());
      const session = acquireDraftMirrorSession({
        hostId: host.hostId,
        client: host.client,
        streamClient: stream.client,
        timing: undefined,
      });
      bound.beforeClose(() => releaseDraftMirrorSession(host.hostId));
      await untilAborted(ready.promise, testSignal);
      const editor = await mountSendingEditor(host, draftId, initial);
      const active = () => selectHostFocusedRef(useTabsStore.getState());
      expect(active()).toEqual({ kind: "draft", id: draftId });
      const newer = landingHostDocument({
        draftId,
        ownerHostId: host.hostId,
        origin: "own",
        revision: 5,
        content: phone,
      });
      rows = [newer];
      host.messenger.setHandlerAtVersion(
        "drafts.upsert",
        { major: 2, minor: 1 },
        ({ draft }) => {
          if (draft.draftId === draftId)
            return { outcome: "conflict" as const, draft: newer };
          if (draft.kind !== "landing")
            throw new Error("expected a landing draft");
          const saved = { ...original, ...draft, revision: 1 };
          rows.push(saved);
          return { draft: saved };
        },
      );
      const checkOther =
        success && minor === 1 ? await openOtherDevice(newer) : null;
      const complete = sendBoundDraft(bound, draftId, () => send(editor));
      const content = () =>
        useLandingDraftStore.getState().drafts.find((d) => d.id === draftId)
          ?.content;
      try {
        await untilAborted(started.promise, testSignal);
        const applied = vi.spyOn(landingStore, "applyLandingHostDocuments");
        stream.emitFrame({
          kind: "upsert",
          draftId,
          revision: 5,
          storeSeq: 1,
          draft: newer,
          hasBinaryPayload: false,
        });
        await waitFor(() => expect(applied).toHaveBeenCalledWith([newer]));
        expect.soft(content()).toEqual(initial);
        await session.refresh();
        expect.soft(content()).toEqual(initial);
      } finally {
        answer.resolve();
        await untilAborted(complete, testSignal);
      }
      expect(
        host.sent().filter((call) => call.method === "epic.create"),
      ).toHaveLength(1);
      if (!success) {
        expect(active()).toEqual({ kind: "draft", id: draftId });
        expect(content()).toEqual(initial);
        useLandingDraftStore
          .getState()
          .setDraftSelection(draftId, { from: 2, to: 2 });
        await session.refresh();
        // The conflict may have moved this tab onto an independent draft.
        // The active editor must keep the text whose create was refused.
        const focused = active();
        if (focused?.kind !== "draft")
          throw new Error("lost the failed Send tab");
        expect(
          useLandingDraftStore
            .getState()
            .drafts.find((d) => d.id === focused.id)?.content,
        ).toEqual(initial);
        return;
      }
      expect(active()?.kind).toBe("epic");
      expect(useTabsStore.getState().stripOrder).toEqual([active()]);
      expect(landingMocks.navigate).toHaveBeenCalledTimes(1);
      const stop = startHeldLandingSends({
        clientFor: () => host.client,
        deleteClientFor: () => host.client,
      });
      try {
        await waitFor(() =>
          expect(useLandingDraftStore.getState().drafts).toMatchObject([
            { content: phone, closedOnThisDevice: true },
          ]),
        );
        checkOther?.();
        expect(content()).toBeUndefined();
        expect(active()?.kind).toBe("epic");
        expect(useTabsStore.getState().stripOrder).toEqual([active()]);
        expect(
          host.sent().some((call) => call.method === "drafts.delete"),
        ).toBe(false);
      } finally {
        stop();
      }
    },
  );
});

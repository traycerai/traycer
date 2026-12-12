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

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { HostTransportFailureError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { DraftDocument } from "@traycer/protocol/host";
import type { GetTaskContextsResponse } from "@traycer/protocol/host/epic/unary-schemas";
import type { HostOwnershipResult } from "@traycer-clients/shared/host-client/host-ownership";

import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import { useLandingComposerActions } from "@/components/home/hooks/use-landing-composer-actions";
import type { LandingPlacementTarget } from "@/lib/composer/landing-placement";
import * as landingSendsPort from "@/lib/persist/landing-sends-port";
import { installDesktopLandingSends } from "@/lib/persist/landing-sends-port";
import { LandingSendsTestMain } from "@/lib/persist/__tests__/landing-sends-test-main";
import { ManualSendsClock } from "@/lib/persist/__tests__/undelivered-sends-test-main";
import {
  DesktopStateTestAuthSession,
  DesktopStateTestMain,
} from "@/lib/persist/__tests__/desktop-state-test-bridge";
import { createDesktopPerWindowProjectionBridge } from "@/lib/windows/per-window-projection-debounce";
import {
  applyDesktopClear,
  installedAccountPreferences,
  openDesktopPreferences,
  requestDesktopClear,
  subscribeAccountPreferences,
} from "@/lib/persist/preference-storage";
import { startAccountPreferenceEdge } from "@/providers/account-preference-edge";
import { EpicSessionLifecycleBridge } from "@/providers/auth-lifecycle-bridge";
import {
  createAccountHost,
  type AccountHost,
} from "@/lib/host/__tests__/account-host-fixtures";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import {
  applyLandingHostDocument,
  applyLandingDraftDesktopProjection,
  flushLandingDraftProjection,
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

const IMAGE_BYTES = new Uint8Array([104, 101, 108, 108, 111]);
const IMAGE_HASH = "d".repeat(64);
const PROMPT = "send this across the switch";
let signIn: RealSignInBinding | null = null;
let desktopSends: LandingSendsTestMain | null = null;
let preferenceMain: DesktopStateTestMain | null = null;
let stopPreferenceEdge: (() => void) | null = null;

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
  const HostWrapper = hostRuntimeWrapper(landingMocks.writePressBinding);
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
  const runtime = draftRuntimeRegistry.attach(draftId);
  if (runtime === null) throw new Error("draft runtime was not bound");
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
    desktopSends?.windows.landingProjection("account-switch");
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

  beforeEach(async () => {
    signIn = await createRealSignInBinding();
    landingMocks.writePressBinding = signIn.binding;
  });

  afterEach(async () => {
    cleanup();
    setLandingDraftDesktopProjectionBridge(null);
    setLandingPlacementHostReader(null);
    vi.restoreAllMocks();
    stopPreferenceEdge?.();
    stopPreferenceEdge = null;
    await preferenceMain?.quit();
    preferenceMain = null;
    signIn?.dispose();
    signIn = null;
    landingMocks.writePressBinding = null;
    await desktopSends?.remove();
    desktopSends = null;
    vi.useRealTimers();
  });

  async function installLandingSendsMain(): Promise<void> {
    const main = await LandingSendsTestMain.start(null);
    desktopSends = main;
    const preload = main.openWindow("account-switch");
    installDesktopLandingSends(preload.landingSends);
    setLandingDraftDesktopProjectionBridge(
      createDesktopPerWindowProjectionBridge({
        update: preload.updateWindowState,
      }),
    );
    applyLandingDraftDesktopProjection(preload.firstSnapshot());
    preload.onSnapshot(applyLandingDraftDesktopProjection);
    useLandingDraftStore.getState().createDraftWithId("owner-read-send", null);
    await flushLandingDraftProjection();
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

  async function installAccountLandingSendsMain(): Promise<void> {
    const session = new DesktopStateTestAuthSession();
    session.set({
      status: "signed-in",
      token: "test-token",
      profile: {
        userId: "user-a",
        userName: "user-a",
        email: "user-a@example.com",
      },
      credentialVersion: 0,
    });
    const preferences = await DesktopStateTestMain.createWithSession(session);
    preferenceMain = preferences;
    const main = await LandingSendsTestMain.attachWithDraftAccount(
      preferences.service,
      preferences.directory,
      new ManualSendsClock(),
      session,
    );
    desktopSends = main;
    const preload = main.openWindow("account-switch");
    installDesktopLandingSends(preload.landingSends);
    setLandingDraftDesktopProjectionBridge(
      createDesktopPerWindowProjectionBridge({
        update: preload.updateWindowState,
      }),
    );
    applyLandingDraftDesktopProjection(preload.firstSnapshot());
    preload.onSnapshot(applyLandingDraftDesktopProjection);
    await openDesktopPreferences(preferences.bridge);

    const accountInstalled = Promise.withResolvers<void>();
    const stopWatching = subscribeAccountPreferences(() => {
      if (installedAccountPreferences() === "user-a")
        accountInstalled.resolve();
    });
    stopPreferenceEdge = startAccountPreferenceEdge({
      onLaterEdge: () => undefined,
    });
    if (installedAccountPreferences() === "user-a") accountInstalled.resolve();
    await accountInstalled.promise;
    stopWatching();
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
      expect(draftsHoldingTheSend()).toBe(1);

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
      "epic.getTaskContexts": { major: 1, minor: 4 },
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
      "epic.getTaskContexts": { major: 1, minor: 4 },
    });
    const { send } = mountLandingWithLifecycleBridge(host);
    recordNegotiatedHostManifest(host.hostId, {
      "epic.create": { major: 1, minor: 2 },
      "epic.getTaskContexts": { major: 1, minor: 4 },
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
    await installLandingSendsMain();
    const ownerRead = holdOwnerRead(host.hostId);
    const completion = observeSubmissionCompletion();
    const { send } = mountLanding(host);
    await ownerRead.started;
    const generation = signIn?.auth.chosenSignIn().identityGeneration;

    const draftId = useLandingDraftStore.getState().drafts.at(0)?.id;
    if (draftId === undefined) throw new Error("draft was not created");
    const editor = editorHandleForPrompt(PROMPT);
    const seeded = await editBoundDraftBeforeSubmit(draftId, editor.getJSON());
    send(editor);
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
      await completion;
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
      desktopSends?.windows
        .landingProjection("account-switch")
        .landingDrafts.find(({ id }) => id === draftId)?.content,
    ).toEqual(editor.getJSON());
  });
  it("keeps the sent draft's owner receipt when Clear lands before create succeeds", async () => {
    const createStarted = Promise.withResolvers<void>();
    const createReply = Promise.withResolvers<{ roomInfo: null; task: null }>();
    const host = createAccountHost({
      "epic.create": () => {
        createStarted.resolve();
        return createReply.promise;
      },
      "drafts.delete": () => ({ deleted: true }),
    });
    host.signIn("user-a");
    await installAccountLandingSendsMain();
    setLandingPlacementHostReader(() => host.hostId);
    recordNegotiatedHostManifest(host.hostId, {
      "epic.create": { major: 1, minor: 2 },
      "drafts.delete": { major: 1, minor: 0 },
    });

    const editor = editorHandleForPrompt(PROMPT);
    const draftId = "account-start-clear-receipt";
    expect(
      applyLandingHostDocument(
        landingHostDocument({
          draftId,
          ownerHostId: host.hostId,
          origin: "own",
          revision: 1,
          content: editor.getJSON(),
        }),
        editor.getJSON(),
      ),
    ).toBe(true);
    await editBoundDraftBeforeSubmit(draftId, editor.getJSON());
    await flushLandingDraftProjection();

    const completion = observeSubmissionCompletion();
    const { send, settled } = mountLanding(host);
    send(editor);
    await createStarted.promise;
    expect(host.sent()).toEqual([{ method: "epic.create", account: "user-a" }]);

    const clear = await requestDesktopClear();
    expect(clear).not.toBeNull();
    applyDesktopClear(clear);

    createReply.resolve({ roomInfo: null, task: null });
    await completion;
    await waitFor(() => expect(settled).toHaveBeenCalledWith(true));

    expect(useLandingDraftStore.getState().drafts).not.toContainEqual(
      expect.objectContaining({ id: draftId }),
    );
    expect(landingMocks.navigate).not.toHaveBeenCalled();
    const main = desktopSends;
    if (main === null) throw new Error("landing sends main is missing");
    await waitFor(() => {
      expect(
        main.view().deliveries.find((delivery) => delivery.draftId === draftId),
      ).toMatchObject({
        deleteTarget: { hostId: host.hostId, accountId: "user-a" },
      });
    });
    const stopAcknowledgement = startHeldLandingSends({
      clientFor: () => null,
      deleteClientFor: () => null,
    });
    try {
      await waitFor(() => {
        expect(
          main
            .view()
            .deliveries.find((delivery) => delivery.draftId === draftId),
        ).toMatchObject({
          final: true,
          deleteTarget: { hostId: host.hostId, accountId: "user-a" },
        });
      });
    } finally {
      stopAcknowledgement();
    }

    const stopSends = startHeldLandingSends({
      clientFor: (hostId) => (hostId === host.hostId ? host.client : null),
      deleteClientFor: (hostId) =>
        hostId === host.hostId ? host.client : null,
    });
    try {
      await waitFor(() => {
        expect(host.sent()).toContainEqual({
          method: "drafts.delete",
          account: "user-a",
        });
        expect(
          main
            .view()
            .deliveries.some((delivery) => delivery.draftId === draftId),
        ).toBe(false);
      });
    } finally {
      stopSends();
    }
  });

  it("routes an unchanged foreign Send receipt to its current placement host and retries it", async () => {
    let retractCalls = 0;
    const host = createAccountHost({
      "epic.create": () => ({ roomInfo: null, task: null }),
      "drafts.retract": () => {
        retractCalls += 1;
        if (retractCalls === 1)
          return Promise.reject(new Error("temporary retract failure"));
        return { retracted: true };
      },
    });
    host.signIn("user-a");
    await installAccountLandingSendsMain();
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
        landingHostDocument({
          draftId,
          ownerHostId: "offline-owner-a",
          origin: "replica",
          revision: 0,
          content: editor.getJSON(),
        }),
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
    send(editor);
    await waitFor(() => expect(settled).toHaveBeenCalledWith(true));

    const main = desktopSends;
    if (main === null) throw new Error("landing sends main is missing");
    await waitFor(() => {
      expect(
        main.view().deliveries.find((delivery) => delivery.draftId === draftId),
      ).toMatchObject({
        deleteTarget: {
          hostId: host.hostId,
          accountId: "user-a",
          retract: true,
        },
      });
    });
    expect(host.sent()).toContainEqual({
      method: "epic.create",
      account: "user-a",
    });
    expect(retractCalls).toBe(0);

    const stopAcknowledgement = startHeldLandingSends({
      clientFor: () => null,
      deleteClientFor: () => null,
    });
    try {
      await waitFor(() => {
        expect(
          main
            .view()
            .deliveries.find((delivery) => delivery.draftId === draftId),
        ).toMatchObject({
          final: true,
          deleteTarget: {
            hostId: host.hostId,
            accountId: "user-a",
            retract: true,
          },
        });
      });
    } finally {
      stopAcknowledgement();
    }

    const stopFirstAttempt = startHeldLandingSends({
      clientFor: (hostId) => (hostId === host.hostId ? host.client : null),
      deleteClientFor: (hostId) =>
        hostId === host.hostId ? host.client : null,
    });
    try {
      await waitFor(() => expect(retractCalls).toBe(1));
      expect(
        main.view().deliveries.find((delivery) => delivery.draftId === draftId),
      ).toMatchObject({
        deleteTarget: {
          hostId: host.hostId,
          accountId: "user-a",
          retract: true,
        },
      });
    } finally {
      stopFirstAttempt();
    }

    const stopRetry = startHeldLandingSends({
      clientFor: (hostId) => (hostId === host.hostId ? host.client : null),
      deleteClientFor: (hostId) =>
        hostId === host.hostId ? host.client : null,
    });
    try {
      await waitFor(() => {
        expect(retractCalls).toBe(2);
        expect(
          main
            .view()
            .deliveries.some((delivery) => delivery.draftId === draftId),
        ).toBe(false);
      });
    } finally {
      stopRetry();
    }
    expect(
      host.sent().filter((request) => request.method === "drafts.retract"),
    ).toEqual([
      { method: "drafts.retract", account: "user-a" },
      { method: "drafts.retract", account: "user-a" },
    ]);
    expect(
      host.sent().some((request) => request.method === "drafts.delete"),
    ).toBe(false);
  });
});

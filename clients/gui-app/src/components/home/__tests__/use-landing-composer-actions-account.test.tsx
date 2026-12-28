import { landingSiblingFingerprint } from "@traycer-clients/shared/landing-send-operations";
import "../../../../__tests__/test-browser-apis";
import {
  editorHandleForPrompt,
  imageStoreMocks,
  landingMocks,
  pollMocks,
} from "./use-landing-composer-actions.fixture";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import * as routing from "@traycer-clients/shared/host-client/host-rpc-routing";
import * as hostRuntime from "@/lib/host/runtime";
import { FakeDraftCloud } from "@/lib/drafts/__tests__/fake-draft-cloud";
import { untilAborted } from "@traycer-clients/shared/auth/request-abort";
import { act, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { describe, expect, it, vi } from "vitest";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { HostTransportFailureError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { DraftDocument } from "@traycer/protocol/host";
import type { GetTaskContextsResponse } from "@traycer/protocol/host/epic/unary-schemas";
import type { HostOwnershipResult } from "@traycer-clients/shared/host-client/host-ownership";
import { type ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import { scopedPersistKey, STORE_KEYS } from "@/lib/persist";
import * as landingSendsPort from "@/lib/persist/landing-sends-port";
import { DesktopStateTestAuthSession } from "@/lib/persist/__tests__/desktop-state-test-bridge";
import {
  applyDesktopClear,
  requestDesktopClear,
} from "@/lib/persist/preference-storage";
import { createAccountHost } from "@/lib/host/__tests__/account-host-fixtures";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import {
  applyLandingHostDocument,
  flushLandingDraftProjection,
  setLandingDraftDesktopProjectionBridge,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import {
  selectInitialChatHandoff,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import { startHeldLandingSends } from "@/lib/epics/held-landing-sends";
import { setLandingPlacementHostReader } from "@/lib/drafts/draft-local-edits";
import { registerPersonalDraftComputers } from "@/lib/drafts/__tests__/draft-computers";
import {
  setupLandingAccountWindow,
  testSignal,
  PROMPT,
  signIn,
  boundWindow,
  mountLanding,
  mountLandingWithLifecycleBridge,
  sendBoundDraft,
  editBoundDraftBeforeSubmit,
  installAccountLandingSendsMain,
  landingHostDocument,
  installSavedVersion,
} from "./landing-account-window.fixture";

const IMAGE_BYTES = new Uint8Array([104, 101, 108, 108, 111]);
const IMAGE_HASH = "d".repeat(64);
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

describe("home Send across an account change", () => {
  setupLandingAccountWindow();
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
});

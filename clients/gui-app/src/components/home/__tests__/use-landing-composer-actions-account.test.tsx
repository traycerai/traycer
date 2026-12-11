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
import type { GetTaskContextsResponse } from "@traycer/protocol/host/epic/unary-schemas";
import type { HostOwnershipResult } from "@traycer-clients/shared/host-client/host-ownership";
import type {
  LandingSendSettlement,
  LandingSendClaim,
  LandingSendClaimResponse,
  LandingSendStamp,
  LandingSendsRequest,
  LandingSendsView,
} from "@traycer-clients/shared/landing-send-operations";
import { landingDraftContentFingerprint } from "@traycer-clients/shared/landing-send-operations";

import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import { useLandingComposerActions } from "@/components/home/hooks/use-landing-composer-actions";
import type { LandingPlacementTarget } from "@/lib/composer/landing-placement";
import * as landingSendsPort from "@/lib/persist/landing-sends-port";
import {
  installDesktopLandingSends,
  type LandingSendsBridge,
  type LandingSendSettleResult,
  useLandingSendStamps,
} from "@/lib/persist/landing-sends-port";
import { LandingSendsTestMain } from "@/lib/persist/__tests__/landing-sends-test-main";
import { createDesktopPerWindowProjectionBridge } from "@/lib/windows/per-window-projection-debounce";
import { EpicSessionLifecycleBridge } from "@/providers/auth-lifecycle-bridge";
import {
  createAccountHost,
  type AccountHost,
} from "@/lib/host/__tests__/account-host-fixtures";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import {
  applyLandingDraftDesktopProjection,
  flushLandingDraftProjection,
  landingDraftFingerprint,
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

const IMAGE_BYTES = new Uint8Array([104, 101, 108, 108, 111]);
const IMAGE_HASH = "d".repeat(64);
const PROMPT = "send this across the switch";
let signIn: RealSignInBinding | null = null;
let desktopSends: LandingSendsTestMain | null = null;
const landingStampWaiterDisposers = new Set<() => void>();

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

function waitForMainLandingStamp(draftId: string): Promise<LandingSendStamp> {
  const readStamp = (): LandingSendStamp | undefined =>
    desktopSends?.stamps()[draftId];
  const current = readStamp();
  if (current !== undefined) return Promise.resolve(current);
  if (desktopSends === null)
    throw new Error("desktop landing sends main is not installed");

  const admitted = Promise.withResolvers<LandingSendStamp>();
  let unsubscribe: (() => void) | null = null;
  let disposed = false;
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    unsubscribe?.();
    landingStampWaiterDisposers.delete(dispose);
  };
  unsubscribe = useLandingSendStamps.subscribe(() => {
    const stamp = readStamp();
    if (stamp === undefined) return;
    dispose();
    admitted.resolve(stamp);
  });
  landingStampWaiterDisposers.add(dispose);
  const afterSubscribe = readStamp();
  if (afterSubscribe !== undefined) {
    dispose();
    admitted.resolve(afterSubscribe);
  }
  return admitted.promise;
}

function holdDurableLandingClaimAck(bridge: LandingSendsBridge): {
  readonly claimed: Promise<LandingSendClaim>;
  readonly syncKinds: LandingSendsRequest["kind"][];
  readonly acknowledge: () => void;
} {
  if (desktopSends === null)
    throw new Error("desktop landing sends main is not installed");
  const main = desktopSends;
  const requestClaim = Promise.withResolvers<LandingSendClaim>();
  const reply = Promise.withResolvers<void>();
  const syncKinds: LandingSendsRequest["kind"][] = [];
  const call = bridge.call.bind(bridge);
  bridge.call = (request) => {
    syncKinds.push(request.kind);
    return call(request);
  };
  bridge.claim = (request) => {
    const answer = main.store.claim(
      request,
      "account-switch",
      {
        fingerprint: (windowId, draftId) => {
          const draft = main.windows
            .get(windowId)
            .landingDrafts.find((entry) => entry.id === draftId);
          return draft === undefined
            ? null
            : landingDraftContentFingerprint(draft.content);
        },
        recovered: (draftId, fingerprint) =>
          main.windows.hasDurableRecoveryDraft(draftId, fingerprint),
      },
      () => "allowed",
    );
    if (answer.kind !== "claimed") return Promise.resolve(answer);
    requestClaim.resolve(request);
    return reply.promise.then((): LandingSendClaimResponse => answer);
  };
  return {
    claimed: requestClaim.promise,
    syncKinds,
    acknowledge: () => reply.resolve(),
  };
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
    for (const dispose of landingStampWaiterDisposers) dispose();
    cleanup();
    setLandingDraftDesktopProjectionBridge(null);
    vi.restoreAllMocks();
    signIn?.dispose();
    signIn = null;
    landingMocks.writePressBinding = null;
    await desktopSends?.remove();
    desktopSends = null;
    vi.useRealTimers();
  });

  async function installLandingSendsMain() {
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
    return preload;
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

  async function makeHeldListWithOtherDraftDelete(
    host: AccountHost,
    draftId: string,
    stamp: LandingSendStamp,
  ): Promise<{
    readonly otherDraftId: string;
    readonly view: LandingSendsView;
  }> {
    const main = desktopSends;
    if (main === null) throw new Error("desktop landing sends main is missing");

    const otherDraftId = "other-draft-with-pending-delete";
    useLandingDraftStore.getState().createDraftWithId(otherDraftId, null);
    await flushLandingDraftProjection();
    const otherDraft = useLandingDraftStore
      .getState()
      .drafts.find(({ id }) => id === otherDraftId);
    if (otherDraft === undefined)
      throw new Error("other draft was not created");

    const otherStamp: LandingSendStamp = {
      ...stamp,
      epicId: `${stamp.epicId}-other-draft`,
      draftHostId: host.hostId,
      sentAt: stamp.sentAt + 1,
      fingerprint: landingDraftFingerprint(otherDraft),
    };
    expect(landingSendsPort.stampLandingSend(otherDraftId, otherStamp)).toBe(
      "stamped",
    );
    const syncFailure = vi
      .spyOn(main.fs, "syncDirectory")
      .mockImplementationOnce(() => {
        throw Object.assign(new Error("directory sync failed"), {
          code: "EIO",
        });
      });
    const settlement = landingSendsPort.settleLandingSend({
      draftId: otherDraftId,
      stamp: otherStamp,
      outcome: "landed",
    });
    syncFailure.mockRestore();
    expect(settlement).toBe("unavailable");

    const view = landingSendsPort.readLandingSendStamps();
    expect(view?.coverage).toBe("fresh-only");
    expect(Object.hasOwn(view?.stamps ?? {}, draftId)).toBe(false);
    expect(Object.hasOwn(view?.clearedStamps ?? {}, draftId)).toBe(false);
    expect(view?.deliveries).toContainEqual(
      expect.objectContaining({ draftId: otherDraftId, writePending: true }),
    );
    if (view === null) throw new Error("held main list was unavailable");
    return { otherDraftId, view };
  }

  function observeSendSettlement(draftId: string): {
    readonly result: Promise<{
      readonly request: {
        readonly draftId: string;
        readonly stamp: LandingSendStamp;
        readonly outcome: LandingSendSettlement;
      };
      readonly response: LandingSendSettleResult;
    }>;
    readonly restore: () => void;
  } {
    const completed = Promise.withResolvers<{
      readonly request: {
        readonly draftId: string;
        readonly stamp: LandingSendStamp;
        readonly outcome: LandingSendSettlement;
      };
      readonly response: LandingSendSettleResult;
    }>();
    const settle = landingSendsPort.settleLandingSend;
    const spy = vi
      .spyOn(landingSendsPort, "settleLandingSend")
      .mockImplementation((request) => {
        const response = settle(request);
        if (request.draftId === draftId)
          completed.resolve({ request, response });
        return response;
      });
    return { result: completed.promise, restore: () => spy.mockRestore() };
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

  it("waits for the durable claim ACK before creating without sync stamp readback", async () => {
    const host = createAccountHost({
      "epic.create": () => ({ roomInfo: null, task: null }),
    });
    host.signIn("user-a");
    const preload = await installLandingSendsMain();
    const held = holdDurableLandingClaimAck(preload.landingSends);
    const { send, settled } = mountLanding(host);

    send(editorHandleForPrompt(PROMPT));
    const request = await held.claimed;
    expect(host.sent()).toEqual([]);
    expect(desktopSends?.stamps()[request.draftId]).toEqual(request.stamp);
    expect(
      desktopSends?.store.claimedHandoffs().get(request.handoff.key),
    ).toEqual({
      accountId: request.stamp.accountId,
      value: request.handoff.value,
    });
    expect(held.syncKinds).not.toContain("stamp");
    expect(held.syncKinds).not.toContain("list");

    await act(async () => {
      held.acknowledge();
      await waitFor(() => expect(settled).toHaveBeenCalledWith(true));
    });

    expect(host.sent()).toEqual([{ method: "epic.create", account: "user-a" }]);
    expect(held.syncKinds).not.toContain("stamp");
    expect(held.syncKinds).not.toContain("list");
  });

  it("checks main when Clear lands before the ACK and its notice is held", async () => {
    const host = createAccountHost({
      "epic.create": () => ({ roomInfo: null, task: null }),
    });
    host.signIn("user-a");
    const preload = await installLandingSendsMain();
    const ownerRead = holdOwnerRead(host.hostId);
    const held = holdDurableLandingClaimAck(preload.landingSends);
    const completion = observeSubmissionCompletion();
    const { send } = mountLanding(host);

    send(editorHandleForPrompt(PROMPT));
    await ownerRead.started;
    const request = await held.claimed;
    ownerRead.resolve();
    await waitFor(() => expect(host.queryClient.isFetching()).toBe(0));
    expect(host.sent()).toEqual([]);
    expect(desktopSends?.store.claimedHandoffs().has(request.handoff.key)).toBe(
      true,
    );

    if (desktopSends === null)
      throw new Error("desktop landing sends main is not installed");
    desktopSends.hold("account-switch");
    await desktopSends.service.clear({ requestId: "clear-before-claim-ack" });
    expect(desktopSends.store.claimedHandoffs().has(request.handoff.key)).toBe(
      false,
    );
    await act(async () => {
      held.acknowledge();
      await completion;
    });

    expect(host.sent()).toEqual([]);
    expect(held.syncKinds).toContain("check-claim");
    expect(held.syncKinds).not.toContain("stamp");
    expect(held.syncKinds).not.toContain("list");
  });

  it("checks main after owner lookup when Clear is committed but its notice is held", async () => {
    const host = createAccountHost({
      "epic.create": () => ({ roomInfo: null, task: null }),
    });
    host.signIn("user-a");
    const preload = await installLandingSendsMain();
    const ownerRead = holdOwnerRead(host.hostId);
    const held = holdDurableLandingClaimAck(preload.landingSends);
    const completion = observeSubmissionCompletion();
    const { send } = mountLanding(host);

    send(editorHandleForPrompt(PROMPT));
    await ownerRead.started;
    const request = await held.claimed;
    expect(host.sent()).toEqual([]);

    held.acknowledge();
    await waitFor(() =>
      expect(
        Object.keys(useInitialChatHandoffStore.getState().handoffs),
      ).toHaveLength(1),
    );
    expect(host.sent()).toEqual([]);

    if (desktopSends === null)
      throw new Error("desktop landing sends main is not installed");
    desktopSends.hold("account-switch");
    await desktopSends.service.clear({ requestId: "clear-held-claim-notice" });
    expect(desktopSends.store.claimedHandoffs().has(request.handoff.key)).toBe(
      false,
    );
    expect(
      useLandingSendStamps.getState().view?.stamps[request.draftId],
    ).toEqual(request.stamp);
    expect(host.sent()).toEqual([]);

    await act(async () => {
      ownerRead.resolve();
      await completion;
    });

    expect(held.syncKinds).toContain("check-claim");
    expect(held.syncKinds).not.toContain("stamp");
    expect(held.syncKinds).not.toContain("list");
    expect(host.sent()).toEqual([]);
  });

  it("waits for the original owner read, refuses a competing stamp, then creates on time", async () => {
    const host = createAccountHost({
      "epic.create": () => ({ roomInfo: null, task: null }),
    });
    host.signIn("user-a");
    await installLandingSendsMain();
    const ownerRead = holdOwnerRead(host.hostId);
    const { send, settled } = mountLanding(host);
    await ownerRead.started;
    const draftId = useLandingDraftStore.getState().drafts.at(0)?.id;
    expect(draftId).toBeDefined();

    if (draftId === undefined) throw new Error("draft was not created");
    const editor = editorHandleForPrompt(PROMPT);
    await editBoundDraftBeforeSubmit(draftId, editor.getJSON());
    const stampAdmission = waitForMainLandingStamp(draftId);
    send(editor);
    const originalStamp = await stampAdmission;
    expect(desktopSends?.stamps()[draftId]).toEqual(originalStamp);
    expect(originalStamp).toMatchObject({
      accountId: "user-a",
      hostId: host.hostId,
    });
    expect(Number.isFinite(originalStamp.sentAt)).toBe(true);
    expect(host.sent()).toEqual([]);
    expect(useInitialChatHandoffStore.getState().handoffs).toEqual({});

    const competingAdmission = landingSendsPort.stampLandingSend(draftId, {
      ...originalStamp,
      epicId: `${originalStamp.epicId}-competitor`,
      sentAt: originalStamp.sentAt + 1,
    });
    expect(competingAdmission).toBe("sending");
    expect(desktopSends?.stamps()[draftId]).toEqual(originalStamp);
    expect(landingSendsPort.readLandingSendStamps()?.stamps[draftId]).toEqual(
      originalStamp,
    );
    expect(host.sent()).toEqual([]);
    expect(useInitialChatHandoffStore.getState().handoffs).toEqual({});

    await act(async () => {
      ownerRead.resolve();
      await waitFor(() => expect(settled).toHaveBeenCalledWith(true));
    });

    expect(host.sent()).toEqual([{ method: "epic.create", account: "user-a" }]);
    expect(draftContainingPrompt()).toBeUndefined();
    expect(draftsHoldingPrompt()).toBe(0);
  });

  it("reports an unreadable stamp while the original press is current", async () => {
    const host = createAccountHost({
      "epic.create": () => ({ roomInfo: null, task: null }),
    });
    host.signIn("user-a");
    await installLandingSendsMain();
    const ownerRead = holdOwnerRead(host.hostId);
    const completion = observeSubmissionCompletion();
    const { send } = mountLanding(host);
    await ownerRead.started;

    const draftId = useLandingDraftStore.getState().drafts.at(0)?.id;
    if (draftId === undefined) throw new Error("draft was not created");
    const editor = editorHandleForPrompt(PROMPT);
    await editBoundDraftBeforeSubmit(draftId, editor.getJSON());
    const stampAdmission = waitForMainLandingStamp(draftId);
    send(editor);
    const originalStamp = await stampAdmission;
    expect(desktopSends?.stamps()[draftId]).toEqual(originalStamp);
    expect(signIn?.auth.chosenSignIn().userId).toBe("user-a");
    expect(host.sent()).toEqual([]);
    expect(useInitialChatHandoffStore.getState().handoffs).toEqual({});

    const heldList = await makeHeldListWithOtherDraftDelete(
      host,
      draftId,
      originalStamp,
    );
    const settlement = observeSendSettlement(draftId);
    await act(async () => {
      ownerRead.resolve();
      await completion;
      await settlement.result;
    });

    expect(host.sent()).toEqual([]);
    expect(useInitialChatHandoffStore.getState().handoffs).toEqual({});
    expect(desktopSends?.stamps()[draftId]).toBeUndefined();
    expect(heldList.view.coverage).toBe("fresh-only");
    expect(heldList.view.deliveries).toContainEqual(
      expect.objectContaining({ draftId: heldList.otherDraftId }),
    );
    expect(await settlement.result).toEqual({
      request: { draftId, stamp: originalStamp, outcome: "given-up" },
      response: "settled",
    });
    expect(draftContainingPrompt()?.id).toBe(draftId);
    expect(vi.mocked(toast.error)).toHaveBeenCalledWith(
      "Couldn't create task.",
      expect.objectContaining({
        description: "Your message couldn't be saved. Try again.",
      }),
    );
    expect(vi.mocked(toast.error)).toHaveBeenCalledTimes(1);
    settlement.restore();
  });

  it("keeps the unreadable held-list silent when the original press ends", async () => {
    const host = createAccountHost({
      "epic.create": () => ({ roomInfo: null, task: null }),
    });
    host.signIn("user-a");
    await installLandingSendsMain();
    const ownerRead = holdOwnerRead(host.hostId);
    const completion = observeSubmissionCompletion();
    const { send } = mountLanding(host);
    await ownerRead.started;

    const draftId = useLandingDraftStore.getState().drafts.at(0)?.id;
    if (draftId === undefined) throw new Error("draft was not created");
    const editor = editorHandleForPrompt(PROMPT);
    await editBoundDraftBeforeSubmit(draftId, editor.getJSON());
    const stampAdmission = waitForMainLandingStamp(draftId);
    send(editor);
    const originalStamp = await stampAdmission;
    const generation = signIn?.auth.chosenSignIn().identityGeneration;
    expect(desktopSends?.stamps()[draftId]).toEqual(originalStamp);
    expect(host.sent()).toEqual([]);
    expect(useInitialChatHandoffStore.getState().handoffs).toEqual({});

    const heldList = await makeHeldListWithOtherDraftDelete(
      host,
      draftId,
      originalStamp,
    );
    const settlement = observeSendSettlement(draftId);
    const heldRead = Promise.withResolvers<LandingSendsView | null>();
    const signOutCompleted = Promise.withResolvers<boolean>();
    const read = landingSendsPort.readLandingSendStamps;
    vi.spyOn(landingSendsPort, "readLandingSendStamps").mockImplementation(
      () => {
        const view = read();
        heldRead.resolve(view);
        if (signIn === null) throw new Error("sign-in binding is missing");
        void signIn.auth.signOut().then(
          (signedOut) => signOutCompleted.resolve(signedOut),
          (error: unknown) => signOutCompleted.reject(error),
        );
        return view;
      },
    );

    await act(async () => {
      ownerRead.resolve();
      await completion;
      await settlement.result;
    });
    const observedList = await heldRead.promise;
    let signOutSucceeded = false;
    await act(async () => {
      signOutSucceeded = await signOutCompleted.promise;
    });

    expect(observedList?.coverage).toBe("fresh-only");
    expect(observedList?.deliveries).toContainEqual(
      expect.objectContaining({ draftId: heldList.otherDraftId }),
    );
    expect(signIn?.auth.chosenSignIn().identityGeneration).toBeGreaterThan(
      generation ?? 0,
    );
    expect(signOutSucceeded).toBe(true);
    expect(host.sent()).toEqual([]);
    expect(useInitialChatHandoffStore.getState().handoffs).toEqual({});
    expect(desktopSends?.stamps()[draftId]).toBeUndefined();
    expect(await settlement.result).toEqual({
      request: { draftId, stamp: originalStamp, outcome: "given-up" },
      response: "settled",
    });
    expect(draftContainingPrompt()?.id).toBe(draftId);
    expect(vi.mocked(toast.error)).not.toHaveBeenCalled();
    settlement.restore();
  });

  it("keeps a readable absent stamp silent when the original press is current", async () => {
    const host = createAccountHost({
      "epic.create": () => ({ roomInfo: null, task: null }),
    });
    host.signIn("user-a");
    await installLandingSendsMain();
    const ownerRead = holdOwnerRead(host.hostId);
    const completion = observeSubmissionCompletion();
    const { send } = mountLanding(host);
    await ownerRead.started;

    const draftId = useLandingDraftStore.getState().drafts.at(0)?.id;
    if (draftId === undefined) throw new Error("draft was not created");
    const editor = editorHandleForPrompt(PROMPT);
    await editBoundDraftBeforeSubmit(draftId, editor.getJSON());
    const stampAdmission = waitForMainLandingStamp(draftId);
    send(editor);
    const originalStamp = await stampAdmission;
    expect(desktopSends?.stamps()[draftId]).toEqual(originalStamp);
    expect(signIn?.auth.chosenSignIn().userId).toBe("user-a");
    expect(host.sent()).toEqual([]);
    expect(useInitialChatHandoffStore.getState().handoffs).toEqual({});

    expect(
      landingSendsPort.settleLandingSend({
        draftId,
        stamp: originalStamp,
        outcome: "given-up",
      }),
    ).toBe("settled");
    expect(desktopSends?.stamps()[draftId]).toBeUndefined();
    const readableView = landingSendsPort.readLandingSendStamps();
    expect(readableView?.coverage).toBe("complete");
    expect(Object.hasOwn(readableView?.clearedStamps ?? {}, draftId)).toBe(
      false,
    );

    await act(async () => {
      ownerRead.resolve();
      await completion;
    });

    expect(host.sent()).toEqual([]);
    expect(useInitialChatHandoffStore.getState().handoffs).toEqual({});
    expect(desktopSends?.stamps()[draftId]).toBeUndefined();
    expect(draftContainingPrompt()?.id).toBe(draftId);
    expect(vi.mocked(toast.error)).not.toHaveBeenCalled();
  });

  it("keeps a visible replacement stamp and its send silent", async () => {
    const host = createAccountHost({
      "epic.create": () => ({ roomInfo: null, task: null }),
    });
    host.signIn("user-a");
    await installLandingSendsMain();
    const ownerRead = holdOwnerRead(host.hostId);
    const completion = observeSubmissionCompletion();
    const { send } = mountLanding(host);
    await ownerRead.started;

    const draftId = useLandingDraftStore.getState().drafts.at(0)?.id;
    if (draftId === undefined) throw new Error("draft was not created");
    const editor = editorHandleForPrompt(PROMPT);
    await editBoundDraftBeforeSubmit(draftId, editor.getJSON());
    const stampAdmission = waitForMainLandingStamp(draftId);
    send(editor);
    const originalStamp = await stampAdmission;

    expect(
      landingSendsPort.settleLandingSend({
        draftId,
        stamp: originalStamp,
        outcome: "given-up",
      }),
    ).toBe("settled");
    const replacementStamp: LandingSendStamp = {
      ...originalStamp,
      epicId: `${originalStamp.epicId}-replacement`,
      sentAt: originalStamp.sentAt + 1,
    };
    expect(landingSendsPort.stampLandingSend(draftId, replacementStamp)).toBe(
      "stamped",
    );
    const view = landingSendsPort.readLandingSendStamps();
    expect(view?.coverage).toBe("complete");
    expect(view?.stamps[draftId]).toEqual(replacementStamp);
    expect(Object.hasOwn(view?.clearedStamps ?? {}, draftId)).toBe(false);
    expect(host.sent()).toEqual([]);
    expect(useInitialChatHandoffStore.getState().handoffs).toEqual({});

    const settlement = observeSendSettlement(draftId);
    await act(async () => {
      ownerRead.resolve();
      await completion;
      await settlement.result;
    });

    expect(host.sent()).toEqual([]);
    expect(useInitialChatHandoffStore.getState().handoffs).toEqual({});
    expect(desktopSends?.stamps()[draftId]).toEqual(replacementStamp);
    expect(await settlement.result).toEqual({
      request: { draftId, stamp: originalStamp, outcome: "given-up" },
      response: "stale",
    });
    expect(vi.mocked(toast.error)).not.toHaveBeenCalled();
    settlement.restore();
  });

  it("keeps an explicitly cleared stamp silent", async () => {
    const host = createAccountHost({
      "epic.create": () => ({ roomInfo: null, task: null }),
    });
    host.signIn("user-a");
    await installLandingSendsMain();
    const ownerRead = holdOwnerRead(host.hostId);
    const completion = observeSubmissionCompletion();
    const { send } = mountLanding(host);
    await ownerRead.started;

    const draftId = useLandingDraftStore.getState().drafts.at(0)?.id;
    if (draftId === undefined) throw new Error("draft was not created");
    const editor = editorHandleForPrompt(PROMPT);
    await editBoundDraftBeforeSubmit(draftId, editor.getJSON());
    const stampAdmission = waitForMainLandingStamp(draftId);
    send(editor);
    const originalStamp = await stampAdmission;
    const main = desktopSends;
    if (main === null) throw new Error("desktop landing sends main is missing");

    await main.service.clear({ requestId: "clear-stamped-send" });
    const view = landingSendsPort.readLandingSendStamps();
    expect(view?.coverage).toBe("complete");
    expect(Object.hasOwn(view?.stamps ?? {}, draftId)).toBe(false);
    expect(view?.clearedStamps[draftId]).toEqual(originalStamp);
    expect(host.sent()).toEqual([]);
    expect(useInitialChatHandoffStore.getState().handoffs).toEqual({});

    const settlement = observeSendSettlement(draftId);
    await act(async () => {
      ownerRead.resolve();
      await completion;
      await settlement.result;
    });

    expect(host.sent()).toEqual([]);
    expect(useInitialChatHandoffStore.getState().handoffs).toEqual({});
    expect(await settlement.result).toEqual({
      request: { draftId, stamp: originalStamp, outcome: "given-up" },
      response: "stale",
    });
    expect(vi.mocked(toast.error)).not.toHaveBeenCalled();
    settlement.restore();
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
    const stampAdmission = waitForMainLandingStamp(draftId);
    send(editor);
    const originalStamp = await stampAdmission;
    expect(desktopSends?.stamps()[draftId]).toEqual(originalStamp);
    expect(host.sent()).toEqual([]);
    expect(useInitialChatHandoffStore.getState().handoffs).toEqual({});

    await act(async () => {
      if (signIn === null) throw new Error("sign-in binding is missing");
      await signIn.reenter();
      expect(signIn.auth.chosenSignIn().userId).toBe("user-a");
      expect(signIn.auth.chosenSignIn().identityGeneration).toBeGreaterThan(
        generation ?? 0,
      );
      expect(desktopSends?.stamps()[draftId]).toEqual(originalStamp);
      ownerRead.resolve();
      await completion;
    });

    expect(host.sent()).toEqual([]);
    expect(useInitialChatHandoffStore.getState().handoffs).toEqual({});
    expect(desktopSends?.stamps()[draftId]).toBeUndefined();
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

  it("leaves a stamped Send to its deadline when owner resolves afterward", async () => {
    const host = createAccountHost({
      "epic.create": () => ({ roomInfo: null, task: null }),
    });
    host.signIn("user-a");
    await installLandingSendsMain();
    const ownerRead = holdOwnerRead(host.hostId);
    const completion = observeSubmissionCompletion();
    const { send } = mountLanding(host);
    await ownerRead.started;

    const draftId = useLandingDraftStore.getState().drafts.at(0)?.id;
    if (draftId === undefined) throw new Error("draft was not created");
    const editor = editorHandleForPrompt(PROMPT);
    const seeded = await editBoundDraftBeforeSubmit(draftId, editor.getJSON());
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const stampAdmission = waitForMainLandingStamp(draftId);
    send(editor);
    const originalStamp = await stampAdmission;
    expect(desktopSends?.stamps()[draftId]).toEqual(originalStamp);
    expect(host.sent()).toEqual([]);
    expect(useInitialChatHandoffStore.getState().handoffs).toEqual({});

    await act(async () => {
      await vi.advanceTimersByTimeAsync(90_001);
      expect(desktopSends?.stamps()[draftId]).toEqual(originalStamp);
    });
    ownerRead.resolve();
    await completion;

    expect(host.sent()).toEqual([]);
    expect(useInitialChatHandoffStore.getState().handoffs).toEqual({});
    expect(desktopSends?.stamps()[draftId]).toEqual(originalStamp);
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
});

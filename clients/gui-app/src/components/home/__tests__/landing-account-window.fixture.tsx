import "../../../../__tests__/test-browser-apis";
import {
  defaultToolbar,
  editorHandleForPrompt,
  hostRuntimeWrapper,
  landingMocks,
  queryClientWrapper,
  setupLandingComposerActions,
} from "./use-landing-composer-actions.fixture";
import { CLOUD_DRAFT_STORE_ID } from "@/lib/drafts/draft-place";
import {
  landingSaveFor,
  rememberLandingSave,
} from "@/lib/drafts/landing-save-evidence";
import { act, cleanup, renderHook } from "@testing-library/react";
import { type ReactNode } from "react";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { DraftDocument } from "@traycer/protocol/host";
import { type ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import { useLandingComposerActions } from "@/components/home/hooks/use-landing-composer-actions";
import type { LandingPlacementTarget } from "@/lib/composer/landing-placement";
import { EpicSessionLifecycleBridge } from "@/providers/auth-lifecycle-bridge";
import { type AccountHost } from "@/lib/host/__tests__/account-host-fixtures";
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
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";
import { setLandingPlacementHostReader } from "@/lib/drafts/draft-local-edits";
import { forgetDraftComputers } from "@/lib/drafts/__tests__/draft-computers";

export const PROMPT = "send this across the switch";
export let signIn: RealSignInBinding | null = null;
export let boundWindow: BoundLandingWindow | null = null;

/** The home composer over a real host client. */
export function mountLanding(host: AccountHost) {
  return mountLandingInContext(host, false);
}

export function mountLandingWithLifecycleBridge(host: AccountHost) {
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
  const sendDraft = (
    editor: ComposerPromptEditorHandle,
    draftId: string | null,
  ): void => {
    act(() => {
      view.result.current.submit({
        draftId,
        editor,
        slashCatalog: null,
        owner: null,
        settled,
        toolbar: defaultToolbar(),
      });
    });
  };
  const send = (editor: ComposerPromptEditorHandle): void =>
    sendDraft(editor, useLandingDraftStore.getState().drafts.at(0)?.id ?? null);
  return { view, send, sendDraft, settled };
}

/** Track only the attempt actually started by this synchronous submit. */
export function sendBoundDraft(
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
  const finishSpy = vi
    .spyOn(draftRuntimeRegistry, "complete")
    .mockImplementation((attempt) => {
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
  return completed.promise.finally(() => finishSpy.mockRestore());
}

export async function editBoundDraftBeforeSubmit(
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

export let testSignal: AbortSignal;
export function setupLandingAccountWindow() {
  setupLandingComposerActions();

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
}
export async function installAccountLandingSendsMain(bindSends: boolean) {
  return openAccountWindow(bindSends, null);
}
export async function openAccountWindow(
  bindSends: boolean,
  directory: string | null,
): Promise<BoundLandingWindow> {
  landingMocks.imagePartition = "account-switch";
  const bound = await openBoundLandingWindow(testSignal, {
    accountId: "user-a",
    windowId: "account-switch",
    directory,
    bindSends,
  });
  boundWindow = bound;
  return bound;
}

export function landingHostDocument(input: {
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

export async function installSavedVersion({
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
  expect(applyLandingHostDocument(listed, listed.portable.content)).toBe(true);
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
  const stored = state === "outstanding" ? { ...saving, revision: 5 } : listed;
  return stored;
}

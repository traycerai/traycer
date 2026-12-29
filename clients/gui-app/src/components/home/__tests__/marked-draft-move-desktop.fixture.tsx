import {
  jsonContentForPrompt,
  queryClientWrapper,
  TEST_HOST_ID,
} from "./use-landing-composer-actions.fixture";
import {
  finishLandingFixture,
  type BoundLandingWindow,
} from "./bound-landing-window.fixture";
import { isDeepStrictEqual } from "node:util";
import { QueryClient } from "@tanstack/react-query";
import { act, render } from "@testing-library/react";
import { untilAborted } from "@traycer-clients/shared/auth/request-abort";
import { expect, onTestFinished, vi } from "vitest";
import {
  ComposerPromptEditor,
  type ComposerPromptEditorHandle,
} from "@/components/chat/composer/composer-prompt-editor";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import type {
  DesktopMarkedDraftMoveCompletion,
  DesktopMarkedDraftMoveRequest,
  DesktopOpenDraftInNewWindowResult,
  DesktopOwnershipClaimResult,
  DesktopPerWindowSnapshot,
  DesktopWindowsBridge,
} from "@/lib/windows/types";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import type { LandingDraftRunSelection } from "@/stores/composer/composer-run-settings-persisted";
import { DraftSurfaceProvider } from "@/providers/draft-surface-provider";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import {
  flushLandingDraftProjection,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { RunnerHostInvoke } from "../../../../../desktop/src/ipc-contracts/ipc-channels";
import type { RunnerIpcBridge } from "../../../../../desktop/src/electron-main/ipc/runner-ipc-bridge";
import { registerMarkedDraftMoves } from "../../../../../desktop/src/electron-main/ipc/marked-draft-moves";
import { registerWindowsIpc } from "../../../../../desktop/src/electron-main/ipc/windows-ipc";

export const ACCOUNT = "user-landing";
export const SOURCE = "w1";
export const DESTINATION = "w2";
export const PICK: LandingDraftRunSelection = {
  settings: {
    harnessId: "codex",
    model: "terra",
    ultracode: false,
    permissionMode: "supervised",
    reasoningEffort: "low",
    serviceTier: null,
    agentMode: "regular",
    profileId: null,
  },
  followsDefault: true,
};
export const INITIAL = jsonContentForPrompt("original marked draft");
export const MARKED_INTRO = {
  kind: "task" as const,
  badgeColor: null,
  openedAt: 7,
  accountId: ACCOUNT,
  hostId: TEST_HOST_ID,
};

type Handler = (event: unknown, ...args: unknown[]) => unknown;
type RequestMove = NonNullable<
  DesktopWindowsBridge["requestOpenDraftInNewWindow"]
>;
type FinishMove = NonNullable<DesktopWindowsBridge["finishMarkedDraftMove"]>;
export type Owned = <T>(work: Promise<T>) => Promise<T>;

/** One window creation: where it opens, whether it fails after publication, and whether the answer waits for `answer()`. */
export interface CreatePlan {
  readonly window: string;
  readonly fails: boolean;
  readonly holdAnswer: boolean;
  /** The window fails before the destination loads, so main is never asked to transfer. */
  readonly failsBeforeLoad: boolean;
}

export interface MoveAttempt {
  readonly window: string;
  /** The destination exists and main has transferred the draft or begun waiting for admission. */
  readonly accepted: Promise<void>;
  /** Main has answered the request; the renderer has not yet received the answer. */
  readonly replied: Promise<void>;
  /** Let the creation return or fail. */
  readonly release: () => void;
  /** Deliver main's answer to the renderer. `release` does this unless the plan holds the answer. */
  readonly answer: () => void;
}

/** Records the phase a test reached and fails it if it ended before "done". */
export function guardPhases(signal: AbortSignal): (phase: string) => void {
  let phase = "open";
  onTestFinished(() => {
    if (phase !== "done" || signal.aborted)
      throw new Error(`Marked draft move interrupted at ${phase}`);
  });
  return (next) => {
    phase = next;
  };
}

/** Work the window's teardown waits for and the test's abort cancels. */
export function ownedBy(bound: BoundLandingWindow, signal: AbortSignal): Owned {
  return <T,>(work: Promise<T>): Promise<T> => {
    bound.track(work.then(() => undefined));
    return untilAborted(work, signal);
  };
}

/** Hold one draft's move admission until the test releases the recovered ledger. */
export function holdMoveAdmission(
  bound: BoundLandingWindow,
  draftId: string,
): () => void {
  const listeners = new Set<() => void>();
  const store = bound.desktop.store;
  const readRetiredState = store.retiredState.bind(store);
  const retiredState = vi
    .spyOn(store, "retiredState")
    .mockImplementation((id) =>
      id === draftId ? "unknown" : readRetiredState(id),
    );
  const onRetirementChange = vi
    .spyOn(store, "onRetirementChange")
    .mockImplementation((listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    });
  const restore = () => {
    retiredState.mockRestore();
    onRetirementChange.mockRestore();
  };
  onTestFinished(restore);
  return () => {
    restore();
    for (const listener of [...listeners]) listener();
  };
}

/** `marked.end()` runs last in the hook's settle, and releases the runtime's move through the registry. */
export function watchMoveEnds(): readonly [Promise<void>, Promise<void>] {
  const ends = [
    Promise.withResolvers<void>(),
    Promise.withResolvers<void>(),
  ] as const;
  let ended = 0;
  const release = draftRuntimeRegistry.releaseMove.bind(draftRuntimeRegistry);
  const spy = vi
    .spyOn(draftRuntimeRegistry, "releaseMove")
    .mockImplementation((runtime) => {
      release(runtime);
      const end = ends.at(ended);
      ended += 1;
      end?.resolve();
    });
  onTestFinished(() => spy.mockRestore());
  return [ends[0].promise, ends[1].promise];
}

/** Control window creation and IPC delivery. Both receipts come from the installed main handlers. */
export function attachMoves(
  bound: BoundLandingWindow,
  plans: readonly CreatePlan[],
) {
  const { desktop, preferences, document } = bound;
  const sender = { sender: document, senderFrame: document.mainFrame };
  const handlers = new Map<string, Handler>();
  const creationFailure = new Error(
    "destination failed after the forward publication",
  );
  const disposers: Array<() => void> = [];
  const controls = plans.map((plan) => {
    const accepted = Promise.withResolvers<void>();
    const created = Promise.withResolvers<void>();
    const replied = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const attempt: MoveAttempt = {
      window: plan.window,
      accepted: accepted.promise,
      replied: replied.promise,
      release: () => {
        created.resolve();
        if (!plan.holdAnswer) gate.resolve();
      },
      answer: gate.resolve,
    };
    return { plan, attempt, accepted, created, replied, gate };
  });
  const byAttemptId = new Map<string, (typeof controls)[number]>();
  const requests: DesktopMarkedDraftMoveRequest[] = [];
  const shell = {
    disposeFns: disposers,
    perWindowState: desktop.windows,
    beginMarkedDraftMove: null,
    handleInvoke(channel: string, fn: Handler) {
      handlers.set(channel, fn);
    },
    handleSync: vi.fn(),
    resolveSenderWindowId(event: typeof sender) {
      return (
        desktop.windowRegistry.getRecordByWebContentsId(event.sender.id)
          ?.windowId ?? null
      );
    },
    windowRegistry: {
      ...desktop.windowRegistry,
      list: () => desktop.windowRegistry.records(),
      focusById: vi.fn(),
      mostRecentlyFocusedId: () => null,
      async create(options: { beforeLoad: (id: string) => Promise<void> }) {
        // Each request creates at most one window: a refused one creates none.
        const control = controls.at(requests.length - 1);
        if (control === undefined) throw new Error("unplanned window creation");
        const { window } = control.plan;
        if (control.plan.failsBeforeLoad)
          throw new Error("destination failed before it loaded");
        desktop.openWindow(window);
        await options.beforeLoad(window);
        control.accepted.resolve();
        await control.created.promise;
        if (control.plan.fails) throw creationFailure;
        return window;
      },
      async forceCloseById(id: string, authorize: () => boolean) {
        if (!authorize()) throw new Error("the failed window still owns a tab");
        desktop.closeWindow(id);
        await desktop.disk.flush();
      },
    },
    ownership: { releaseWindow: vi.fn() },
    quitState: { isQuitting: () => false },
    pruneClosedWindowState: vi.fn(),
    fanOut: vi.fn(),
    flushPendingAuthReturnSignal: vi.fn(),
  };
  const port: Pick<
    RunnerIpcBridge,
    "perWindowState" | "disposeFns" | "beginMarkedDraftMove"
  > = shell;
  const runner = port as RunnerIpcBridge;
  // A handler suspended at a test gate must settle before its handlers go.
  bound.beforeClose(async () => {
    for (const control of controls) {
      control.created.resolve();
      control.gate.resolve();
    }
    await Promise.all(
      [...byAttemptId.values()].map((control) => control.replied.promise),
    );
    for (const dispose of disposers.splice(0).reverse()) dispose();
  });
  runner.beginMarkedDraftMove = registerMarkedDraftMoves(
    runner,
    preferences.admissions,
    preferences.service,
  );
  registerWindowsIpc(runner);
  const call = (channel: string, ...args: unknown[]): unknown => {
    const handler = handlers.get(channel);
    if (handler === undefined) throw new Error("move handler missing");
    return handler(sender, ...args);
  };
  const request: RequestMove = async (id, admission, marked) => {
    if (marked === undefined) throw new Error("move is not marked");
    const control = controls.at(requests.length);
    if (control === undefined) throw new Error("unplanned move request");
    requests.push(marked);
    byAttemptId.set(marked.attemptId, control);
    let reply: unknown;
    try {
      reply = await call(
        RunnerHostInvoke.windowsRequestOpenDraftInNewWindow,
        id,
        admission,
        marked,
      );
    } finally {
      control.replied.resolve();
    }
    await control.gate.promise;
    return reply as DesktopOpenDraftInNewWindowResult;
  };
  const finishes: Array<{
    completion: DesktopMarkedDraftMoveCompletion | null;
    saved: boolean;
  }> = [];
  const finish: FinishMove = async (attemptId, completion) => {
    const control = byAttemptId.get(attemptId);
    if (control === undefined) throw new Error("finish names no move");
    // Let the create return or roll the owner back before proving the fresh row.
    await control.replied.promise;
    const saved = await call(
      RunnerHostInvoke.windowsFinishMarkedDraftMove,
      attemptId,
      completion,
    );
    if (typeof saved !== "boolean") throw new Error("missing move verdict");
    finishes.push({ completion, saved });
    return saved;
  };
  return {
    attempts: controls.map((control) => control.attempt),
    requests,
    request,
    finish,
    finishes,
  };
}

/** A window's bridge whose draft move and its finish are the transport's real handler calls. */
export function windowsBridge(
  windowId: string,
  transport: { readonly request: RequestMove; readonly finish: FinishMove },
): DesktopWindowsBridge {
  const claim: DesktopOwnershipClaimResult = { ok: true };
  const snapshot: DesktopPerWindowSnapshot = {
    epicTabs: [],
    activeTabId: null,
    canvasByTabId: {},
    landingDrafts: [],
    activeLandingDraftId: null,
    tabStripLayout: null,
    activeRoute: null,
  };
  return {
    windowId,
    list: () => Promise.resolve([]),
    onChange: () => ({ dispose: () => undefined }),
    requestNew: () => Promise.resolve(),
    requestFocus: () => Promise.resolve(),
    requestClose: () => Promise.resolve(),
    requestOpenEpicInNewWindow: () =>
      Promise.reject(new Error("not used by the draft move flow")),
    requestOpenDraftInNewWindow: transport.request,
    finishMarkedDraftMove: transport.finish,
    ownership: {
      snapshot: () => Promise.resolve([]),
      claim: () => Promise.resolve(claim),
      release: () => Promise.resolve(),
      onChange: () => ({ dispose: () => undefined }),
    },
    perWindowState: {
      get: () => Promise.resolve(snapshot),
      update: () => Promise.resolve(),
      onChange: () => ({ dispose: () => undefined }),
    },
    authSession: {
      get: () =>
        Promise.resolve({
          status: "signed-out",
          token: null,
          profile: null,
          credentialVersion: 0,
        }),
      set: () =>
        Promise.resolve({ outcome: "accepted" as const, credentialVersion: 0 }),
      onChange: () => ({ dispose: () => undefined }),
    },
  };
}

export function verifyPick(
  bound: BoundLandingWindow,
  key: string,
  expected: LandingDraftRunSelection,
) {
  expect(
    bound.preferences.service.checkPendingLandingRunPick(
      ACCOUNT,
      key,
      0,
      (value) => isDeepStrictEqual(value, expected),
    ),
  ).toBe("match");
}

export async function choose(
  bound: BoundLandingWindow,
  key: string,
  pick: LandingDraftRunSelection,
) {
  const write = vi.spyOn(bound.preferenceBridge, "setItem");
  try {
    act(() =>
      useComposerRunSettingsStore
        .getState()
        .setLandingDraftRunSelection(key, pick),
    );
    const index = write.mock.calls.findIndex(
      ([request]) => request.id.key === "traycer-gui-app:composer-run-settings",
    );
    const result = write.mock.results.at(index);
    if (result?.type !== "return")
      throw new Error("run selection did not reach main");
    expect((await result.value).outcome).toBe("applied");
    await bound.preferences.service.flush();
    verifyPick(bound, key, pick);
  } finally {
    write.mockRestore();
  }
}

/** A marked draft in the source window, projected to main. */
export async function seedMarkedDraft(bound: BoundLandingWindow, owned: Owned) {
  const drafts = useLandingDraftStore.getState();
  const id = drafts.createDraft(null);
  drafts.setDraftIntro(id, MARKED_INTRO);
  drafts.setDraftContent(id, INITIAL, null);
  await owned(flushLandingDraftProjection());
  const original = bound.desktop.windows
    .get(SOURCE)
    .landingDrafts.find((draft) => draft.id === id);
  if (!original) throw new Error("missing source");
  expect(original).toMatchObject({
    content: null,
    deviceOnly: { content: INITIAL, intro: MARKED_INTRO },
  });
  return { id, runKey: original.runSettingsKey ?? id };
}

/** The draft's real prompt editor, attached to its runtime and released with the window. */
export async function mountMarkedEditor(
  bound: BoundLandingWindow,
  signal: AbortSignal,
  id: string,
) {
  const runtime = draftRuntimeRegistry.getOrHydrate(id);
  if (runtime === null) throw new Error("missing runtime");
  const query = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const ready = Promise.withResolvers<void>();
  const handle: { current: ComposerPromptEditorHandle | null } = {
    current: null,
  };
  let unmount = (): void => undefined;
  let detach: Promise<void> | null = null;
  const releaseEditor = () => {
    detach ??= finishLandingFixture(unmount, () => query.clear());
    return detach;
  };
  bound.beforeClose(releaseEditor);
  const view = render(
    <DraftSurfaceProvider draftId={id}>
      <ComposerPromptEditor
        ref={(value) => {
          handle.current = value;
        }}
        initialContent={INITIAL}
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
        onDocumentChange={(content, caret) =>
          runtime.setSnapshot(content, caret)
        }
        onSelectionChange={(caret, changed) => {
          if (!changed) runtime.setSelection(caret);
        }}
        onSubmit={() => undefined}
        onPaste={() => undefined}
        onDragOver={() => undefined}
        onDrop={() => undefined}
        onKeyDown={undefined}
        onFocus={() => undefined}
        onBlur={() => undefined}
        onEditorReady={() => ready.resolve()}
      />
    </DraftSurfaceProvider>,
    { wrapper: queryClientWrapper(query) },
  );
  unmount = view.unmount;
  await untilAborted(ready.promise, signal);
  const editor = handle.current;
  if (editor === null || !editor.isReady()) throw new Error("missing editor");
  expect(
    view.getByTestId("composer-editor").getAttribute("contenteditable"),
  ).toBe("true");
  const incarnation = editor.getEditorIncarnation();
  expect(incarnation).not.toBeNull();
  return { runtime, editor, incarnation, releaseEditor };
}

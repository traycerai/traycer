import { canvasAnnotationRecordSchema } from "@traycer/protocol/persistence/epic/schemas";
import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import { pendingSend } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import type { PendingSandboxSend } from "@/stores/sandboxes/pending-sandbox-send-store";
import { expect, onTestFinished } from "vitest";
import {
  annotationRecord,
  confirmTaskMessage,
} from "./chat-draft-send-recovery.fixture";
import type { DesktopStateTestMain } from "./desktop-state-test-bridge";
import type { LandingSendsTestMain } from "./landing-sends-test-main";
import {
  address,
  composerDoc,
  dispatchCaptured,
  type Renderer,
  target,
} from "./mirrored-draft-delivery-test-support";

export interface DraftWindow {
  readonly main: DesktopStateTestMain;
  readonly ledger: LandingSendsTestMain;
  readonly renderer: Renderer;
}

export const otherChat = { ...address, chatId: "other-chat" };

export const PUT_IN = "Put in by the app";

export const ARTIFACT = {
  epicId: address.epicId,
  artifactId: "plan",
  artifactKind: "spec",
  artifactTitle: PUT_IN,
  artifactStatus: null,
} as const;

export const TERMINAL_QUOTE = {
  epicId: address.epicId,
  terminalId: "terminal",
  terminalTitle: "zsh",
  terminalCwd: null,
  text: PUT_IN,
};

export const CARDS = [
  { ...annotationRecord("a".repeat(64)), comment: PUT_IN },
  canvasAnnotationRecordSchema.parse({
    kind: "browser-annotation",
    annotationId: "canvas-note",
    source: {
      kind: "canvas",
      artifactId: "artifact-1",
      boardPath: "boards/home.html",
      canvasPage: null,
      artifactTitle: "Study",
    },
    capturedAt: 1,
    comment: "canvas note",
    counts: { elements: 1, regions: 0, strokes: 0 },
    elements: [],
    imageFileName: null,
    imageHash: null,
  }),
];

export function typeInto(
  { composer }: Renderer,
  chat: typeof address,
  text: string,
): void {
  composer.useComposerDraftStore
    .getState()
    .setSnapshot(chat, composerDoc(text), null);
  composer.recordComposerAuthoredEdit(chat);
}

export function boxText({ composer }: Renderer, chat: typeof address): string {
  const { content, browserAnnotations } =
    composer.readComposerDraftSnapshot(chat);
  return JSON.stringify([content, browserAnnotations]);
}

/** A window whose box has just sent a message, with a draft typed in another chat. */
export async function windowAfterSend(harness: {
  readonly start: () => Promise<DraftWindow>;
}): Promise<DraftWindow> {
  const { main, ledger, renderer } = await harness.start();
  typeInto(renderer, otherChat, "Typed in the other chat");
  typeInto(renderer, address, "Sent");
  await main.flush();
  const messageId = dispatchCaptured(renderer);
  renderer.composer.detachComposerDraftAfterDispatch(address);
  confirmTaskMessage(renderer, messageId);
  await main.flush();
  expect(boxText(renderer, address)).not.toContain("Sent");
  return { main, ledger, renderer };
}

/** A message that waits for its sandbox, held by the window opened last. */
export async function holdSandboxMessage(
  request: PendingSandboxSend["request"],
): Promise<PendingSandboxSend> {
  onTestFinished(installFakeWebLocks().restore);
  const { holdPendingSandboxSendOwnership } =
    await import("@/lib/sandboxes/pending-sandbox-send-ownership");
  const { usePendingSandboxSendStore } =
    await import("@/stores/sandboxes/pending-sandbox-send-store");
  const send = pendingSend({
    userId: target.accountId,
    epicId: address.epicId,
    request,
    content: composerDoc(PUT_IN),
  });
  usePendingSandboxSendStore.getState().add(send);
  const ownership = holdPendingSandboxSendOwnership(send.id);
  onTestFinished(ownership.release);
  await ownership.ready;
  return send;
}

/** Connects the window opened last to its Drafts, as main keeps them. */
export async function openSavedDrafts(
  ledger: LandingSendsTestMain,
  cleanup: Array<() => void>,
) {
  const window = ledger.openWindow("drafts");
  const landing = await import("@/stores/home/landing-draft-store");
  const { createDesktopPerWindowProjectionBridge } =
    await import("@/lib/windows/per-window-projection-debounce");
  const projection = createDesktopPerWindowProjectionBridge({
    update: window.updateWindowState,
  });
  cleanup.push(() => projection.dispose());
  landing.setLandingDraftDesktopProjectionBridge(projection);
  landing.applyLandingDraftDesktopProjection(window.firstSnapshot());
  return () => JSON.stringify(landing.useLandingDraftStore.getState().drafts);
}

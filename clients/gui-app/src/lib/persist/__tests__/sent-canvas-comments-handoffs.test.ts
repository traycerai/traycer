import { pendingSandboxSendMessageId } from "@traycer-clients/shared/sandboxes/pending-sandbox-send-ids";
import { expect, it, onTestFinished, vi } from "vitest";
import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { confirmTaskMessage } from "./chat-draft-send-recovery.fixture";
import type { DesktopStateTestMain } from "./desktop-state-test-bridge";
import type { LandingSendsTestMain } from "./landing-sends-test-main";
import {
  address,
  identity,
  target,
  type Renderer,
} from "./mirrored-draft-delivery-test-support";
import {
  EMPTY_BOX,
  SECOND,
  box,
  harness,
  holding,
  reload,
  restartApp,
  savedWindowEntry,
  sendWithComment,
  start,
  type,
  typeWithComment,
} from "./sent-canvas-comments.fixture";
import { UndeliveredSendsTestMain } from "./undelivered-sends-test-main";
import { lose, snapshot } from "./unsent-window-test-support";

const COMPOSER_KEY = "traycer-gui-app:composer-drafts-by-task";

/** A window that saves its "Not sent" copies in main, as the desktop does. */
async function openSavingWindow(
  main: DesktopStateTestMain,
  ledger: LandingSendsTestMain,
  sends: UndeliveredSendsTestMain,
): Promise<Renderer> {
  const renderer = await harness.openRendererBeforeSnapshot(
    main,
    ledger,
    "w1",
    sends,
  );
  snapshot(renderer);
  await main.flush();
  return renderer;
}

/** The saved "Not sent" copy of `messageId`, as main holds it. */
async function savedCopy(
  sends: UndeliveredSendsTestMain,
  messageId: string,
): Promise<string | null> {
  const { persistKey, STORE_KEYS } = await import("@/lib/persist");
  const { recordMapStorageKey } = await import("@/lib/persist/keys");
  return sends.read(
    recordMapStorageKey(persistKey(STORE_KEYS.unsentMessages), messageId),
  );
}

it.each([
  { app: "lives", reaches: true },
  { app: "dies before it reaches main", reaches: false },
])(
  "saves the Not sent copy with its comment before the comment leaves the box's record, when the app $app",
  async ({ reaches }) => {
    const { main, ledger } = await harness.startMain();
    const sends = await UndeliveredSendsTestMain.startDefault();
    onTestFinished(() => sends.remove());
    const renderer = await openSavingWindow(main, ledger, sends);
    const messageId = await sendWithComment(main, renderer);
    const copiesAtRemoval: Array<Promise<string | null>> = [];
    const admitting = main.service.admitting.bind(main.service);
    const { recordMapStorageKey } = await import("@/lib/persist/keys");
    const { persistKey, STORE_KEYS } = await import("@/lib/persist");
    const copyKey = recordMapStorageKey(
      persistKey(STORE_KEYS.unsentMessages),
      messageId,
    );
    const spy = vi
      .spyOn(main.service, "admitting")
      .mockImplementation((admit, pinHostAbsent) => {
        const writes = admitting(admit, pinHostAbsent);
        return {
          ...writes,
          setItem: (request) => {
            const canvas =
              request.edit?.fields.filter(
                (field) => field.path[0] === "canvasByWindow",
              ) ?? [];
            const removes =
              request.id.key === COMPOSER_KEY &&
              canvas.length > 0 &&
              !JSON.stringify(canvas).includes("one");
            if (!removes) return writes.setItem(request);
            copiesAtRemoval.push(Promise.resolve(sends.read(copyKey)));
            return reaches
              ? writes.setItem(request)
              : new Promise(() => undefined);
          },
        };
      });

    lose(renderer);
    await main.flush();

    expect(copiesAtRemoval.length).toBeGreaterThan(0);
    expect(await copiesAtRemoval[0]).toContain('"one"');
    spy.mockRestore();
    const restarted = await restartApp(main, ledger);
    const reader = await openSavingWindow(
      restarted.main,
      restarted.ledger,
      sends,
    );
    expect(await savedCopy(sends, messageId)).toContain('"one"');
    expect(box(reader).comments).toEqual(reaches ? [] : ["one"]);
  },
);

/** Hands the box's message to a rested sandbox, as the chat's composer does. */
async function handToSandbox(main: DesktopStateTestMain, renderer: Renderer) {
  const { handPendingSandboxSend } =
    await import("@/lib/sandboxes/pending-sandbox-send");
  const { useStagedSandboxStore } =
    await import("@/stores/composer/staged-sandbox-store");
  const { usePendingSandboxSendStore } =
    await import("@/stores/sandboxes/pending-sandbox-send-store");
  useStagedSandboxStore.getState().stage("bound-send", {
    kind: "existing",
    hostId: identity.hostId,
    sandboxId: "sandbox-1",
    name: "Box",
    configuration: { kind: "personal" },
    verb: "resume",
  });
  const { content, browserAnnotations } =
    renderer.composer.readComposerDraftSnapshot(address);
  const id = handPendingSandboxSend({
    fromSurfaceKey: "bound-send",
    epicId: address.epicId,
    request: {
      kind: "message",
      chatId: address.chatId,
      hostId: identity.hostId,
      worktreeIntent: null,
      browserAnnotations,
      deliveryPolicy: "auto",
    },
    content: sendable(content),
    restoreContent: content,
    draftDeliveries: renderer.mirror.captureComposerDraftDeliveries(
      address,
      target.hostId,
    ).draftDeliveries,
    text: "fix the login bug",
    settings: PICKED_SETTINGS,
    epicConfirmed: true,
    now: Date.now(),
  });
  if (id === null) throw new Error("expected the send to be handed over");
  renderer.composer.detachComposerDraftAfterDispatch(address);
  await main.flush();
  const send = usePendingSandboxSendStore.getState().sends[id];
  return { id, send };
}

it("keeps a comment sent to a resting sandbox until the message arrives, then leaves it out", async () => {
  const { main, ledger, renderer } = await start();
  await typeWithComment(main, renderer);
  const { id, send } = await handToSandbox(main, renderer);
  expect(box(renderer)).toEqual(EMPTY_BOX);
  type(renderer, "second message");
  await main.flush();
  expect(JSON.stringify(await savedWindowEntry(main, "w1"))).toContain("one");

  const messageId = pendingSandboxSendMessageId(id);
  const sent = renderer.session.handle.store.getState().sendSeededUserMessage({
    draftDeliveries: send.draftDeliveries,
    messageId,
    clientActionId: crypto.randomUUID(),
    content: sendable(MESSAGE_CONTENT),
    sender: { type: "user", userId: target.accountId },
    settings: PICKED_SETTINGS,
    worktreeIntent: null,
    browserAnnotations:
      send.request.kind === "message"
        ? send.request.browserAnnotations
        : undefined,
    deliveryPolicy: "auto",
  });
  expect(sent).not.toBeNull();
  await main.flush();
  confirmTaskMessage(renderer, messageId);
  await main.flush();

  const again = await reload(main, ledger, renderer, "w1");

  expect(box(again)).toEqual(holding(SECOND));
});

it("leaves the comment out once another window's delivery of a sandbox message arrives", async () => {
  const { main, ledger, renderer } = await start();
  await typeWithComment(main, renderer);
  const { id } = await handToSandbox(main, renderer);
  type(renderer, "second message");
  await main.flush();

  confirmTaskMessage(renderer, pendingSandboxSendMessageId(id));
  await main.flush();

  const again = await reload(main, ledger, renderer, "w1");
  expect(box(again)).toEqual(holding(SECOND));
});

it("puts the comment back in the box when a sandbox send is returned", async () => {
  const locks = installFakeWebLocks();
  onTestFinished(() => {
    locks.releaseAll();
    locks.restore();
  });
  const { main, ledger, renderer } = await start();
  await typeWithComment(main, renderer);
  const { id } = await handToSandbox(main, renderer);
  const { returnPendingSandboxMessage } =
    await import("@/lib/sandboxes/pending-sandbox-send");
  const { holdPendingSandboxSendOwnership } =
    await import("@/lib/sandboxes/pending-sandbox-send-ownership");
  const owner = holdPendingSandboxSendOwnership(id);
  onTestFinished(owner.release);
  expect(await owner.ready).toBe(true);

  const asked = Promise.withResolvers<"asked">();
  const disk = Promise.withResolvers<void>();
  const awaitDurable = main.service.awaitDurable.bind(main.service);
  vi.spyOn(main.service, "awaitDurable").mockImplementation(async (request) => {
    asked.resolve("asked");
    await disk.promise;
    return awaitDurable(request);
  });

  let finished = false;
  const returning = returnPendingSandboxMessage(id, false, false).finally(
    () => {
      finished = true;
    },
  );
  // A return that never asks ends first, and fails here.
  expect(
    await Promise.race([
      asked.promise,
      returning.then(() => "returned without asking"),
    ]),
  ).toBe("asked");
  await main.flush();
  expect(finished).toBe(false);

  disk.resolve();
  await main.flush();
  expect(await returning).toMatchObject({ kind: "chat" });
  await main.flush();

  const returned = holding(MESSAGE_CONTENT, "one");
  expect(box(renderer)).toEqual(returned);
  const again = await reload(main, ledger, renderer, "w1");
  expect(box(again)).toEqual(returned);
});

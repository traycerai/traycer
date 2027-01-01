import { stampDraftKey } from "@traycer-clients/shared/draft-entry-operations";
import { expect, it, vi } from "vitest";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { MESSAGE_CONTENT } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { desktopCanvasAnnotationImageHashes } from "@/stores/composer/composer-canvas-persistence";
import {
  SharedDraftHost,
  typeInWindow,
} from "./chat-draft-send-mirror-race.fixture";
import { confirmTaskMessage } from "./chat-draft-send-recovery.fixture";
import { canvasNote } from "./filled-after-send.fixture";
import type { DesktopStateTestMain } from "./desktop-state-test-bridge";
import type { LandingSendsTestMain } from "./landing-sends-test-main";
import {
  address,
  publishDraftProjection,
  target,
  type Renderer,
} from "./mirrored-draft-delivery-test-support";
import {
  EMPTY_BOX,
  SECOND,
  attach,
  attachRecord,
  box,
  harness,
  holding,
  openWindow,
  pressSend,
  refuse,
  reload,
  restartApp,
  savedState,
  savedWindowEntry,
  sendBox,
  sendWithComment,
  start,
  takeOff,
  type,
  typeWithComment,
} from "./sent-canvas-comments.fixture";
import { controls, lose } from "./unsent-window-test-support";

/** The send ledger's next write fails; every later one goes through. */
function failNextLedgerWrite(ledger: LandingSendsTestMain) {
  const writeFile = ledger.fs.writeFile.bind(ledger.fs);
  let failed = false;
  vi.spyOn(ledger.fs, "writeFile").mockImplementation((path, data) => {
    if (!failed && path.endsWith("/landing-sends.json.tmp")) {
      failed = true;
      throw new Error("unable to write the send ledger");
    }
    writeFile(path, data);
  });
  return () => failed;
}

/** Saves the window's Drafts in main, which lets go of a message only then. */
async function saveDraftsAsTheWindowDoes(
  renderer: Renderer,
  ledger: LandingSendsTestMain,
) {
  const window = ledger.openWindow("w1");
  renderer.port.installDesktopLandingSends(window.landingSends);
  const landing = await import("@/stores/home/landing-draft-store");
  const { createDesktopPerWindowProjectionBridge } =
    await import("@/lib/windows/per-window-projection-debounce");
  const projection = createDesktopPerWindowProjectionBridge({
    update: window.updateWindowState,
  });
  landing.setLandingDraftDesktopProjectionBridge(projection);
  landing.applyLandingDraftDesktopProjection(window.firstSnapshot());
  window.onSnapshot(landing.applyLandingDraftDesktopProjection);
  harness.cleanup.push(() => projection.dispose());
  return window;
}

/** A later change of the window's comments, which saves its entry again. */
async function attachAndTakeOff(
  main: DesktopStateTestMain,
  renderer: Renderer,
): Promise<void> {
  attach(renderer, "two");
  await main.flush();
  takeOff(renderer, "two");
  await main.flush();
}

it("keeps the comment of a message with no text out of the box once it arrived", async () => {
  const { main, ledger, renderer } = await start();
  attach(renderer, "one");
  await main.flush();
  const messageId = await sendBox(main, renderer);
  confirmTaskMessage(renderer, messageId);
  await main.flush();

  const again = await reload(main, ledger, renderer, "w1");

  expect(box(again)).toEqual(EMPTY_BOX);
});

it("keeps an arrived message's comment out of the box after the app restarts", async () => {
  const { main, ledger, renderer } = await start();
  const messageId = await sendWithComment(main, renderer);
  confirmTaskMessage(renderer, messageId);
  await main.flush();

  const restarted = await restartApp(main, ledger);
  const reader = await openWindow(restarted.main, restarted.ledger, "w1");

  expect(box(reader)).toEqual(EMPTY_BOX);
});

it("keeps the typed text and a refused message's comment once the text has gone to Drafts", async () => {
  const { main, ledger, renderer } = await start();
  const messageId = await sendWithComment(main, renderer);
  type(renderer, "second message");
  await main.flush();
  await attachAndTakeOff(main, renderer);
  const { startHeldChatDraftTakes } =
    await import("@/lib/epics/held-chat-draft-takes");
  const drafts = await saveDraftsAsTheWindowDoes(renderer, ledger);
  harness.cleanup.push(startHeldChatDraftTakes({ clientFor: () => null }));

  await refuse(main, renderer, messageId);

  await vi.waitFor(() =>
    expect(renderer.port.readDesktopChatDraftTakes(target.accountId)).toEqual(
      [],
    ),
  );
  expect(JSON.stringify(drafts.firstSnapshot().landingDrafts)).toContain(
    "fix the login bug",
  );
  const restarted = await restartApp(main, ledger);
  const reader = await openWindow(restarted.main, restarted.ledger, "w1");
  expect(box(reader)).toEqual(holding(SECOND, "one"));
});

it("shows the comment after a restart when the held send could not be written and never arrived", async () => {
  const { main, ledger, renderer } = await start();
  await typeWithComment(main, renderer);
  const failed = failNextLedgerWrite(ledger);
  await sendBox(main, renderer);
  expect(failed()).toBe(true);
  expect(box(renderer)).toEqual(EMPTY_BOX);
  await attachAndTakeOff(main, renderer);

  const restarted = await restartApp(main, ledger);
  const reader = await openWindow(restarted.main, restarted.ledger, "w1");

  expect(box(reader).comments).toEqual(["one"]);
});

it("keeps the comment out after a restart when the held send could not be written but arrived", async () => {
  const { main, ledger, renderer } = await start();
  await typeWithComment(main, renderer);
  const failed = failNextLedgerWrite(ledger);
  const messageId = await sendBox(main, renderer);
  expect(failed()).toBe(true);
  confirmTaskMessage(renderer, messageId);
  await main.flush();

  const restarted = await restartApp(main, ledger);
  const reader = await openWindow(restarted.main, restarted.ledger, "w1");

  expect(box(reader).comments).toEqual([]);
});

it("saves a waiting message's comment exactly as it was saved before Send", async () => {
  const { main, renderer } = await start();
  await typeWithComment(main, renderer);
  const before = await savedState(main);
  const entry = await savedWindowEntry(main, "w1");
  expect(JSON.stringify(entry)).toContain("one");

  await sendBox(main, renderer);
  await attachAndTakeOff(main, renderer);

  const after = await savedState(main);
  expect(await savedWindowEntry(main, "w1")).toEqual(entry);
  // The lease is a field every send writes; none is new for the comment.
  expect(
    Object.keys(after).filter((field) => !Object.hasOwn(before, field)),
  ).toEqual(["draftSlotsByAddress"]);
});

it("shows no comment to another person who signs in while the message waits", async () => {
  const { main, renderer } = await start();
  await sendWithComment(main, renderer);
  const entry = await savedWindowEntry(main, "w1");
  const { useAuthStore } = await import("@/stores/auth/auth-store");

  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "account-b", username: "other" },
    profile: {
      userId: "account-b",
      userName: "other",
      email: "other@example.test",
    },
  });
  expect(box(renderer).comments).toEqual([]);
  type(renderer, "second message");
  await main.flush();

  const key = stampDraftKey(target.accountId, chatDraftKey(address));
  expect(entry).toHaveProperty([key]);
  const kept = await savedWindowEntry(main, "w1");
  expect(kept).toHaveProperty([key]);
  expect(JSON.stringify(kept)).toContain("one");
});

it("brings nothing back when a message is refused after Clear local app state", async () => {
  const { main, ledger, renderer } = await start();
  const messageId = await sendWithComment(main, renderer);
  await main.service.clear({ requestId: "clear" });
  await main.flush();

  await refuse(main, renderer, messageId);

  expect(box(renderer).comments).toEqual([]);
  const again = await reload(main, ledger, renderer, "w1");
  expect(box(again).comments).toEqual([]);
});

it("keeps a sent comment's picture until its message arrives", async () => {
  const { main, renderer } = await start();
  const hash = "b".repeat(64);
  attachRecord(renderer, {
    ...canvasNote("one"),
    imageHash: hash,
    imageFileName: "one.png",
  });
  await main.flush();
  const messageId = await sendBox(main, renderer);
  const named = async () =>
    desktopCanvasAnnotationImageHashes({ state: await savedState(main) });
  expect(await named()).toEqual([hash]);

  confirmTaskMessage(renderer, messageId);

  expect(await named()).toEqual([]);
});

it("keeps the text and the comment that Edit takes back from a message with no answer", async () => {
  const { main, ledger, renderer } = await start();
  const messageId = await sendWithComment(main, renderer);
  lose(renderer);
  await main.flush();
  const unsent = await controls(renderer, messageId);

  unsent.press("edit");
  await vi.waitFor(() => expect(unsent.read()).toBeNull());
  await main.flush();

  const returned = holding(MESSAGE_CONTENT, "one");
  expect(box(renderer)).toEqual(returned);
  const again = await reload(main, ledger, renderer, "w1");
  expect(box(again)).toEqual(returned);
});

it("marks the box as changed when a refused message's comment comes back beside new text", async () => {
  const { main, renderer } = await start();
  const messageId = await sendWithComment(main, renderer);
  type(renderer, "second message");
  await main.flush();
  const revision = () =>
    renderer.composer.readComposerDraftSnapshot(address).revision;
  const typed = revision();

  await refuse(main, renderer, messageId);

  expect(box(renderer)).toEqual(holding(SECOND, "one"));
  expect(revision()).toBeGreaterThan(typed);
});

it("keeps newly typed text whose save got no answer when a refused message's comment comes back", async () => {
  const { main, ledger, renderer } = await start();
  const host = new SharedDraftHost(null, target.hostId);
  const { session } = await host.attach(renderer, "w1", harness.cleanup);
  const messageId = await sendWithComment(main, renderer);
  // Nothing tells the window that the new text is saved: its edit is refused,
  // the record write fails and the save's claim gets no answer.
  ledger.loseNextReply("w1", "claim-composer-save");
  const call = renderer.landingSends.call.bind(renderer.landingSends);
  vi.spyOn(renderer.landingSends, "call").mockImplementation((request) => {
    if (request.kind === "author-draft") throw new Error("main did not answer");
    return call(request);
  });
  const admitting = main.service.admitting.bind(main.service);
  vi.spyOn(main.service, "admitting").mockImplementation((admit, pin) => {
    const writes = admitting(admit, pin);
    return {
      ...writes,
      setItem: (request) =>
        JSON.stringify(request).includes("second")
          ? Promise.reject(new Error("not saved"))
          : writes.setItem(request),
    };
  });
  // Typed in two strokes: only an edit on top of an unsaved one is guarded.
  typeInWindow(renderer, "second");
  typeInWindow(renderer, "second message");
  await main.flush();
  const { draftId } = renderer.composer.readComposerDraftSnapshot(address);
  if (draftId === null) throw new Error("expected an unsaved draft");
  await session.flush([draftId]);

  await refuse(main, renderer, messageId);
  // Main put the refused draft back in the chat's record; a change from
  // another window makes this one read it.
  await publishDraftProjection(harness, main, ledger, "w2");

  expect(box(renderer)).toEqual(holding(SECOND, "one"));
});

// The box is not emptied when it was edited while the send was waiting.
it("keeps a comment off once it is taken off a box that still held it while its message was on its way", async () => {
  const { main, ledger, renderer } = await start();
  await typeWithComment(main, renderer);
  expect(pressSend(renderer)).not.toBeNull();
  await main.flush();
  expect(box(renderer).comments).toEqual(["one"]);
  takeOff(renderer, "one");
  await main.flush();

  const again = await reload(main, ledger, renderer, "w1");

  expect(box(again).comments).toEqual([]);
});

import { expect, it } from "vitest";
import { address } from "./mirrored-draft-delivery-test-support";
import { sendFromWindow } from "./chat-draft-send-recovery.fixture";
import {
  createSharedDraftRaceHarness,
  textOf,
  typeInWindow,
} from "./chat-draft-send-mirror-race.fixture";

const { harness, preparePair } = createSharedDraftRaceHarness();

it("merges a checked conflict into both windows when the sibling refreshes during the held write", async () => {
  const { main, w1, w2, host, first, second } =
    await preparePair("shared-race");
  typeInWindow(w1, "hello world locally");
  await main.flush();
  expect(textOf(w2)).toBe("hello world locally");

  host.replaceFromOtherDevice("shared-race", "hello brave world");
  const heldConflict = host.holdNextWrite();
  const authorFlush = first.session.flush(["shared-race"]);
  await Promise.race([heldConflict.started, authorFlush]);
  await second.session.refresh();
  expect(host.writes).toHaveLength(0);
  const siblingFlush = second.session.flush(["shared-race"]);
  heldConflict.release();
  await Promise.all([authorFlush, siblingFlush]);
  await main.flush();
  expect(textOf(w1)).toBe("hello brave world locally");
  expect(textOf(w2)).toBe("hello brave world locally");
  expect(host.writes).toContainEqual({
    windowId: "w1",
    expectedRevision: 1,
    text: "hello world locally",
    outcome: "conflict",
  });
  expect(host.writes.filter((write) => write.outcome === "saved")).toEqual([
    {
      windowId: "w2",
      expectedRevision: 2,
      text: "hello brave world locally",
      outcome: "saved",
    },
  ]);
});

it("sends the merged projection immediately after the sibling lists the newer host revision", async () => {
  const { main, w1, w2, host, second } = await preparePair("shared-send");
  typeInWindow(w1, "hello world locally");
  await main.flush();
  host.replaceFromOtherDevice("shared-send", "hello brave world");

  await second.session.refresh();
  await main.flush();
  expect(textOf(w2)).toBe("hello brave world locally");

  sendFromWindow(w2);
  await main.flush();

  expect(textOf(w2)).toBe("");
  expect(textOf(w1)).toBe("");
  expect(host.writes).toEqual([]);
});

it("keeps a second window from publishing the author's edit while its save is in flight", async () => {
  const { main, w1, w2, first, second, host } = await preparePair("pending");
  typeInWindow(w1, "hello world locally");
  await main.flush();
  expect(textOf(w2)).toBe("hello world locally");
  const held = host.holdNextWrite();
  const authorFlush = first.session.flush(["pending"]);
  await Promise.race([held.started, authorFlush]);
  try {
    await second.session.refresh();
    expect(host.writes).toEqual([]);
  } finally {
    held.release();
    await authorFlush;
  }
  expect(host.writes).toEqual([
    {
      windowId: "w1",
      text: "hello world locally",
      expectedRevision: 1,
      outcome: "saved",
    },
  ]);
});

it("projects a streamed join before either window flushes", async () => {
  const { main, w1, w2, first, host } = await preparePair("on-stream");
  typeInWindow(w1, "hello world locally");
  await main.flush();
  const draft = host.replaceFromOtherDevice("on-stream", "hello brave world");
  const changed = Promise.withResolvers<void>();
  const stop = w2.composer.useComposerDraftStore.subscribe(() => {
    if (w2.composer.readComposerDraftSnapshot(address).hostRevision === 2)
      changed.resolve();
  });
  harness.cleanup.push(stop);
  first.stream.emitFrame({
    kind: "upsert",
    hasBinaryPayload: false,
    storeSeq: 2,
    draftId: draft.draftId,
    revision: draft.revision,
    draft,
  });
  await changed.promise;
  expect(textOf(w1)).toBe("hello brave world locally");
  expect(textOf(w2)).toBe("hello brave world locally");
  expect(host.writes).toEqual([]);
});

it("joins an incoming host document delivered after the other window typed", async () => {
  const { main, w1, w2, host } = await preparePair("read-before-typing");
  typeInWindow(w1, "hello world locally");
  await main.flush();
  const newer = host.replaceFromOtherDevice(
    "read-before-typing",
    "hello brave world",
  );
  await w2.mirror.applyIncomingDraftDocument(newer);
  await main.flush();
  expect(textOf(w2)).toBe("hello brave world locally");
  expect(textOf(w1)).toBe("hello brave world locally");
  expect(host.writes).toEqual([]);
});

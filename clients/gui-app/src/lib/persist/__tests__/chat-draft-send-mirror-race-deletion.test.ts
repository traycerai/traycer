import { expect, it } from "vitest";
import {
  createSharedDraftRaceHarness,
  makeComposerDraft,
  textOf,
  typeInWindow,
} from "./chat-draft-send-mirror-race.fixture";
import {
  address,
  composerDoc,
  target,
} from "./mirrored-draft-delivery-test-support";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { sendFromWindow } from "./chat-draft-send-recovery.fixture";

const { harness, createHost, preparePair } = createSharedDraftRaceHarness();

it("shares one replacement after a remote deletion and clears it everywhere on send", async () => {
  const { main, ledger, w1, w2, host, first, second } =
    await preparePair("removed");
  typeInWindow(w1, "hello world locally");
  await main.flush();
  host.remove("removed");
  await second.session.refresh();
  await first.session.refresh();
  await main.flush();
  await Promise.all([first.session.flush(null), second.session.flush(null)]);
  await main.flush();
  expect(textOf(w1)).toBe(" locally");
  expect(textOf(w2)).toBe(" locally");
  const id = w2.composer.readComposerDraftSnapshot(address).draftId;
  expect(id).not.toBe("removed");
  expect(w1.composer.readComposerDraftSnapshot(address).draftId).toBe(id);
  expect([...host.rows.keys()]).toEqual([id]);
  expect(host.writes.filter((write) => write.outcome === "saved")).toHaveLength(
    1,
  );
  const before = await harness.openRenderer(main, ledger, "w3");
  expect(textOf(before)).toBe(" locally");
  sendFromWindow(w2);
  await main.flush();
  expect(textOf(w1)).toBe("");
  expect(textOf(w2)).toBe("");
  const after = await harness.openRenderer(main, ledger, "w4");
  expect(textOf(after)).toBe("");
});

it("acknowledges the saved edit when the computer normalized its paragraph breaks", async () => {
  const { main, ledger, renderer: w1 } = await harness.start();
  const host = createHost(
    makeComposerDraft("leg-1", 2, "hello brave world", target.hostId),
    target.hostId,
  );
  w1.composer.useComposerDraftStore.setState({
    drafts: {
      [chatDraftKey(address)]: {
        ...w1.composer.readComposerDraftSnapshot(address),
        draftId: "leg-1",
        content: composerDoc("hello world locally"),
        hostRevision: 1,
        ownerHostId: target.hostId,
        origin: "own",
        generation: 1,
        syncedGeneration: 0,
      },
    },
  });
  w1.composer.recordComposerAuthoredEdit(address);
  await main.flush();

  const w2 = await harness.openRenderer(main, ledger, "w2");
  const second = await host.attach(w2, "w2", harness.cleanup);
  // The first flush installs the join. Save it and prove a later
  // flush has nothing left to send even after a round trip through main.
  await second.session.flush(["leg-1"]);
  expect(textOf(w2)).toBe("hello brave world\nhello world locally");
  await second.session.flush(["leg-1"]);
  await main.flush();
  const snapshot = w2.composer.readComposerDraftSnapshot(address);
  expect(snapshot.syncedGeneration).toBe(snapshot.generation);
  await second.session.flush(["leg-1"]);
  expect(host.writes.filter((write) => write.outcome === "saved")).toHaveLength(
    1,
  );
  expect(w2.composer.readComposerDraftSnapshot(address).hostRevision).toBe(3);
});

it("keeps an acknowledged join when its dirty desktop projection arrives late", async () => {
  const { main, w1, w2, host, second } = await preparePair("late");
  typeInWindow(w1, "hello world locally");
  await main.flush();
  host.replaceFromOtherDevice("late", "hello brave world");
  await second.session.refresh();
  const store = w2.composer.useComposerDraftStore;
  const { partialize, merge } = store.persist.getOptions();
  if (!partialize || !merge) throw new Error("expected a persisted composer");
  const delayed = partialize(store.getState());
  expect(w2.composer.readComposerDraftSnapshot(address).hostRevision).toBe(2);
  await second.session.flush(["late"]);
  await main.flush();
  expect(w2.composer.readComposerDraftSnapshot(address).hostRevision).toBe(3);
  store.setState(merge(delayed, store.getState()));
  expect(w2.composer.readComposerDraftSnapshot(address).hostRevision).toBe(3);
  await second.session.flush(["late"]);
  expect(host.writes).toHaveLength(1);
});

it("removes the sent text from a shared edit on stream before either window flushes", async () => {
  const { main, w1, w2, host, second } = await preparePair("stream-delete");
  typeInWindow(w1, "hello world locally");
  await main.flush();
  second.stream.emitFrame(host.remove("stream-delete"));
  await main.flush();
  expect(textOf(w2)).toBe(" locally");
  expect(textOf(w1)).toBe(" locally");
  expect(host.writes).toEqual([]);
});

it("releases a shared deleted draft with only local removals and lets the next edit start fresh", async () => {
  const { main, w1, w2, host, second } = await preparePair("no-additions");
  typeInWindow(w1, "hello");
  await main.flush();
  host.remove("no-additions");
  await second.session.refresh();
  await main.flush();
  expect(textOf(w1)).toBe("");
  expect(textOf(w2)).toBe("");
  expect(host.writes).toEqual([]);
  typeInWindow(w2, "new draft");
  await main.flush();
  const id = w2.composer.readComposerDraftSnapshot(address).draftId;
  if (!id) throw new Error("expected a new draft");
  expect(id).not.toBe("no-additions");
  await second.session.flush([id]);
  expect([...host.rows.keys()]).toEqual([id]);
});

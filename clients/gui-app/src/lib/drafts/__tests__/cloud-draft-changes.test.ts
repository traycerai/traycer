import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import {
  FakeStreamClient,
  type FakeStreamSession,
} from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import type { DraftsChangeMark } from "@traycer/protocol/host/drafts/for-host";
import { CloudDraftChanges } from "@/lib/drafts/cloud-draft-changes";

const SCOPE = "scope-a";

function sessionOf(client: FakeStreamClient, index: number): FakeStreamSession {
  const session = client.sessions.at(index);
  if (session === undefined) throw new Error(`no stream ${index}`);
  return session;
}

function frame(client: FakeStreamClient, scopeId: string, seq: number): void {
  sessionOf(client, client.sessions.length - 1).emit(
    { kind: "changed", hasBinaryPayload: false, scopeId, seq },
    null,
  );
}

interface FollowingWindow {
  readonly changes: CloudDraftChanges;
  readonly client: FakeStreamClient;
  readonly list: Mock<() => void>;
}

/** A window that follows the drafts over an open stream, at counter `seq`. */
function following(
  seq: number,
): FollowingWindow & { readonly stop: () => void } {
  const changes = new CloudDraftChanges();
  const client = new FakeStreamClient(true);
  const list = vi.fn();
  changes.setStreamClient(client, "viewer-1");
  const stop = changes.follow(list);
  frame(client, SCOPE, seq);
  list.mockClear();
  return { changes, client, list, stop };
}

/** One of this window's own writes, held until the test settles it. */
function heldWrite(changes: CloudDraftChanges) {
  const held = Promise.withResolvers<DraftsChangeMark | null>();
  const done = changes.ownWrite(
    () => held.promise,
    (mark) => mark,
  );
  return { done, answer: held.resolve, refuse: held.reject };
}

function mark(seq: number): DraftsChangeMark {
  return { scopeId: SCOPE, seq };
}

describe("CloudDraftChanges frames", () => {
  it("calls the follower at the first frame, and again at the first after a reconnect at the same counter", () => {
    const changes = new CloudDraftChanges();
    const client = new FakeStreamClient(true);
    const list = vi.fn();
    changes.setStreamClient(client, "viewer-1");
    changes.follow(list);

    frame(client, SCOPE, 4);
    expect(list).toHaveBeenCalledTimes(1);
    frame(client, SCOPE, 4);
    expect(list).toHaveBeenCalledTimes(1);

    sessionOf(client, 0).emitStatus("reconnecting");
    sessionOf(client, 0).emitStatus("open");
    frame(client, SCOPE, 4);
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("calls for another scope, and not for a frame below the known counter", () => {
    const { client, list } = following(5);

    frame(client, SCOPE, 3);
    frame(client, SCOPE, 5);
    expect(list).not.toHaveBeenCalled();

    frame(client, "scope-b", 5);
    expect(list).toHaveBeenCalledTimes(1);
  });
});

describe("CloudDraftChanges own writes", () => {
  let window_: FollowingWindow;
  beforeEach(() => {
    window_ = following(0);
  });

  it("calls nobody when the frame comes before the save's answer", async () => {
    const { changes, client, list } = window_;
    const save = heldWrite(changes);

    frame(client, SCOPE, 1);
    save.answer(mark(1));
    await save.done;

    expect(list).not.toHaveBeenCalled();
  });

  it("calls nobody when the answer comes before the frame", async () => {
    const { changes, client, list } = window_;
    const save = heldWrite(changes);

    save.answer(mark(1));
    await save.done;
    frame(client, SCOPE, 1);

    expect(list).not.toHaveBeenCalled();
  });

  it("calls nobody for two saves in flight at once", async () => {
    const { changes, client, list } = window_;
    const first = heldWrite(changes);
    const second = heldWrite(changes);

    frame(client, SCOPE, 2);
    first.answer(mark(1));
    await first.done;
    second.answer(mark(2));
    await second.done;

    expect(list).not.toHaveBeenCalled();
  });

  it("calls once for another device's change between two own saves", async () => {
    const { changes, client, list } = window_;
    const first = heldWrite(changes);
    first.answer(mark(1));
    await first.done;
    frame(client, SCOPE, 1);

    frame(client, SCOPE, 2);
    expect(list).toHaveBeenCalledTimes(1);

    const second = heldWrite(changes);
    second.answer(mark(3));
    await second.done;
    frame(client, SCOPE, 3);
    expect(list).toHaveBeenCalledTimes(1);
  });

  it("calls once, at the frame, when another device's change moved the counter along with an own save", async () => {
    const { changes, client, list } = window_;
    const save = heldWrite(changes);

    frame(client, SCOPE, 2);
    expect(list).toHaveBeenCalledTimes(1);
    save.answer(mark(1));
    await save.done;

    expect(list).toHaveBeenCalledTimes(1);
  });

  it("waits for a save in flight, and calls once when it was refused", async () => {
    const { changes, client, list } = window_;
    const save = heldWrite(changes);

    frame(client, SCOPE, 1);
    expect(list).not.toHaveBeenCalled();
    save.refuse(new Error("refused"));
    await expect(save.done).rejects.toThrow("refused");

    expect(list).toHaveBeenCalledTimes(1);
  });

  it("waits for a save in flight, and calls once when it names another mark", async () => {
    const { changes, client, list } = window_;
    const save = heldWrite(changes);

    frame(client, SCOPE, 1);
    expect(list).not.toHaveBeenCalled();
    save.answer(mark(2));
    await save.done;

    expect(list).toHaveBeenCalledTimes(1);
  });
});

describe("CloudDraftChanges stream", () => {
  it("is open only while followed: none for an observer, one for two followers", () => {
    const changes = new CloudDraftChanges();
    const client = new FakeStreamClient(true);
    changes.setStreamClient(client, "viewer-1");
    const read = vi.fn();
    changes.observe(read);
    expect(client.subscribes).toEqual([]);

    const stopFirst = changes.follow(vi.fn());
    const stopSecond = changes.follow(vi.fn());
    expect(client.subscribes).toEqual([
      { method: "drafts.subscribeChanges", params: {} },
    ]);
    frame(client, SCOPE, 1);
    expect(read).toHaveBeenCalledTimes(1);

    stopFirst();
    expect(sessionOf(client, 0).closed).toBe(false);
    stopSecond();
    expect(sessionOf(client, 0).closed).toBe(true);
  });

  it("has a signal only between a frame and a reconnect or close", () => {
    const changes = new CloudDraftChanges();
    const client = new FakeStreamClient(true);
    changes.setStreamClient(client, "viewer-1");
    changes.follow(vi.fn());
    expect(changes.hasSignal()).toBe(false);

    frame(client, SCOPE, 1);
    expect(changes.hasSignal()).toBe(true);

    sessionOf(client, 0).emitStatus("reconnecting");
    expect(changes.hasSignal()).toBe(false);

    sessionOf(client, 0).emitStatus("open");
    frame(client, SCOPE, 1);
    sessionOf(client, 0).emitStatus("closed");
    expect(changes.hasSignal()).toBe(false);
  });

  it("opens a stream the pool ended again on reopen, and not while one is open", () => {
    const { changes, client, list } = following(1);

    changes.reopen();
    expect(client.sessions).toHaveLength(1);

    sessionOf(client, 0).emitStatus("closed");
    changes.reopen();
    expect(client.sessions).toHaveLength(2);
    frame(client, SCOPE, 1);
    expect(list).toHaveBeenCalledTimes(1);
  });

  it.each([
    { change: "another client", sameClient: false, viewer: "viewer-1" },
    { change: "another account", sameClient: true, viewer: "viewer-2" },
  ])(
    "closes the old stream and starts from nothing for $change",
    ({ sameClient, viewer }) => {
      const { changes, client, list } = following(7);
      changes.setStreamClient(client, "viewer-1");
      expect(client.sessions).toHaveLength(1);
      const next = sameClient ? client : new FakeStreamClient(true);

      changes.setStreamClient(next, viewer);

      expect(sessionOf(client, 0).closed).toBe(true);
      expect(changes.hasSignal()).toBe(false);
      expect(changes.scopeId()).toBeNull();
      // A counter below the old one is the new stream's first.
      frame(next, SCOPE, 2);
      expect(list).toHaveBeenCalledTimes(1);
    },
  );

  it("does not hold back or suppress frames on a new account with an in-flight write from the old one", async () => {
    const { changes, list } = following(7);
    const stale = heldWrite(changes);
    const next = new FakeStreamClient(true);

    changes.setStreamClient(next, "viewer-2");
    frame(next, "scope-b", 10);
    list.mockClear();

    frame(next, "scope-b", 11);
    expect(list).toHaveBeenCalledTimes(1);

    stale.answer({ scopeId: "scope-b", seq: 12 });
    await stale.done;

    frame(next, "scope-b", 12);
    expect(list).toHaveBeenCalledTimes(2);
  });
});

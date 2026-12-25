/**
 * Which chat list a task session asks for, and when it may say it holds the
 * whole one: `requestChatListCoverage` and `confirmWholeChatListCoverage`.
 * What the request is for and when it is repeated is
 * `record-list-unarchived-first.test.tsx`; here the store alone.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { chatRecordSummaryStreamV115Schema } from "@traycer/protocol/host/epic/chat-records";
import { isMainToWorkerFrame } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import {
  openScopedRig,
  unarchivedStamp,
  type ScopedRig,
} from "@/lib/chats/__tests__/scoped-snapshot-fixture";
import {
  lookupRow,
  signInLookupViewer,
} from "@/lib/chats/__tests__/chat-lookup-fixture";
import type { OpenEpicState } from "../store";

let rig: ScopedRig;

beforeEach(() => {
  rig = openScopedRig("epic-coverage-request");
});

afterEach(() => {
  rig.dispose();
});

function state(): OpenEpicState {
  return rig.store.getState();
}

/** The worker reads of the pending chat creations that the session sends, held until released. */
function holdWorkerReads(): {
  readonly release: () => void;
  readonly sent: () => number;
  /** Settles when the first worker read is held at the bridge. */
  readonly whenHeld: Promise<void>;
} {
  let sent = 0;
  const out = Promise.withResolvers<void>();
  const release = rig.session.holdMainFramesFrom((message) => {
    const matches =
      isMainToWorkerFrame(message) &&
      message.frame === "call" &&
      message.call.kind === "chat-creations/read";
    if (matches) {
      sent += 1;
      out.resolve();
    }
    return matches;
  });
  return { release, sent: () => sent, whenHeld: out.promise };
}

/** The incomplete-apply count a whole answer dispatched now would carry. */
function dispatchSeq(): number {
  return state().chatSnapshotIncompleteSeq;
}

/** A session narrowed to the unarchived rows and then asked for the whole list: the epoch it stands at. */
async function widenedFromUnarchived(): Promise<number> {
  state().requestChatListCoverage("unarchived", "host-1");
  state().requestChatListCoverage("whole", "host-1");
  await rig.session.flush();
  return state().chatListCoverageEpoch;
}

describe("requesting a coverage", () => {
  beforeEach(() => {
    rig.store.setState({
      requestedChatListCoverage: "whole",
      chatListCoverage: "whole",
    });
  });

  it("only records the first host it is asked for: nothing was asked before", () => {
    const changes: string[] = [];
    rig.store.subscribe((next, previous) => {
      if (
        next.chatListCoverageEpoch !== previous.chatListCoverageEpoch ||
        next.requestedChatListCoverage !== previous.requestedChatListCoverage
      ) {
        changes.push("moved");
      }
    });

    state().requestChatListCoverage("whole", "host-1");

    expect(changes).toEqual([]);
    expect(state().chatListCoverageEpoch).toBe(0);
    expect(state().requestedChatListCoverage).toBe("whole");
    expect(state().chatListCoverage).toBe("whole");
  });

  it("narrows to the unarchived rows at once, moves the epoch and drops the held stamp", () => {
    rig.store.setState({ scopedChatListStamp: unarchivedStamp("epoch-1", 4) });

    state().requestChatListCoverage("unarchived", "host-1");

    expect(state().requestedChatListCoverage).toBe("unarchived");
    expect(state().chatListCoverage).toBe("unarchived");
    expect(state().chatListCoverageEpoch).toBe(1);
    expect(state().scopedChatListStamp).toBeNull();
  });

  it("changes nothing when the same coverage is asked again of the same host", () => {
    state().requestChatListCoverage("unarchived", "host-1");
    rig.store.setState({ scopedChatListStamp: unarchivedStamp("epoch-1", 4) });

    state().requestChatListCoverage("unarchived", "host-1");

    expect(state().chatListCoverageEpoch).toBe(1);
    expect(state().scopedChatListStamp).toEqual(unarchivedStamp("epoch-1", 4));
  });

  it("widens by asking for the whole list, and leaves what is proven alone until it is", () => {
    state().requestChatListCoverage("unarchived", "host-1");
    rig.store.setState({ scopedChatListStamp: unarchivedStamp("epoch-1", 4) });

    state().requestChatListCoverage("whole", "host-1");

    expect(state().requestedChatListCoverage).toBe("whole");
    expect(state().chatListCoverage).toBe("unarchived");
    expect(state().chatListCoverageEpoch).toBe(2);
    expect(state().scopedChatListStamp).toBeNull();
  });

  it("moves the epoch when the same coverage is asked of another host", () => {
    state().requestChatListCoverage("unarchived", "host-1");
    rig.store.setState({ scopedChatListStamp: unarchivedStamp("epoch-1", 4) });

    state().requestChatListCoverage("unarchived", "host-2");

    expect(state().chatListCoverageEpoch).toBe(2);
    expect(state().scopedChatListStamp).toBeNull();
  });
});

describe("confirming the whole list", () => {
  it("does not say the list is whole until the worker has answered, and then does", async () => {
    const epoch = await widenedFromUnarchived();
    const reads = holdWorkerReads();

    const confirming = state().confirmWholeChatListCoverage(
      epoch,
      dispatchSeq(),
    );
    await reads.whenHeld;
    expect(state().chatListCoverage).toBe("unarchived");
    reads.release();

    expect(await confirming).toBe(true);
    expect(state().chatListCoverage).toBe("whole");
  });

  it("is refused when the coverage asked for changed while the worker read was out", async () => {
    const epoch = await widenedFromUnarchived();
    const reads = holdWorkerReads();
    const confirming = state().confirmWholeChatListCoverage(
      epoch,
      dispatchSeq(),
    );
    await reads.whenHeld;

    state().requestChatListCoverage("unarchived", "host-1");
    reads.release();

    expect(await confirming).toBe(false);
    expect(state().chatListCoverage).toBe("unarchived");
  });

  it("is refused when the epoch moved while the worker read was out, though whole is still asked for", async () => {
    const epoch = await widenedFromUnarchived();
    const reads = holdWorkerReads();
    const confirming = state().confirmWholeChatListCoverage(
      epoch,
      dispatchSeq(),
    );
    await reads.whenHeld;

    state().requestChatListCoverage("whole", "host-2");
    reads.release();

    expect(await confirming).toBe(false);
    expect(state().requestedChatListCoverage).toBe("whole");
    expect(state().chatListCoverage).toBe("unarchived");
  });

  it("is refused when another viewer's list replaced the rows while the worker read was out", async () => {
    const epoch = await widenedFromUnarchived();
    const reads = holdWorkerReads();
    const confirming = state().confirmWholeChatListCoverage(
      epoch,
      dispatchSeq(),
    );
    await reads.whenHeld;

    signInLookupViewer("someone-else");
    reads.release();

    expect(await confirming).toBe(false);
    expect(state().chatListCoverage).toBe("unarchived");
  });

  it("sends no worker read for an epoch that is not the current one, for a list already whole, or while the list asked for is not whole", async () => {
    const epoch = await widenedFromUnarchived();
    const reads = holdWorkerReads();

    expect(
      await state().confirmWholeChatListCoverage(epoch - 1, dispatchSeq()),
    ).toBe(false);
    rig.store.setState({ requestedChatListCoverage: "unarchived" });
    expect(
      await state().confirmWholeChatListCoverage(epoch, dispatchSeq()),
    ).toBe(false);
    rig.store.setState({
      requestedChatListCoverage: "whole",
      chatListCoverage: "whole",
    });
    expect(
      await state().confirmWholeChatListCoverage(epoch, dispatchSeq()),
    ).toBe(true);

    expect(reads.sent()).toBe(0);
    reads.release();
  });

  it("answers false and stays unarchived when the request-time fence skipped a row of the whole answer", async () => {
    const epoch = await widenedFromUnarchived();
    state().applyChatRecords([lookupRow("a", {})], state().peekChatIngestSeq());
    await rig.session.flush();
    // The whole answer is dispatched now: its fence and its count are taken.
    const issuedAt = state().peekChatIngestSeq();
    const dispatched = dispatchSeq();
    // A complete frame for the held row lands after the dispatch, and the
    // answer states that row at the same revision, so the fence skips it.
    const {
      docResident: _home,
      evicted: _evicted,
      ...stated
    } = lookupRow("a", { revision: 9 });
    state().applyChatRecordDeltas([
      {
        kind: "upsert",
        epicId: "epic-coverage-request",
        record: chatRecordSummaryStreamV115Schema.parse(stated),
      },
    ]);
    state().applyChatRecords([lookupRow("a", { revision: 9 })], issuedAt);
    await rig.session.flush();
    expect(dispatchSeq()).toBeGreaterThan(dispatched);

    const whole = await state().confirmWholeChatListCoverage(epoch, dispatched);

    expect(whole).toBe(false);
    expect(state().chatListCoverage).toBe("unarchived");
  });

  it("answers true once confirmed, and false for a null dispatch count with no worker read", async () => {
    const epoch = await widenedFromUnarchived();
    const reads = holdWorkerReads();

    expect(await state().confirmWholeChatListCoverage(epoch, null)).toBe(false);
    expect(reads.sent()).toBe(0);
    expect(state().chatListCoverage).toBe("unarchived");
    reads.release();

    expect(
      await state().confirmWholeChatListCoverage(epoch, dispatchSeq()),
    ).toBe(true);
    expect(state().chatListCoverage).toBe("whole");
  });
});

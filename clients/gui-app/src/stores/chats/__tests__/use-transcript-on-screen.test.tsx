import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { StoreApi } from "zustand";
import {
  createChatSessionStore,
  type ChatSessionState,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import type { TranscriptIndex } from "@/stores/chats/transcript-window";
import { useTranscriptOnScreen } from "@/stores/chats/use-transcript-on-screen";
import {
  setCourierDetailedView,
  useCourierDetailedView,
} from "@/stores/courier/courier-detailed-view-store";
import {
  answer,
  createHarness,
  fakeStreams,
  inIndex,
  oneRow,
  other,
  storeOptions,
  streamAt,
  viewsOf,
  type Harness,
} from "./chat-transcript-views-harness";
import { CHAT_ID, snapshot } from "./held-records-host-fixture";

interface Props {
  readonly handle: ChatSessionStoreHandle;
  readonly wanted: TranscriptIndex;
}

interface Drawn {
  readonly index: TranscriptIndex;
  readonly session: StoreApi<ChatSessionState>;
}

function draw(initial: Props) {
  const renders: Drawn[] = [];
  const rendered = renderHook(
    ({ handle, wanted }: Props) => {
      const drawn = useTranscriptOnScreen(handle, wanted);
      renders.push(drawn);
      return drawn;
    },
    { initialProps: initial },
  );
  return { renders, ...rendered };
}

function answered(opensIn: TranscriptIndex): Harness {
  const harness = createHarness(opensIn, true);
  answer(streamAt(harness.session, 0), inIndex(opensIn, oneRow("mine", 1)));
  return harness;
}

afterEach(cleanup);

describe("useTranscriptOnScreen", () => {
  it.each(["detailed", "focused"] as const)(
    "keeps the %s view until the other is ready, then moves index and session in one render",
    (from) => {
      const to = other(from);
      const harness = answered(from);
      const { handle } = harness;
      const { renders, result, rerender } = draw({ handle, wanted: from });

      rerender({ handle, wanted: to });
      expect(result.current.index).toBe(from);
      expect(result.current.session).toBe(handle.store);

      act(() => {
        answer(streamAt(harness.beside, 0), inIndex(to, oneRow("theirs", 1)));
      });

      const target = viewsOf(harness).storeOf(to);
      expect(target).not.toBe(handle.store);
      expect(result.current.index).toBe(to);
      expect(result.current.session).toBe(target);
      for (const drawn of renders) {
        expect(drawn.session).toBe(
          drawn.index === from ? handle.store : target,
        );
      }
      handle.dispose();
    },
  );

  it("switches at once when one window serves both views", () => {
    const harness = createHarness("detailed", false);
    const { handle } = harness;
    answer(streamAt(harness.session, 0), oneRow("mine", 1));
    const { result, rerender } = draw({ handle, wanted: "focused" });
    // The chat is on screen and has grown past the rows it holds.
    act(() => {
      streamAt(harness.session, 0).callbacks.onWindowedSnapshot(
        snapshot({ rowCount: 3, tailFromOrdinal: 3, tailMessages: [] }),
      );
    });
    expect(handle.store.getState().snapshotLoaded).toBe(true);
    expect(viewsOf(harness).ready("detailed")).toBe(false);

    rerender({ handle, wanted: "detailed" });

    expect(result.current.index).toBe("detailed");
    expect(result.current.session).toBe(handle.store);
    handle.dispose();
  });

  it("draws the session's store in the wanted view on a handle without views", () => {
    const session = fakeStreams(true, null);
    const handle = createChatSessionStore(storeOptions(session));
    answer(streamAt(session, 0), oneRow("mine", 1));
    const { result, rerender } = draw({ handle, wanted: "detailed" });

    rerender({ handle, wanted: "focused" });

    expect(result.current.index).toBe("focused");
    expect(result.current.session).toBe(handle.store);
    handle.dispose();
  });

  it("draws the wanted view at once for a new handle", () => {
    const first = answered("detailed");
    const second = answered("detailed");
    const { renders, rerender } = draw({
      handle: first.handle,
      wanted: "detailed",
    });
    const before = renders.length;

    rerender({ handle: second.handle, wanted: "focused" });

    expect(renders[before].index).toBe("focused");
    expect(renders.at(-1)?.index).toBe("focused");
    first.handle.dispose();
    second.handle.dispose();
  });

  it("goes back to Focused after the session's Focused window went over to the full index", () => {
    const harness = answered("focused");
    const { handle } = harness;
    const { result, rerender } = draw({ handle, wanted: "focused" });
    rerender({ handle, wanted: "detailed" });
    act(() => {
      answer(streamAt(harness.beside, 0), oneRow("theirs", 1));
    });
    expect(result.current.index).toBe("detailed");

    act(() => {
      streamAt(harness.session, 0).callbacks.onWindowedSnapshot(
        oneRow("converted", 1),
      );
    });
    rerender({ handle, wanted: "focused" });

    expect(result.current.index).toBe("focused");
    expect(result.current.session).toBe(handle.store);
    handle.dispose();
  });

  it("keeps the old view's rows after the view control says the new one, then changes once", () => {
    const harness = answered("focused");
    const { handle } = harness;
    const renders: Array<Drawn & { readonly detailed: boolean }> = [];
    const { result } = renderHook(() => {
      const detailed = useCourierDetailedView(CHAT_ID);
      const drawn = useTranscriptOnScreen(
        handle,
        detailed ? "detailed" : "focused",
      );
      renders.push({ ...drawn, detailed });
      return { ...drawn, detailed };
    });
    expect(result.current.detailed).toBe(false);

    act(() => setCourierDetailedView(CHAT_ID, true));
    expect(result.current.detailed).toBe(true);
    expect(result.current.index).toBe("focused");
    expect(result.current.session).toBe(handle.store);

    // The other window has its snapshot but not yet its newest rows.
    act(() => {
      answer(
        streamAt(harness.beside, 0),
        snapshot({ rowCount: 1, tailFromOrdinal: 1, tailMessages: [] }),
      );
    });
    expect(result.current.session).toBe(handle.store);

    act(() => {
      streamAt(harness.beside, 0).callbacks.onWindowedSnapshot(
        oneRow("theirs", 1),
      );
    });
    expect(result.current.session).toBe(viewsOf(harness).storeOf("detailed"));
    expect(result.current.session).not.toBe(handle.store);
    const changes = renders.filter(
      (drawn, at) => at > 0 && drawn.session !== renders[at - 1].session,
    );
    expect(changes).toHaveLength(1);
    handle.dispose();
  });
});

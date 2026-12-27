import "./chat-tile-evicted-send-stubs";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type {
  LandingSendsRequest,
  LandingSendsResponse,
} from "@traycer-clients/shared/landing-send-operations";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { installDesktopLandingSends } from "@/lib/persist/landing-sends-port";
import {
  installFakeWebLocks,
  type FakeWebLocks,
} from "@/lib/persist/test-support/fake-web-locks";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { typeInto } from "@/components/chat/composer/__tests__/composer-editor-dom-support";
import {
  ADMITTED_SAVED_CREATOR_ACCESS,
  CHAT_ADDRESS,
  FIRST_TEXT,
  TEAM_CREATOR_CHAT_SOURCE,
  clickSend,
  draftOf,
  mountOnItsHost,
  pendingRows,
  putInComposer,
  resetEvictedSendFixture,
  sendFramesOf,
  settleEvictedSendHostTier,
  streams,
  teardownEvictedSendFixture,
  textInContent,
} from "./chat-tile-evicted-send-support";

const RETRY_NOTICE = "Not sent. Try again.";
const allocatedDraftIds = new Set<string>();
let nextDraftId = 0;

type TrackDraftRequest = Extract<
  LandingSendsRequest,
  { readonly kind: "track-chat-draft-send" }
>;

function installSendTrackingBridge(
  track: (request: TrackDraftRequest) => LandingSendsResponse,
): TrackDraftRequest[] {
  const requests: TrackDraftRequest[] = [];
  installDesktopLandingSends({
    call: (request): LandingSendsResponse => {
      if (request.kind === "track-chat-draft-send") {
        requests.push(request);
        return track(request);
      }
      if (request.kind === "allocate-draft") {
        nextDraftId++;
        const draftId = `ordinary-send-draft-${nextDraftId}`;
        allocatedDraftIds.add(draftId);
        return { kind: "draft-allocated", draftId, heldRevision: null };
      }
      if (request.kind === "claim-composer-save")
        return { kind: "composer-save", result: "claimed" };
      if (request.kind === "pending-composer-saves")
        return { kind: "pending-composer-saves", saves: [], row: null };
      return { kind: "unavailable", reason: "not part of this test" };
    },
    onChange: () => ({ dispose: () => undefined }),
    onRetirementsChange: () => ({ dispose: () => undefined }),
  });
  return requests;
}

let locks: FakeWebLocks;

beforeAll(settleEvictedSendHostTier);

beforeEach(() => {
  locks = installFakeWebLocks();
  resetEvictedSendFixture();
});

afterEach(() => {
  vi.useRealTimers();
  locks.releaseAll();
  teardownEvictedSendFixture();
  allocatedDraftIds.clear();
  nextDraftId = 0;
  locks.restore();
});

describe("ordinary Send during a connection drop", () => {
  it("dispatches the press or leaves an editable waiting row when the stream drops before dispatch", async () => {
    await mountOnItsHost(
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_CREATOR_CHAT_SOURCE,
    );
    const stream = streams[0];
    const releaseGrants = locks.holdGrants();
    const request = vi.spyOn(navigator.locks, "request");

    putInComposer(FIRST_TEXT);
    clickSend();
    await waitFor(() => expect(request).toHaveBeenCalled());

    act(() => {
      stream.callbacks.onConnectionStatus("reconnecting", null, null, null);
    });
    releaseGrants();

    await waitFor(() => {
      expect(
        sendFramesOf(stream).length +
          screen.queryAllByText("Sends when reconnected").length,
      ).toBe(1);
    });

    const frames = sendFramesOf(stream);
    if (frames.length === 1) {
      expect(textInContent(frames[0].content)).toBe(FIRST_TEXT);
      await waitFor(() => expect(pendingRows()).toHaveLength(1));
      return;
    }

    const waiting = screen.getByText("Sends when reconnected");
    const row = waiting.parentElement;
    if (row === null) throw new Error("expected the waiting message row");
    expect(within(row).getByRole("button", { name: "Edit" })).not.toBeNull();
    expect(within(row).getByRole("button", { name: "Remove" })).not.toBeNull();
    expect(screen.getByText(FIRST_TEXT)).not.toBeNull();
  });

  it("keeps an unanswered hand-over busy, joins a second press, then shows an editable refusal after two seconds", async () => {
    const requests = installSendTrackingBridge(() => ({
      kind: "unavailable",
      reason: "main did not answer",
    }));
    await mountOnItsHost(
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_CREATOR_CHAT_SOURCE,
    );
    putInComposer(FIRST_TEXT);
    vi.useFakeTimers();

    clickSend();
    const sendButton = screen.getByRole("button", { name: "Send" });
    expect(sendButton.getAttribute("aria-busy")).toBe("true");
    expect(sendButton.hasAttribute("disabled")).toBe(false);
    const firstPressCount = requests.length;
    fireEvent.click(sendButton);
    expect(requests).toHaveLength(firstPressCount);
    expect(screen.queryByText(RETRY_NOTICE)).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });

    expect(screen.getByText(RETRY_NOTICE)).not.toBeNull();
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
        ?.content,
    ).toEqual(draftOf(FIRST_TEXT));
    expect(sendFramesOf(streams[0])).toEqual([]);

    typeInto(screen.getByTestId("composer-editor"), " more");
    const typedDraft =
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)];
    expect(
      typedDraft === undefined ? "" : textInContent(typedDraft.content),
    ).toContain(" more");
    await waitFor(() => expect(screen.queryByText(RETRY_NOTICE)).toBeNull());
  });

  it("sends once when desktop accepts a retry within the two-second hand-over window", async () => {
    let accepts = false;
    const requests = installSendTrackingBridge(() =>
      accepts
        ? { kind: "chat-draft-send-tracked" }
        : { kind: "unavailable", reason: "main did not answer" },
    );
    await mountOnItsHost(
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_CREATOR_CHAT_SOURCE,
    );
    putInComposer(FIRST_TEXT);
    vi.useFakeTimers();

    clickSend();
    const sendButton = screen.getByRole("button", { name: "Send" });
    expect(sendButton.getAttribute("aria-busy")).toBe("true");
    expect(sendButton.hasAttribute("disabled")).toBe(false);
    const firstPressCount = requests.length;
    fireEvent.click(sendButton);
    expect(requests).toHaveLength(firstPressCount);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    accepts = true;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });

    expect(sendFramesOf(streams[0])).toHaveLength(1);
    expect(new Set(requests.map(({ send }) => send.messageId))).toEqual(
      new Set([sendFramesOf(streams[0])[0].messageId]),
    );
    expect(textInContent(sendFramesOf(streams[0])[0].content)).toBe(FIRST_TEXT);
    expect(screen.queryByText(RETRY_NOTICE)).toBeNull();
    const remainingDraft =
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)];
    expect(
      remainingDraft === undefined ? "" : textInContent(remainingDraft.content),
    ).toBe("");

    // Two seconds have elapsed since the press, including the hand-over.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(28_000);
    });
    expect(
      screen
        .getByText("Couldn't check whether this was sent.")
        .closest(".sr-only"),
    ).toBeNull();
    expect(sendFramesOf(streams[0])).toHaveLength(1);
  });

  it("does not retry a hand-over after a suspended renderer passes the wall-clock deadline", async () => {
    let accepts = false;
    const requests = installSendTrackingBridge(() =>
      accepts
        ? { kind: "chat-draft-send-tracked" }
        : { kind: "unavailable", reason: "main did not answer" },
    );
    await mountOnItsHost(
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_CREATOR_CHAT_SOURCE,
    );
    putInComposer(FIRST_TEXT);
    vi.useFakeTimers();
    const wallStart = Date.now();

    clickSend();
    const sendButton = screen.getByRole("button", { name: "Send" });
    expect(sendButton.getAttribute("aria-busy")).toBe("true");
    expect(requests).toHaveLength(1);

    vi.setSystemTime(wallStart + 5_000);
    accepts = true;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });

    expect(requests).toHaveLength(1);
    expect(sendFramesOf(streams[0])).toEqual([]);
    expect(screen.getByText(RETRY_NOTICE)).not.toBeNull();
  });
});

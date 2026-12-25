/**
 * The pace of a live chat that is built behind its opening (`BehindOpening`),
 * with React scheduling its own work: `act` would draw every slice at once.
 */
import { useEffect, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createStore, useStore } from "zustand";
import { BehindOpening } from "@/components/epic-canvas/surface-host/behind-opening";
import {
  createLiveChatPace,
  LiveChatPaceContext,
  type LiveChatPace,
} from "@/components/epic-canvas/surface-host/behind-opening-context";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import {
  createLegacyChatSessionHarness,
  type LegacyChatSessionHarness,
} from "@/stores/chats/__tests__/chat-session-test-support";

const OTHER_CHAT = {
  epicId: "epic-behind-opening",
  chatId: "chat-elsewhere",
  hostId: "host-behind-opening",
  snapshotHostId: "host-behind-opening",
  userId: "owner-1",
};

/** What reaches the window's React tree from outside the part. */
const elsewhere = createStore(() => ({ updates: 0 }));

function Elsewhere(): ReactNode {
  return useStore(elsewhere, (state) => state.updates);
}

function updateWindow(): void {
  elsewhere.setState((state) => ({ updates: state.updates + 1 }));
}

/** Longer than the piece React draws before it lets the window do other work. */
function drawLongerThanASlice(): null {
  const end = performance.now() + 8;
  while (performance.now() < end);
  return null;
}

function LongRow(): ReactNode {
  return drawLongerThanASlice();
}

let root: Root;
let otherChat: LegacyChatSessionHarness;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
  root = createRoot(document.createElement("div"));
  otherChat = createLegacyChatSessionHarness(OTHER_CHAT);
  getChatSessionRegistry().acquire(
    { ...OTHER_CHAT, scopeKey: "owner-1" },
    () => otherChat.handle,
  );
});
afterEach(() => {
  root.unmount();
  getChatSessionRegistry().disposeAll();
  vi.unstubAllGlobals();
});

/** A piece of the other chat's reply, which the window draws. */
function streamElsewhere(): void {
  const { store } = otherChat.handle;
  store.setState({ turnObservedAt: performance.now() });
  updateWindow();
}

/** Draws a part whose build `onStart` hears each start of, until it is there. */
function build(pace: LiveChatPace, onStart: () => void): Promise<void> {
  const built = Promise.withResolvers<void>();
  function Part(): ReactNode {
    useState(onStart);
    useEffect(() => {
      built.resolve();
    }, []);
    return [1, 2, 3].map((row) => <LongRow key={row} />);
  }
  root.render(
    <LiveChatPaceContext value={pace}>
      <Elsewhere />
      <BehindOpening>
        <Part />
      </BehindOpening>
    </LiveChatPaceContext>,
  );
  return built.promise;
}

/** Builds a part that `update` starts over up to `limit` times. */
async function startsBeside(
  update: () => void,
  limit: number,
): Promise<number> {
  let starts = 0;
  await build(createLiveChatPace(), () => {
    starts += 1;
    if (starts <= limit) queueMicrotask(update);
  });
  return starts;
}

it("finishes a part in one piece once another chat's stream keeps making it start over", async () => {
  const starts = await startsBeside(streamElsewhere, 100);
  expect(starts).toBeGreaterThan(2);
  expect(starts).toBeLessThan(100);
});

it("keeps to slices through the updates that come with the opening itself", async () => {
  expect(await startsBeside(updateWindow, 20)).toBe(21);
});

it("starts a part once more, and for the last time, when it is hurried", async () => {
  const pace = createLiveChatPace();
  let starts = 0;
  await build(pace, () => {
    starts += 1;
    if (starts === 1) queueMicrotask(pace.hurry);
    else if (starts <= 20) queueMicrotask(updateWindow);
  });
  expect(starts).toBe(2);
});

import {
  closeReconnectDesktopBridge,
  desktopSession,
  landingMain,
  desktopMain,
  landingRequests,
  landingSends,
} from "./chat-tile-reconnect-send-desktop-bridge-setup";
import "./chat-tile-evicted-send-stubs";
import { afterAll, afterEach, beforeAll, beforeEach, expect, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  parseMirroredDraftRow,
  type LandingSendsRequest,
} from "@traycer-clients/shared/landing-send-operations";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import {
  ADMITTED_SAVED_CREATOR_ACCESS,
  CHAT_ADDRESS,
  TEAM_CREATOR_CHAT_SOURCE,
  mountOnItsHost,
  sendFramesOf,
  streams,
  textInContent,
  resetEvictedSendFixture,
  settleEvictedSendHostTier,
  teardownEvictedSendFixture,
  textOnlyDraftOf,
} from "./chat-tile-evicted-send-support";

export {
  desktopSession,
  desktopMain,
  landingMain,
  landingRequests,
  landingSends,
};

export const WINDOW_ID = "chat-reconnect-window";

export function installDesktopFixture() {
  beforeAll(settleEvictedSendHostTier);
  beforeEach(() => {
    landingRequests.splice(0);
    resetEvictedSendFixture();
  });
  afterEach(async () => {
    teardownEvictedSendFixture();
    // This suite keeps one desktop process. Clear its previous slot as well
    // as the renderer so the next Edit cannot join the previous test's text.
    await desktopMain.flush();
    useComposerDraftStore.getState().clearDraft(CHAT_ADDRESS);
    await desktopMain.flush();
  });
  afterAll(async () => {
    cleanup();
    await closeReconnectDesktopBridge();
  });
}

export function failClaimedRead() {
  const call = landingSends.call.bind(landingSends);
  return vi
    .spyOn(landingSends, "call")
    .mockImplementation((request) =>
      request.kind === "read-claimed-draft"
        ? { kind: "unavailable", reason: "no reply" }
        : call(request),
    );
}

export function flushDesktop() {
  return act(async () => {
    await desktopMain.flush();
  });
}

// Queue behind earlier saves. Main can still synchronously take and restore a
// draft, but its queued record cannot reach the window until release.
export function holdPublication() {
  const hold = Promise.withResolvers<void>();
  const paused = desktopMain.service["turn"](() => hold.promise);
  return async () => {
    await act(async () => {
      hold.resolve();
      await paused;
      await desktopMain.flush();
    });
  };
}

// Only this renderer's composer events stop here. Other windows, IPC replies
// and all main-process persistence continue on the real desktop lane.
export function holdProjections() {
  const bridge = [...desktopMain["windows"]].find(
    (w) => w.windowId === WINDOW_ID,
  );
  if (!bridge) throw new Error("Missing chat window");
  const receive = bridge.receive.bind(bridge);
  const held: Array<() => void> = [];
  const spy = vi.spyOn(bridge, "receive").mockImplementation((change) => {
    if (
      change.kind === "record" &&
      change.id.key === "traycer-gui-app:composer-drafts-by-task"
    ) {
      held.push(() => receive(change));
      return;
    }
    receive(change);
  });
  return {
    drop: () => spy.mockRestore(),
    count: () => held.length,
    deliver: (count: number) => {
      act(() => {
        for (const deliver of held.splice(0, count)) deliver();
      });
    },
    release: async () => {
      try {
        await flushDesktop();
      } finally {
        spy.mockRestore();
      }
      await act(async () => {
        for (const deliver of held.splice(0)) deliver();
        await desktopMain.flush();
      });
    },
  };
}

export function waitingRows(): HTMLElement[] {
  return screen.queryAllByText("Sends when reconnected");
}

export function rowFor(text: string): HTMLElement {
  const row = screen.getByText(text).closest<HTMLElement>("[data-row-key]");
  if (row === null) throw new Error(`expected a transcript row for ${text}`);
  return row;
}

export function putText(text: string): void {
  act(() => {
    useComposerDraftStore
      .getState()
      .replaceDraft(CHAT_ADDRESS, textOnlyDraftOf(text), null);
  });
}

export function mainDraftContent(
  tracked: Extract<LandingSendsRequest, { kind: "track-chat-draft-send" }>,
): unknown {
  const address = tracked.send.drafts[0]?.source?.address;
  if (!address) throw new Error("expected a desktop draft address");
  const id = desktopMain.service.currentDraftSlotId(address);
  if (id === null) return null;
  const raw = desktopMain.service.composerSlotRow(address, id);
  if (raw === null) return null;
  const row = parseMirroredDraftRow(raw);
  if (!row?.content) throw new Error("Unreadable main draft");
  return row.content;
}

export function firstTrackedDraft() {
  const first = landingRequests.find((r) => r.kind === "track-chat-draft-send");
  if (!first) throw new Error("Expected a parked desktop draft");
  return first;
}

export type TrackChatDraft = Extract<
  LandingSendsRequest,
  { readonly kind: "track-chat-draft-send" }
>;

export function trackedDrafts(): TrackChatDraft[] {
  return landingRequests.filter(
    (request): request is TrackChatDraft =>
      request.kind === "track-chat-draft-send",
  );
}

export function draftParagraphText(
  content: Parameters<typeof textInContent>[0],
): string {
  return content.content?.map(textInContent).join("\n") ?? "";
}

export async function parkFromEnter(text: string): Promise<TrackChatDraft> {
  await mountOnItsHost(ADMITTED_SAVED_CREATOR_ACCESS, TEAM_CREATOR_CHAT_SOURCE);
  act(() => {
    streams[0].callbacks.onConnectionStatus("reconnecting", null, null, null);
  });
  putText(text);
  fireEvent.keyDown(screen.getByTestId("composer-editor"), { key: "Enter" });
  await waitFor(() => expect(waitingRows()).toHaveLength(1));
  const tracked = trackedDrafts();
  expect(tracked).toHaveLength(1);
  expect(tracked[0].send.drafts).toHaveLength(1);
  expect(tracked[0].send.drafts[0]?.source).toBeDefined();
  expect(sendFramesOf(streams[0])).toEqual([]);
  return tracked[0];
}

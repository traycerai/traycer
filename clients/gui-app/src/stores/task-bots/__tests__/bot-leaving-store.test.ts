import { afterEach, describe, expect, it } from "vitest";
import {
  beginBotLeaving,
  endBotLeavingWhenShown,
  useBotLeavingStore,
} from "../bot-leaving-store";

const TASK_ID = "leaving-store-task";
const BOT_ID = "leaving-store-bot";
const reservation = `${TASK_ID}\u0000${BOT_ID}`;

interface SessionState {
  readonly writeSessionEnded: boolean;
  readonly botArchived: boolean;
}

function sessionStore(initial: SessionState) {
  let state = initial;
  const listeners = new Set<(next: SessionState) => void>();
  return {
    getState: () => state,
    subscribe: (listener: (next: SessionState) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    publish(next: SessionState): void {
      state = next;
      for (const listener of [...listeners]) listener(next);
    },
  };
}

afterEach(() => {
  useBotLeavingStore.setState({ leaving: {} });
});

describe("endBotLeavingWhenShown", () => {
  it("ends a reservation when its first read is an ended session", () => {
    expect(beginBotLeaving(TASK_ID, BOT_ID, "archive")).toBe(true);
    const store = sessionStore({
      writeSessionEnded: true,
      botArchived: false,
    });

    endBotLeavingWhenShown(
      TASK_ID,
      BOT_ID,
      store,
      (state) => state.botArchived,
    );

    expect(useBotLeavingStore.getState().leaving).toEqual({});
  });

  it("ends a reservation when the subscribed session ends", () => {
    expect(beginBotLeaving(TASK_ID, BOT_ID, "archive")).toBe(true);
    const store = sessionStore({
      writeSessionEnded: false,
      botArchived: false,
    });
    endBotLeavingWhenShown(
      TASK_ID,
      BOT_ID,
      store,
      (state) => state.botArchived,
    );

    store.publish({ writeSessionEnded: true, botArchived: false });

    expect(useBotLeavingStore.getState().leaving).toEqual({});
  });

  it("keeps the reservation until the session ends or the bot appears archived", () => {
    expect(beginBotLeaving(TASK_ID, BOT_ID, "archive")).toBe(true);
    const store = sessionStore({
      writeSessionEnded: false,
      botArchived: false,
    });
    endBotLeavingWhenShown(
      TASK_ID,
      BOT_ID,
      store,
      (state) => state.botArchived,
    );

    store.publish({ writeSessionEnded: false, botArchived: false });

    expect(useBotLeavingStore.getState().leaving).toEqual({
      [reservation]: "archive",
    });
    store.publish({ writeSessionEnded: false, botArchived: true });

    expect(useBotLeavingStore.getState().leaving).toEqual({});
  });
});

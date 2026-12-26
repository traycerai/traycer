// A launch shows the app only with the tabs this window saved for its account.
// The window's first load can end without them: main names none before the
// account is agreed, and serves them on the read after that.
import "fake-indexeddb/auto";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ACCOUNT_LAUNCH_WAIT_MS } from "@/providers/account-preferences-gate";
import {
  createRestoredChatWindow,
  openTasks,
  PROMPT_ANSWERS,
  signIn,
  type RestoredChatWindow,
} from "@/providers/__tests__/restored-chat-test-support";
import { useTabsStore } from "@/stores/tabs/store";

interface Drawing {
  readonly openTasks: number;
  readonly tabInFront: boolean;
}

const RESTORED: Drawing = { openTasks: 1, tabInFront: true };

let restored: RestoredChatWindow;
let drawings: Drawing[];

/** Stands where the app is drawn, and notes the tabs each drawing sees. */
function App() {
  const tabInFront = useTabsStore((state) => state.activeItemId !== null);
  drawings.push({ openTasks: openTasks().length, tabInFront });
  return <p>The app</p>;
}

beforeEach(async () => {
  drawings = [];
  restored = await createRestoredChatWindow();
});

afterEach(async () => {
  cleanup();
  await restored.close();
});

it("waits for the account's tabs when the first load ended before the sign-in was read", async () => {
  const tabs = Promise.withResolvers<void>();
  const tabsAsked = vi.fn(() => tabs.promise);
  restored.start({ ...PROMPT_ANSWERS, laterRead: tabsAsked }, <App />);
  await restored.firstLoadDone();
  signIn();
  await waitFor(() => expect(tabsAsked).toHaveBeenCalled());
  expect(drawings).toEqual([]);
  expect(screen.getByTestId("brand-entrance-mark-shimmer")).toBeTruthy();

  tabs.resolve();
  await screen.findByText("The app");
  expect(screen.queryByTestId("brand-entrance")).toBeNull();
  expect(drawings[0]).toEqual(RESTORED);
});

it("waits for the first load when the sign-in was read before it", async () => {
  const tabs = Promise.withResolvers<void>();
  const letRecordsThrough = restored.holdAccountRecords();
  restored.start({ ...PROMPT_ANSWERS, firstRead: tabs.promise }, <App />);
  signIn();
  await act(async () => {
    letRecordsThrough();
    await Promise.resolve();
  });
  expect(drawings).toEqual([]);

  tabs.resolve();
  await screen.findByText("The app");
  expect(drawings[0]).toEqual(RESTORED);
});

it("shows the app without them once the wait is over, and takes them when they come", async () => {
  const tabs = Promise.withResolvers<void>();
  const tabsAsked = vi.fn(() => tabs.promise);
  restored.start({ ...PROMPT_ANSWERS, laterRead: tabsAsked }, <App />);
  await restored.firstLoadDone();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    signIn();
    act(() => {
      vi.advanceTimersByTime(ACCOUNT_LAUNCH_WAIT_MS - 1);
    });
    expect(drawings).toEqual([]);
    act(() => {
      vi.advanceTimersByTime(1);
    });
  } finally {
    vi.useRealTimers();
  }
  expect(drawings[0]).toEqual({ openTasks: 0, tabInFront: false });

  tabs.resolve();
  await waitFor(() => expect(drawings.at(-1)).toEqual(RESTORED));
});

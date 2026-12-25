import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  DesktopStateTestAuthSession,
  DesktopStateTestMain,
} from "@/lib/persist/__tests__/desktop-state-test-bridge";
import { nodeDesktopStateFs } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";

const FINISHED = {
  completedAt: 1_700_000_000_000,
  setupReminderDismissed: true,
  moveInvitationAnswered: true,
  setupProgress: { agents: 2, appearance: 4, cookies: 1 },
};

let main: DesktopStateTestMain;
let indexReadable: boolean;

/** The next launch over what `main` saved, unable to read its index yet. */
async function relaunchWithIndexUnread(): Promise<void> {
  await main.quit();
  indexReadable = false;
  main = await DesktopStateTestMain.createIn(
    main.directory,
    new DesktopStateTestAuthSession(),
    {
      ...nodeDesktopStateFs,
      readFile: (path) =>
        !indexReadable && path.endsWith("/import.json")
          ? Promise.reject(
              Object.assign(new Error("index unreadable"), { code: "EACCES" }),
            )
          : nodeDesktopStateFs.readFile(path),
    },
  );
}

/** A window of its own module graph, as the desktop entry opens one. */
async function openWindow(windowId: string) {
  vi.resetModules();
  const preferences = await import("@/lib/persist/preference-storage");
  await preferences.openDesktopPreferences(main.openWindow(windowId));
  const { useOnboardingDue, useOnboardingStore } =
    await import("@/stores/onboarding/onboarding-store");
  const answers: boolean[] = [];
  const view = renderHook(() => {
    const due = useOnboardingDue();
    answers.push(due);
    return due;
  });
  return { answers, due: () => view.result.current, useOnboardingStore };
}

async function readIndex(): Promise<void> {
  indexReadable = true;
  await act(() => main.flush());
}

beforeEach(async () => {
  indexReadable = true;
  main = await DesktopStateTestMain.create();
});

afterEach(async () => {
  cleanup();
  indexReadable = true;
  await main.close();
});

it("never offers the tour to a person who finished it, whose record arrives late", async () => {
  const before = await openWindow("window-1");
  act(() => {
    before.useOnboardingStore.setState(FINISHED);
  });
  await relaunchWithIndexUnread();

  const window = await openWindow("window-1");
  expect(window.due()).toBe(false);
  await readIndex();

  expect(window.answers).not.toContain(true);
  expect(window.useOnboardingStore.getState()).toMatchObject(FINISHED);
});

it("offers the tour to a new person once the record is known to be missing", async () => {
  await openWindow("window-1");
  await relaunchWithIndexUnread();

  const window = await openWindow("window-1");
  expect(window.due()).toBe(false);
  await readIndex();

  expect(window.due()).toBe(true);
});

it("ends the tour in a second window when the first one finishes it", async () => {
  const first = await openWindow("window-1");
  const second = await openWindow("window-2");
  expect([first.due(), second.due()]).toEqual([true, true]);

  await act(async () => {
    first.useOnboardingStore.getState().complete();
    await main.flush();
  });

  expect([first.due(), second.due()]).toEqual([false, false]);
});

it("keeps the tour on its step when another window writes the record", async () => {
  const touring = await openWindow("window-1");
  const other = await openWindow("window-2");
  act(() => {
    touring.useOnboardingStore.getState().reseat(2);
  });

  await act(async () => {
    other.useOnboardingStore.getState().dismissSetupReminder();
    await main.flush();
  });

  expect(touring.useOnboardingStore.getState()).toMatchObject({
    setupReminderDismissed: true,
    step: 2,
  });
});

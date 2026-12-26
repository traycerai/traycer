import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { legacyProfile } from "@/components/providers/__tests__/profile-pin-fixtures";
import {
  ACCEPTING_HOST,
  mountStartPage,
  resetStartPageStores,
} from "./start-page-chat-harness";

afterEach(() => {
  cleanup();
  resetStartPageStores();
});

it("holds a default-account send when the scoped Codex login is disabled and the full list is still loading", async () => {
  const full = Promise.withResolvers<void>();
  const scoped = Promise.withResolvers<void>();
  const page = await mountStartPage({
    ...ACCEPTING_HOST,
    accountChosen: false,
    codexLists: { full: full.promise, scoped: scoped.resolve },
    traycerProfiles: () => [
      legacyProfile({
        profileId: "ambient",
        kind: "ambient",
        label: "Terminal account",
        authStatus: "authenticated",
        enabled: false,
      }),
    ],
  });
  const send = await screen.findByRole<HTMLButtonElement>("button", {
    name: "Send",
  });
  await waitFor(() => expect(send.disabled).toBe(false));
  fireEvent.click(send);
  await screen.findByTestId("start-page-chat");
  await act(() => page.sandboxReady());
  await scoped.promise;
  // Give the hand-off time to use the first answer while the full list is held.
  await act(() => vi.advanceTimersByTimeAsync(500));
  expect(page.epicCreates()).toHaveLength(0);
  full.resolve();
  await screen.findByRole("button", { name: "Enable profile" });
  expect(page.epicCreates()).toHaveLength(0);
});

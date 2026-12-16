import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  installChatTileStartupHandoffHooks,
  restoredPlacementUi,
  savedText,
} from "./chat-tile-startup-handoff-test-support";

installChatTileStartupHandoffHooks();

it("submits text held during restoration in one draft call on confirmation", async () => {
  const { LandingSendsTestMain } =
    await import("@/lib/persist/__tests__/landing-sends-test-main");
  const { installDesktopLandingSends } =
    await import("@/lib/persist/landing-sends-port");
  const main = await LandingSendsTestMain.start(null);
  onTestFinished(() => main.remove());
  const bridge = main.openWindow("restored").landingSends;
  installDesktopLandingSends(bridge);
  const user = userEvent.setup();
  const view = render(restoredPlacementUi("pending", false, null));
  const editor = await screen.findByRole("textbox");
  await user.click(editor);
  const preferences = await import("@/lib/persist/preference-storage");
  const clear = vi.spyOn(preferences, "currentDesktopClearRevision");
  onTestFinished(() => {
    clear.mockRestore();
  });
  const calls = vi.spyOn(bridge, "call");
  await user.keyboard("pending text");
  expect(calls).not.toHaveBeenCalled();
  expect(clear).not.toHaveBeenCalled();
  view.rerender(restoredPlacementUi("writable", false, null));
  expect(savedText()).toContain("pending text");
  // Confirmation still reads the desktop Clear fence before authorship.
  expect(clear).toHaveBeenCalledTimes(1);
  expect(clear).toHaveBeenCalledBefore(calls);
  expect(calls.mock.calls.map(([request]) => request.kind)).toEqual([
    "author-composer-draft",
  ]);
});

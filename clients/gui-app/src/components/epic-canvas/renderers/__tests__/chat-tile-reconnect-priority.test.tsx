import "../../__tests__/chat-tile-queue-edit-stubs";
import { act, cleanup } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { create } from "zustand";
import * as remoteSessions from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import * as selection from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { setDesktopWindowOnScreen } from "@/lib/dom/document-visibility";
import {
  CHAT_ARTIFACT,
  LOCAL_FOLDER,
  chatHarness,
  cleanUpQueueEditTileTest,
  renderRow,
  resetQueueEditTileTest,
} from "../../__tests__/chat-tile-queue-edit-harness";

afterEach(() => {
  cleanUpQueueEditTileTest();
  setDesktopWindowOnScreen(true);
  vi.restoreAllMocks();
});

it("holds a retained chat's retry only while selected, visible and reconnecting", async () => {
  resetQueueEditTileTest();
  const useSelected = create<boolean>(() => true);
  vi.spyOn(selection, "useTabBodySelected").mockImplementation(useSelected);
  const release = vi.fn();
  const hold = vi
    .spyOn(remoteSessions, "holdSelectedRemoteDial")
    .mockReturnValue(release);
  await renderRow(LOCAL_FOLDER, null, []);
  const stream = chatHarness.callbacks();
  act(() => useSelected.setState(false));
  act(() => stream.onConnectionStatus("reconnecting", null, null, null));
  expect(hold).not.toHaveBeenCalled();
  act(() => useSelected.setState(true));
  expect(hold).toHaveBeenCalledWith(CHAT_ARTIFACT.hostId, "owner-1");
  act(() => useSelected.setState(false));
  expect(release).toHaveBeenCalledTimes(1);
  act(() => useSelected.setState(true));
  act(() => setDesktopWindowOnScreen(false));
  expect(release).toHaveBeenCalledTimes(2);
  act(() => setDesktopWindowOnScreen(true));
  act(() => stream.onConnectionStatus("open", null, null, null));
  expect(release).toHaveBeenCalledTimes(3);
  act(() => stream.onConnectionStatus("reconnecting", null, null, null));
  cleanup();
  expect(release).toHaveBeenCalledTimes(4);
});

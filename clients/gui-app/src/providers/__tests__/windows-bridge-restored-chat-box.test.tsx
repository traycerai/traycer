import "fake-indexeddb/auto";
import { cleanup, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RestoredCanvasGeometry } from "@/components/epic-canvas/canvas/tile-canvas";
import { StableTileSurfaceHost } from "@/components/epic-canvas/surface-host/stable-tile-surface-host";
import {
  createRestoredChatWindow,
  openTasks,
  PROMPT_ANSWERS,
  RESTORED_EPIC,
  RESTORED_HOST,
  signIn,
  type RestoredChatWindow,
} from "@/providers/__tests__/restored-chat-test-support";

// A native input stands for the editor: its host stack is not under test.
vi.mock("@/components/chat/composer/chat-composer", () => ({
  ChatComposer: () => <textarea aria-label="Message box" />,
}));

let restored: RestoredChatWindow;

beforeEach(async () => {
  // jsdom lays nothing out, and a chat waits for a pane with an area.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 800, 600),
  );
  restored = await createRestoredChatWindow();
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  await restored.close();
});

function messageBox(): Element | null {
  return document.querySelector("[data-restored-chat-composer] textarea");
}

function taskArea() {
  return (
    <>
      <StableTileSurfaceHost renderRecordBody={() => null} />
      <RestoredCanvasGeometry
        epicId={RESTORED_EPIC}
        tabId={restored.savedTile.viewTabId}
      />
    </>
  );
}

it("opens the restored chat's message box before any session answers", async () => {
  restored.start(PROMPT_ANSWERS, taskArea());
  await restored.firstLoadDone();
  signIn();
  await waitFor(() => {
    expect(messageBox()).not.toBeNull();
  });
});

it("opens it also when this computer's id arrives after the tasks", async () => {
  const localHostId = Promise.withResolvers<string | null>();
  restored.start(
    { ...PROMPT_ANSWERS, localHostId: localHostId.promise },
    taskArea(),
  );
  await restored.firstLoadDone();
  signIn();
  await waitFor(() => {
    expect(openTasks()).toEqual([restored.savedTile.viewTabId]);
  });
  expect(messageBox()).toBeNull();

  localHostId.resolve(RESTORED_HOST);
  await waitFor(() => {
    expect(messageBox()).not.toBeNull();
  });
});

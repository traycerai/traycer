/**
 * An agent's name in a reply as a drag source, over the same real path as
 * `agent-reference-chip.test.tsx` with the root's drag sensors around it. A
 * click opens the chat once the computer confirms it; a drag opens a chat only
 * where this window's own copy of the task already answers for it.
 */
import {
  CHAT_A,
  CHAT_A_ID,
  PUBLIC_A,
  answerReference,
  messageIn,
  mocks,
  renderWithChipProviders,
} from "./agent-reference-chip-harness";
import { act, screen, waitFor } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  HOST_ID,
  OPEN_TASK_ID,
  OWNER_KEY,
  answerListWith,
  listedRefRow,
  openEpicListing,
  referencedAgent,
} from "@/components/chat/__tests__/agent-reference-chip-support";
import { dragWithMouse } from "@/components/epic-canvas/dnd/__tests__/drag-gesture-test-support";
import { DragSurface } from "@/components/epic-canvas/dnd/__tests__/drag-surface-test-support";
import type { EpicCanvasDragSourceData } from "@/components/epic-canvas/dnd/dnd";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

const TAB_ID = "tab-open";
const TEAMMATE = "owner-key-b";
const TEAMMATE_PUBLIC_ID = "7c6b5a49-3827-4160-9f5e-4d3c2b1a0f9e";

/** The open task, holding `chats` of the person's own, as this window's. */
function openTask(chats: ReadonlyArray<ChatProjection>): OpenEpicStoreHandle {
  const handle = openEpicListing({ chats });
  act(() => {
    __getOpenEpicRegistryForTests().acquire(OPEN_TASK_ID, () => handle);
  });
  onTestFinished(() => {
    __getOpenEpicRegistryForTests().disposeAll();
  });
  return handle;
}

/** The computer also lists a teammate's chat, under the storage id of `CHAT_A`. */
function listTeammateChat(handle: OpenEpicStoreHandle): void {
  answerListWith(handle, [
    listedRefRow({
      chatId: CHAT_A_ID,
      ownerUserId: TEAMMATE,
      publicId: TEAMMATE_PUBLIC_ID,
      title: "Review the docs",
    }),
  ]);
}

/** A reply in a chat tab of the task. */
function renderReply(handle: OpenEpicStoreHandle, markdown: string) {
  useEpicCanvasStore.getState().openEpicTabWithId(TAB_ID, OPEN_TASK_ID, "Task");
  const onDrag = vi.fn<(source: EpicCanvasDragSourceData | null) => void>();
  renderWithChipProviders(
    <DragSurface onDrag={onDrag}>
      <EpicViewTabContext value={TAB_ID}>
        {messageIn(handle, markdown)}
      </EpicViewTabContext>
    </DragSurface>,
  );
  return onDrag;
}

describe("an agent's name in a reply", () => {
  it("drags the person's own chat, asking and opening nothing", async () => {
    const handle = openTask([CHAT_A]);
    const onDrag = renderReply(handle, `Ask ${CHAT_A_ID} now.`);
    const name = await screen.findByRole("button", { name: CHAT_A.title });

    dragWithMouse(name, document.body);

    expect(onDrag.mock.calls).toMatchObject([
      [
        {
          kind: "sidebar-node",
          epicId: OPEN_TASK_ID,
          viewTabId: TAB_ID,
          hostId: HOST_ID,
          nodeId: CHAT_A_ID,
          ownerUserId: OWNER_KEY,
          chatRow: true,
          rowKind: null,
          jump: undefined,
        },
      ],
    ]);
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it.each([
    { chat: "a teammate's chat", own: [] },
    // The person's copy of the task answers for this storage id with their own.
    {
      chat: "a teammate's chat that shares its id with one of the person's",
      own: [CHAT_A],
    },
  ])("does not drag $chat", async ({ own }) => {
    const handle = openTask(own);
    listTeammateChat(handle);
    const onDrag = renderReply(handle, `Ask ${TEAMMATE_PUBLIC_ID} now.`);
    const name = await screen.findByRole("button", { name: "Review the docs" });

    dragWithMouse(name, document.body);

    expect(onDrag).not.toHaveBeenCalled();
    expect(name.classList).not.toContain("cursor-grab");
  });

  it.each([
    {
      press: "a click",
      open: (user: UserEvent, name: HTMLElement) => user.click(name),
    },
    {
      press: "Enter",
      open: (user: UserEvent, name: HTMLElement) => {
        act(() => name.focus());
        return user.keyboard("[Enter]");
      },
    },
    {
      press: "Space",
      open: (user: UserEvent, name: HTMLElement) => {
        act(() => name.focus());
        return user.keyboard("[Space]");
      },
    },
  ])("still opens its chat on $press", async ({ open }) => {
    answerReference(
      referencedAgent({
        taskId: OPEN_TASK_ID,
        chatId: CHAT_A_ID,
        publicId: PUBLIC_A,
      }),
      {},
    );
    const handle = openTask([CHAT_A]);
    const onDrag = renderReply(handle, `Ask ${CHAT_A_ID} now.`);
    const name = await screen.findByRole("button", { name: CHAT_A.title });

    await open(userEvent.setup(), name);

    await waitFor(() => expect(mocks.openTile).toHaveBeenCalledOnce());
    expect(mocks.openTile.mock.calls[0]?.[0]).toMatchObject({
      node: { id: CHAT_A_ID, type: "chat", hostId: HOST_ID },
    });
    expect(onDrag).not.toHaveBeenCalled();
  });
});

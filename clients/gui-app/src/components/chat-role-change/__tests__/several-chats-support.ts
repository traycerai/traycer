import type {
  ChangeChatRoleResponse,
  PreviewChatRoleChangeResponse,
} from "@traycer/protocol/host/epic/chat-role-change";
import type { ChatRecordSummaryV116 } from "@traycer/protocol/host/epic/chat-records";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, vi } from "vitest";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { openRoleChangeWindow } from "./role-change-rig";
import type { RoleChangeRig } from "./role-change-rig";

export type SupportAnswer = Extract<
  PreviewChatRoleChangeResponse,
  { readonly kind: "supported" }
>;

export function supportAnswer(
  changes: SupportAnswer["changes"],
): SupportAnswer {
  return { kind: "supported", changes: [...changes], undo: true };
}

export async function openTaskChats<T>(
  chats: readonly ChatRecordSummaryV116[],
  renderWindow: (rig: RoleChangeRig, tabId: string) => Promise<T>,
): Promise<T> {
  const rig = await openRoleChangeWindow(chats);
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  await waitFor(() =>
    expect(
      screen.queryByRole("dialog", { name: "What changed in this task" }),
    ).toBeNull(),
  );
  const tabId = useEpicCanvasStore
    .getState()
    .openEpicTabInBackground(rig.epicId, undefined);
  return renderWindow(rig, tabId);
}

export function previewSeveral(
  epicId: string,
  chatIds: readonly string[],
  refused: readonly { readonly chatId: string; readonly reason: string }[],
  along: readonly {
    readonly chatId: string;
    readonly workers: number;
    readonly threadsToBots: number;
    readonly archivedThreadsToBots: number;
    readonly threadsMovedUp: number;
  }[],
): PreviewChatRoleChangeResponse {
  const refusedById = new Map(
    refused.map((each) => [each.chatId, each.reason]),
  );
  const byId = new Map(along.map((each) => [each.chatId, each]));
  return {
    kind: "change",
    epicId,
    mark: "role-change-mark",
    maxChats: 200,
    stopped: null,
    chats: chatIds.map((chatId) => {
      const reason = refusedById.get(chatId);
      if (reason !== undefined)
        return { chatId, status: "refused", reason, connections: [] };
      const values = byId.get(chatId);
      return {
        chatId,
        status: "can-change",
        workers: values?.workers ?? 0,
        threadsToBots: values?.threadsToBots ?? 0,
        archivedThreadsToBots: values?.archivedThreadsToBots ?? 0,
        threadsMovedUp: values?.threadsMovedUp ?? 0,
      };
    }),
  };
}

export function previewIds(rig: RoleChangeRig): readonly (readonly string[])[] {
  return rig.host.asked.map(({ chatIds }) => chatIds);
}

export function previewIdsOnOffice(
  rig: RoleChangeRig,
): readonly (readonly string[])[] {
  return rig.office.asked.map(({ chatIds }) => chatIds);
}

export function stoppedPreview(
  epicId: string,
  chatIds: readonly string[],
  reason: string,
): PreviewChatRoleChangeResponse {
  return {
    kind: "change",
    epicId,
    mark: null,
    maxChats: 200,
    stopped: { reason, connections: [] },
    chats: chatIds.map((chatId) => ({
      chatId,
      status: "refused",
      reason,
      connections: [],
    })),
  };
}

export function changedIds(rig: RoleChangeRig): readonly (readonly string[])[] {
  return rig.host.changeRequests.flatMap((request) =>
    request.kind === "change" ? [request.chatIds] : [],
  );
}

export async function waitForSpokenCount(
  text: string,
  count: number,
): Promise<void> {
  await waitFor(() => {
    const statuses = screen
      .getAllByRole("status")
      .map((status) => status.textContent);
    expect(statuses.join(" | ")).toContain(text);
    const spoken = statuses.filter((status) => status === text);
    expect(spoken).toHaveLength(count);
  });
}

export function resultSeveral(
  chatIds: readonly string[],
  refused: readonly { readonly chatId: string; readonly reason: string }[],
): ChangeChatRoleResponse {
  const byId = new Map(refused.map((each) => [each.chatId, each]));
  return {
    stopped: null,
    results: chatIds.map((chatId) => {
      const refusal = byId.get(chatId);
      return refusal === undefined
        ? { chatId, status: "changed" }
        : {
            chatId,
            status: "refused",
            reason: refusal.reason,
            connections: [],
          };
    }),
    undo: null,
  };
}

export function stoppedResult(
  chatIds: readonly string[],
  refusedChatIds: readonly string[],
  reason: string,
  connections: readonly {
    readonly provider: string;
    readonly kind: "channel" | "trigger" | "conversation";
  }[],
): ChangeChatRoleResponse {
  const refused = new Set(refusedChatIds);
  return {
    stopped: { reason, connections: [...connections] },
    results: chatIds.map((chatId) =>
      refused.has(chatId)
        ? { chatId, status: "refused", reason, connections: [...connections] }
        : { chatId, status: "not-tried" },
    ),
    undo: null,
  };
}

/** Picks the named rows together and chooses one place for the whole press. */
export async function pickAndChoose(
  names: readonly string[],
  place: string,
): Promise<void> {
  pickRows(names, false);
  const first = names[0];
  fireEvent.click(
    screen.getByRole("button", {
      name: names.length === 1 ? `Change to… ${first}` : "Change to…",
    }),
  );
  fireEvent.click(await screen.findByRole("option", { name: place }));
}

export function pickRows(
  names: readonly string[],
  addToSelection: boolean,
): void {
  const first = names[0];
  const others = names.slice(1);
  const row = (name: string): HTMLElement => {
    const matches = screen.getAllByRole("button", { name });
    // The Before row precedes its matching Now row in this window.
    return matches.slice(-1)[0];
  };
  fireEvent.click(row(first), { ctrlKey: addToSelection });
  for (const name of others) fireEvent.click(row(name), { ctrlKey: true });
  if (names.length > 1)
    expect(
      screen
        .getAllByRole("status")
        .some(
          (status) => status.textContent === `${String(names.length)} selected`,
        ),
    ).toBe(true);
}

export function rowIsPressed(name: string): boolean {
  const matches = screen.getAllByRole("button", { name });
  // The Before row precedes its matching Now row in this window.
  return matches.slice(-1)[0].getAttribute("aria-pressed") === "true";
}

export function openWorkersUnder(botName: string): void {
  const group = screen
    .getAllByRole("group", { name: "Now" })
    .find(
      (each) => within(each).queryByRole("button", { name: botName }) !== null,
    );
  if (group === undefined) throw new Error(`missing bot group: ${botName}`);
  fireEvent.click(within(group).getByRole("button", { name: /worker/ }));
}

export async function answerChange(
  rig: RoleChangeRig,
  nextChats: readonly ChatRecordSummaryV116[],
  answer: ChangeChatRoleResponse,
): Promise<void> {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  rig.host.setListChats(nextChats);
  rig.host.respondNext(answer);
  await act(() => vi.advanceTimersByTimeAsync(5_000));
  vi.useRealTimers();
}

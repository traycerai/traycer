import { act, fireEvent, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SkillsRequestResult } from "@traycer-clients/shared/host-client/skills-request";
import { workerChange } from "@/components/chat/__tests__/worker-skill-change-fixture";
import { prepareHarness } from "@/components/chat/segments/__tests__/skill-change-test-support";
import {
  SkillStoreShell,
  unmountSkillsPage,
} from "@/components/settings/skill-store/__tests__/skill-store-test-support";
import { useWorkerSkillChanges } from "@/hooks/skill-store/use-worker-skill-changes";
import {
  __resetDocumentVisibilitySubscribersForTests,
  __setBrowserDocumentHiddenForTests,
} from "@/lib/dom/document-visibility";

const HALF_A_MINUTE = 30 * 1000;
const FIVE_MINUTES = 5 * 60 * 1000;

beforeEach(() => {
  vi.useFakeTimers();
  __setBrowserDocumentHiddenForTests(false);
});

afterEach(() => {
  unmountSkillsPage();
  __setBrowserDocumentHiddenForTests(false);
  __resetDocumentVisibilitySubscribersForTests();
  vi.useRealTimers();
});

/** Lets the time pass, and a moment more: an answer reaches the chat just after it arrives. */
function pass(milliseconds: number): Promise<void> {
  return act(async () => {
    await vi.advanceTimersByTimeAsync(milliseconds);
    await vi.advanceTimersByTimeAsync(1);
  });
}

/** What a bot's chat is given of its workers' changes, read from `shell` while the chat is shown. */
async function chatOver(shell: SkillStoreShell) {
  const harness = prepareHarness(shell);
  const view = renderHook(
    ({ shown }: { readonly shown: boolean }) =>
      useWorkerSkillChanges({
        taskId: "task-1",
        chatId: "chat-bot",
        reading: shown,
      }),
    { wrapper: harness.Wrapper, initialProps: { shown: true } },
  );
  await pass(0);
  return {
    given: () => view.result.current.data ?? [],
    show: async (shown: boolean): Promise<void> => {
      view.rerender({ shown });
      await pass(0);
    },
  };
}

function asked(shell: SkillStoreShell): number {
  return shell.callsTo("worker-changes").length;
}

describe("when a bot's chat asks what its workers changed", () => {
  it("asks for that chat when it is shown, then every half minute, and not while it is put away", async () => {
    const shell = new SkillStoreShell();
    const chat = await chatOver(shell);
    expect(shell.callsTo("worker-changes").map(({ body }) => body)).toEqual([
      { taskId: "task-1", chatId: "chat-bot" },
    ]);

    await pass(HALF_A_MINUTE);
    expect(asked(shell)).toBe(2);

    await chat.show(false);
    await pass(FIVE_MINUTES);
    expect(asked(shell)).toBe(2);

    await chat.show(true);
    expect(asked(shell)).toBe(3);
  });

  it("asks nothing while the window is hidden, and at once when it is back", async () => {
    const shell = new SkillStoreShell();
    await chatOver(shell);

    act(() => __setBrowserDocumentHiddenForTests(true));
    await pass(FIVE_MINUTES);
    expect(asked(shell)).toBe(1);

    act(() => __setBrowserDocumentHiddenForTests(false));
    await pass(0);
    expect(asked(shell)).toBe(2);
  });

  it("asks when the person comes back to a window that stayed in sight, for a chat that is shown", async () => {
    const shell = new SkillStoreShell();
    const chat = await chatOver(shell);

    fireEvent.focus(window);
    await pass(0);
    expect(asked(shell)).toBe(2);

    await chat.show(false);
    fireEvent.focus(window);
    await pass(0);
    expect(asked(shell)).toBe(2);
  });
});

describe("what a bot's chat is given of its workers' changes", () => {
  it("has a new change at the next round, and the ones it had stay the same objects", async () => {
    const shell = new SkillStoreShell();
    shell.workerChanges = [workerChange("notes", 1)];
    const chat = await chatOver(shell);
    const first = chat.given();
    expect(first).toEqual([workerChange("notes", 1)]);

    await pass(HALF_A_MINUTE);
    expect(asked(shell)).toBe(2);
    expect(chat.given()).toBe(first);

    shell.workerChanges = [workerChange("notes", 1), workerChange("drafts", 2)];
    await pass(HALF_A_MINUTE);
    expect(chat.given()).toEqual(shell.workerChanges);
    expect(chat.given()[0]).toBe(first[0]);
  });

  it.each<readonly [string, SkillsRequestResult]>([
    ["cannot be reached", { kind: "no_response" }],
    [
      "is older and has no such read",
      { kind: "answered", status: 404, text: null },
    ],
  ])(
    "is nothing while the server %s, and what it had stays",
    async (_what, failure) => {
      const shell = new SkillStoreShell();
      shell.workerChanges = [workerChange("notes", 1)];
      shell.failing.set("worker-changes", failure);
      const chat = await chatOver(shell);
      expect(asked(shell)).toBe(1);
      expect(chat.given()).toEqual([]);

      shell.failing.delete("worker-changes");
      await pass(HALF_A_MINUTE);
      const read = chat.given();
      expect(read).toHaveLength(1);

      shell.failing.set("worker-changes", failure);
      await pass(HALF_A_MINUTE);
      expect(asked(shell)).toBe(3);
      expect(chat.given()).toBe(read);
    },
  );
});

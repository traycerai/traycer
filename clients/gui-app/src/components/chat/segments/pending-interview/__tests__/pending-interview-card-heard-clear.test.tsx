/**
 * The pending interview card in a desktop window that hears another window's
 * Clear local app state. Owner rulings: "All windows show the clear" and, for
 * unsent drafts, "Clear them in every window". The REAL card over the real
 * interview draft store, loaded as the window loads it and served by a main
 * process the clear runs in.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { InterviewQuestion } from "@traycer/protocol/persistence/epic/schemas";
import { DesktopStateTestMain } from "@/lib/persist/__tests__/desktop-state-test-bridge";
import { launchDesktopDraftWindow } from "@/lib/persist/__tests__/desktop-draft-window";
import { epic1Chat } from "@/lib/drafts/__tests__/epic-1-chat";

// Slightly longer than the card's ~110ms highlight-then-advance window.
const ADVANCE_MS = 200;

function singleSelect(
  id: string,
  question: string,
  labels: ReadonlyArray<string>,
): InterviewQuestion {
  return {
    questionId: id,
    question,
    header: null,
    options: labels.map((label) => ({
      label,
      description: null,
      preview: null,
    })),
    multiSelect: false,
    allowsCustomAnswer: null,
  };
}

let main: DesktopStateTestMain | null = null;
let cleanup: () => void = () => {};

beforeEach(() => {
  window.localStorage.clear();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(async () => {
  cleanup();
  vi.useRealTimers();
  await main?.close();
  main = null;
});

/** A window showing the card for `questions`, loaded over a main process. */
async function openCard(questions: ReadonlyArray<InterviewQuestion>) {
  const clearing = await DesktopStateTestMain.create();
  main = clearing;
  await launchDesktopDraftWindow(clearing, "w2", null);
  const rtl = await import("@testing-library/react");
  const { PendingInterviewCard } =
    await import("@/components/chat/segments/pending-interview/pending-interview-card");
  const { TooltipProvider } = await import("@/components/ui/tooltip");
  const { readInterviewDraftSnapshot } =
    await import("@/stores/composer/interview-draft-store");
  cleanup = rtl.cleanup;
  rtl.render(
    <TooltipProvider>
      <PendingInterviewCard
        epicId="epic-1"
        chatId="chat-1"
        blockId="interview-1"
        questions={questions}
        isActive
        isBusy={false}
        onSubmit={vi.fn()}
        onSkip={null}
        navigationHighlighted={false}
      />
    </TooltipProvider>,
  );
  return {
    ...rtl,
    stored: () =>
      readInterviewDraftSnapshot(epic1Chat("chat-1"), "interview-1"),
    clearInAnotherWindow: () =>
      rtl.act(async () => {
        await clearing.service.clear({ requestId: "clear" });
      }),
  };
}

it("empties a typed answer when its window hears another window's Clear, and its next keystroke brings none back", async () => {
  const card = await openCard([
    singleSelect("q", "Question?", ["Alpha", "Beta"]),
  ]);
  card.fireEvent.click(
    card.screen.getByRole("button", { name: "Type your answer" }),
  );
  card.fireEvent.change(
    card.screen.getByRole("textbox", { name: "Type your answer" }),
    { target: { value: "before the clear" } },
  );
  expect(card.stored()?.answers[0]?.otherText).toBe("before the clear");

  await card.clearInAnotherWindow();

  expect(card.stored()).toBeNull();
  expect(
    card.screen.queryByRole("textbox", { name: "Type your answer" }),
  ).toBeNull();
  card.fireEvent.click(
    card.screen.getByRole("button", { name: "Type your answer" }),
  );
  card.fireEvent.change(
    card.screen.getByRole("textbox", { name: "Type your answer" }),
    { target: { value: "after" } },
  );
  expect(card.stored()?.answers[0]?.otherText).toBe("after");
});

it("writes nothing back when a pick's advance fires after its window hears another window's Clear", async () => {
  const card = await openCard([
    singleSelect("q1", "First question?", ["Alpha", "Beta"]),
    singleSelect("q2", "Second question?", ["Gamma"]),
  ]);
  card.fireEvent.click(card.screen.getByRole("button", { name: "1. Alpha" }));
  expect(card.stored()?.answers[0]?.selected).toEqual(["Alpha"]);

  await card.clearInAnotherWindow();
  card.act(() => {
    vi.advanceTimersByTime(ADVANCE_MS);
  });

  expect(card.screen.getByText("First question?")).toBeTruthy();
  expect(card.stored()).toBeNull();
});

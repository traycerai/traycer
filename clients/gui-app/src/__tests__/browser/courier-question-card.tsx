import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { InterviewQuestion } from "@traycer/protocol/persistence/epic/schemas";
import { CourierQuestionCard } from "@/components/courier/courier-pending-cards";
import { TooltipProvider } from "@/components/ui/tooltip";
import "@/lib/theme-applier";
import "@/index.css";
import "@/components/layout/shell/mobile-shell-touch-targets.css";

/**
 * A BOT'S QUESTION CARD, in real Chrome.
 *
 * The real `CourierQuestionCard` at the foot of a column as a chat tile holds
 * it: the card grows up from the message box. `?options=<n>` sets how many
 * described choices the question has; with described choices it is the list
 * card, not chips. `window.__questionProbe.answers` reads back what a press
 * answered and `skips` how often Skip was pressed.
 */
interface QuestionProbe {
  readonly answers: string[];
  skips: number;
}

declare global {
  interface Window {
    __questionProbe?: QuestionProbe;
  }
}

const COUNT = Number(
  new URLSearchParams(window.location.search).get("options") ?? "3",
);

const QUESTION: InterviewQuestion = {
  questionId: "question-1",
  question: "Which of these should the bot work on first?",
  header: "Next job",
  allowsCustomAnswer: true,
  multiSelect: false,
  options: Array.from({ length: COUNT }, (_, index) => ({
    label: `Option ${String(index + 1)}`,
    preview: null,
    description: `What option ${String(index + 1)} would do, in a sentence long enough to wrap on a narrow phone screen.`,
  })),
};

const probe: QuestionProbe = { answers: [], skips: 0 };
window.__questionProbe = probe;

export function Fixture(): ReactNode {
  return (
    <TooltipProvider>
      <div className="flex h-safe-dvh w-full flex-col justify-end bg-background text-foreground">
        <div className="flex min-h-0 flex-1 items-start p-4 text-ui-sm text-muted-foreground">
          The conversation above the card.
        </div>
        <div className="shrink-0 px-4 pb-4">
          <CourierQuestionCard
            blockId="block-1"
            navigationHighlighted={false}
            highlightGeneration={0}
            question={QUESTION}
            isBusy={false}
            onAnswer={(answers) => {
              probe.answers.push(answers[0].values[0]);
            }}
            onSkip={() => {
              probe.skips += 1;
            }}
            onSomethingElse={() => undefined}
          />
        </div>
      </div>
    </TooltipProvider>
  );
}

const root = document.getElementById("root");
if (root === null) throw new Error("question card fixture root missing");
createRoot(root).render(<Fixture />);

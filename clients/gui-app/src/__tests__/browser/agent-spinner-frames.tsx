import type { ReactElement, ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { cn } from "@/lib/utils";
import "@/index.css";

/**
 * The production `AgentSpinningDots` in the places a spinner sits, each beside
 * a REFERENCE: the same place holding one box with the glyph as its only text
 * node, which is what the spinner has to look and copy like.
 * `browser-tests/agent-spinner-frames.spec.ts` writes the reference's glyph to
 * match the frame the spinner shows and compares the two.
 */
interface Context {
  readonly name: string;
  readonly spinnerClassName: string | undefined;
  readonly place: (spinner: ReactNode) => ReactElement;
}

function inSentence(spinner: ReactNode): ReactElement {
  return <p data-sentence="">Running {spinner} tool</p>;
}

const CONTEXTS: ReadonlyArray<Context> = [
  {
    name: "status-glyph",
    spinnerClassName: undefined,
    place: (spinner) => (
      <span className="inline-flex size-3.5 shrink-0 items-center justify-center">
        {spinner}
      </span>
    ),
  },
  {
    name: "flex-row-size-3",
    spinnerClassName: "size-3",
    place: (spinner) => (
      <div className="flex items-center gap-1">
        {spinner}
        <span>Sending</span>
      </div>
    ),
  },
  { name: "sentence", spinnerClassName: undefined, place: inSentence },
  { name: "sentence-size-3", spinnerClassName: "size-3", place: inSentence },
];

export function Fixture(): ReactElement {
  return (
    <main className="flex flex-col items-start bg-background text-foreground">
      {CONTEXTS.map((context) => (
        <div key={context.name}>
          <div
            data-testid={`${context.name}-spinner`}
            className="h-10 w-48 p-2"
          >
            {context.place(
              <AgentSpinningDots
                className={context.spinnerClassName}
                testId="box"
                variant="dots"
              />,
            )}
          </div>
          <div
            data-testid={`${context.name}-reference`}
            className="h-10 w-48 p-2"
          >
            {context.place(
              <span
                data-testid="box"
                aria-hidden="true"
                className={cn(
                  "inline-flex h-3.5 min-w-3.5 shrink-0 items-center justify-center whitespace-pre font-mono text-code font-normal leading-none tabular-nums text-current",
                  context.spinnerClassName,
                )}
                style={{ width: "1ch" }}
              >
                ⠋
              </span>,
            )}
          </div>
        </div>
      ))}
    </main>
  );
}

const root = document.getElementById("root");
if (root === null) throw new Error("missing #root");
createRoot(root).render(<Fixture />);

import { cloneElement, isValidElement } from "react";
import type { ReactElement, ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { StatusGlyph } from "@/components/notifications/status-glyph";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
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
  readonly spinner: ReactNode;
  readonly reference: ReactNode;
}

function referenceBox(className: string | undefined): ReactElement {
  return (
    <span
      data-testid="box"
      aria-hidden="true"
      className={cn(
        "inline-flex h-3.5 min-w-3.5 shrink-0 items-center justify-center whitespace-pre font-mono text-code font-normal leading-none tabular-nums text-current",
        className,
      )}
      style={{ width: "1ch" }}
    >
      ⠋
    </span>
  );
}

/** A place that takes its spinner as a child, filled once with each box. */
function context(
  name: string,
  spinnerClassName: string | undefined,
  place: (box: ReactNode) => ReactElement,
): Context {
  return {
    name,
    spinner: place(
      <AgentSpinningDots
        className={spinnerClassName}
        testId="box"
        variant="dots"
      />,
    ),
    reference: place(referenceBox(spinnerClassName)),
  };
}

/**
 * `StatusGlyph` draws its own spinner, so the reference is the element it
 * returns with the reference box in the spinner's stead.
 */
function statusGlyphContext(): Context {
  const glyph = StatusGlyph({
    status: "running",
    className: "size-3.5",
    testId: "box",
    label: null,
  });
  if (!isValidElement<{ readonly children: ReactNode }>(glyph)) {
    throw new Error("StatusGlyph returned no element");
  }
  return {
    name: "status-glyph",
    spinner: glyph,
    reference: cloneElement(glyph, { children: referenceBox(undefined) }),
  };
}

function inSentence(box: ReactNode): ReactElement {
  return <p data-sentence="">Running {box} tool</p>;
}

/** A button with a label and a pending spinner, as the link code sign-in has. */
function inButton(size: "default" | "sm"): (box: ReactNode) => ReactElement {
  return (box) => (
    <Button size={size} variant="outline">
      Sign in
      {box}
    </Button>
  );
}

const CONTEXTS: ReadonlyArray<Context> = [
  statusGlyphContext(),
  context("flex-row-size-3", "size-3", (box) => (
    <div className="flex items-center gap-1">
      {box}
      <span>Sending</span>
    </div>
  )),
  context("sentence", undefined, inSentence),
  context("sentence-size-3", "size-3", inSentence),
  context("button", "ml-1.5", inButton("default")),
  context("button-sm", "ml-1.5", inButton("sm")),
  // `ghost`: an `outline` corner's anti-aliasing differs between these two page positions, whatever the button holds.
  context("icon-button", undefined, (box) => (
    <Button size="icon" variant="ghost" aria-label="Sending">
      {box}
    </Button>
  )),
  context("text-center", undefined, (box) => (
    <p data-sentence="" className="text-center">
      Running {box} tool
    </p>
  )),
  context("text-right", undefined, (box) => (
    <p data-sentence="" className="text-right">
      Running {box} tool
    </p>
  )),
  context("sentence-rtl", undefined, (box) => (
    <p data-sentence="" dir="rtl">
      Running {box} tool
    </p>
  )),
];

export function Fixture(): ReactElement {
  // Wrapped so every place is in the viewport: a spinner out of view takes
  // no ticks.
  return (
    <main className="flex flex-wrap items-start bg-background text-foreground">
      {CONTEXTS.map(({ name, spinner, reference }) => (
        <div key={name}>
          <div data-testid={`${name}-spinner`} className="h-12 w-48 p-2">
            {spinner}
          </div>
          <div data-testid={`${name}-reference`} className="h-12 w-48 p-2">
            {reference}
          </div>
        </div>
      ))}
    </main>
  );
}

const root = document.getElementById("root");
if (root === null) throw new Error("missing #root");
createRoot(root).render(<Fixture />);

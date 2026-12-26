import { createElement, Profiler, type ReactNode } from "react";
import { onTestFinished } from "vitest";

const commitSamplers = new Set<() => void>();

function sampleCommit(): void {
  for (const sample of commitSamplers) sample();
}

/**
 * Wraps the rendered tree outside every provider so `drawnFromNow` samples
 * synchronously at the end of every React commit, including consecutive
 * commits without yielding.
 */
export function RecordCommits(props: {
  readonly children: ReactNode;
}): ReactNode {
  return createElement(
    Profiler,
    { id: "drawn-from-now", onRender: sampleCommit },
    props.children,
  );
}

/**
 * What `read` gives now, and every different value it gives after each React
 * commit (via `RecordCommits`) or DOM mutation.
 */
export function drawnFromNow(read: () => string): readonly string[] {
  const drawn = [read()];
  const sample = (): void => {
    const now = read();
    if (drawn.at(-1) !== now) drawn.push(now);
  };
  commitSamplers.add(sample);
  const page = new MutationObserver(sample);
  page.observe(document.body, {
    attributes: true,
    childList: true,
    characterData: true,
    subtree: true,
  });
  onTestFinished(() => {
    commitSamplers.delete(sample);
    page.disconnect();
  });
  return drawn;
}

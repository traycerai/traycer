import "../../../../__tests__/test-browser-apis";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useBackgroundTranscript } from "@/hooks/chats/use-background-transcript";
import type { TranscriptIndex } from "@/stores/chats/transcript-window";
import {
  background,
  COMPLETE,
  focused,
  installIdleQueue,
  removeIdleQueue,
  settle,
} from "@/stores/chats/__tests__/background-transcript-fixtures";

beforeEach(installIdleQueue);
afterEach(() => {
  cleanup();
  removeIdleQueue();
});

interface Props {
  readonly other: TranscriptIndex | null;
  readonly shown: boolean;
}

function mountHook(initialProps: Props) {
  const run = background(focused(COMPLETE));
  const hook = renderHook(
    (props: Props) =>
      useBackgroundTranscript({
        store: run.screenStore,
        transcripts: run.transcripts,
        ...props,
      }),
    { initialProps },
  );
  return { run, hook };
}

function idleAfter(change: () => void): void {
  act(() => {
    change();
  });
  act(() => {
    settle();
  });
}

describe("useBackgroundTranscript", () => {
  it("opens nothing until the list says it has drawn", () => {
    const { run, hook } = mountHook({ other: "detailed", shown: true });
    idleAfter(() => undefined);
    expect(run.open).not.toHaveBeenCalled();

    idleAfter(hook.result.current);
    expect(run.open.mock.calls).toEqual([["detailed"]]);
  });

  it("opens nothing for a chat with one view", () => {
    const { run, hook } = mountHook({ other: null, shown: true });
    idleAfter(hook.result.current);
    expect(run.open).not.toHaveBeenCalled();
  });

  it("lets the loaded rows go when the chat is no longer shown", () => {
    const { run, hook } = mountHook({ other: "detailed", shown: true });
    idleAfter(hook.result.current);
    act(() => {
      run.becomeReady();
    });
    // jsdom's screen is taller than the chat's four rows.
    expect(run.releases).toHaveLength(4);
    for (const release of run.releases) expect(release).not.toHaveBeenCalled();

    act(() => {
      hook.rerender({ other: "detailed", shown: false });
    });
    for (const release of run.releases) expect(release).toHaveBeenCalledOnce();
  });
});

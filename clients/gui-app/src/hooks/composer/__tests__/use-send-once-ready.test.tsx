import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  sendDraftOnceReady,
  useSendOnceReady,
} from "@/hooks/composer/use-send-once-ready";
import {
  createComposerToolbarStore,
  type ComposerToolbarStore,
} from "@/stores/composer/composer-toolbar-store";

/** The longest a composer may take to open before the message is left to the person. */
const READY_WITHIN_MS = 30_000;

function toolbar(): ComposerToolbarStore {
  return createComposerToolbarStore({
    purpose: "run",
    reasoningFallback: "model-default",
    seedKey: "send-once-ready",
    values: {
      ultracode: false,
      permission: "auto",
      selection: {
        harnessId: "claude",
        modelSlug: "claude-sonnet",
        profileId: null,
      },
      reasoning: "medium",
      serviceTier: "",
    },
    onSettingsChange: null,
    chatLineCarriesAutoMode: null,
    ultracodeCarried: false,
    hostId: null,
  });
}

interface Composer {
  readonly draftId: string | null;
  readonly ready: boolean;
}

function mountComposer(first: Composer, toolbarStore: ComposerToolbarStore) {
  const sent: string[] = [];
  const view = renderHook(
    (composer: Composer) =>
      useSendOnceReady({
        draftId: composer.draftId,
        toolbarStore,
        ready: composer.ready,
        send: () => {
          sent.push(toolbarStore.getState().permission);
        },
      }),
    { initialProps: first },
  );
  return { sent, becomes: (next: Composer) => view.rerender(next) };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useSendOnceReady", () => {
  it("sends only once its composer is ready, and only once", () => {
    const store = toolbar();
    sendDraftOnceReady("draft-waits", "auto");
    const composer = mountComposer(
      { draftId: "draft-waits", ready: false },
      store,
    );
    expect(composer.sent).toEqual([]);

    act(() => composer.becomes({ draftId: "draft-waits", ready: true }));
    expect(composer.sent).toHaveLength(1);

    act(() => composer.becomes({ draftId: "draft-waits", ready: false }));
    act(() => composer.becomes({ draftId: "draft-waits", ready: true }));
    expect(composer.sent).toHaveLength(1);
  });

  it("sends under the permission the person chose, not the composer's own", () => {
    const store = toolbar();
    expect(store.getState().permission).toBe("auto");
    sendDraftOnceReady("draft-permission", "full_access");
    const composer = mountComposer(
      { draftId: "draft-permission", ready: true },
      store,
    );

    expect(composer.sent).toEqual(["full_access"]);
  });

  it("asked after the composer is ready sends as well", () => {
    const store = toolbar();
    const composer = mountComposer(
      { draftId: "draft-late-ask", ready: true },
      store,
    );
    expect(composer.sent).toEqual([]);

    act(() => sendDraftOnceReady("draft-late-ask", "auto"));
    expect(composer.sent).toEqual(["auto"]);
  });

  it("does not send a message asked more than 30 s ago, now or when it is ready later", () => {
    const store = toolbar();
    sendDraftOnceReady("draft-stale", "auto");
    vi.advanceTimersByTime(READY_WITHIN_MS + 1);
    const composer = mountComposer(
      { draftId: "draft-stale", ready: true },
      store,
    );
    expect(composer.sent).toEqual([]);

    act(() => composer.becomes({ draftId: "draft-stale", ready: false }));
    vi.advanceTimersByTime(READY_WITHIN_MS);
    act(() => composer.becomes({ draftId: "draft-stale", ready: true }));
    expect(composer.sent).toEqual([]);
  });

  it("sends a message that is ready exactly at 30 s", () => {
    const store = toolbar();
    sendDraftOnceReady("draft-in-time", "auto");
    vi.advanceTimersByTime(READY_WITHIN_MS);
    const composer = mountComposer(
      { draftId: "draft-in-time", ready: true },
      store,
    );

    expect(composer.sent).toEqual(["auto"]);
  });

  it("leaves another draft's composer alone", () => {
    const store = toolbar();
    sendDraftOnceReady("draft-asked", "auto");
    const other = mountComposer({ draftId: "draft-other", ready: true }, store);
    const noDraft = mountComposer({ draftId: null, ready: true }, store);

    expect(other.sent).toEqual([]);
    expect(noDraft.sent).toEqual([]);

    const asked = mountComposer({ draftId: "draft-asked", ready: true }, store);
    expect(asked.sent).toEqual(["auto"]);
  });
});

describe("sendDraftOnceReady", () => {
  it("asks for each draft separately", () => {
    const store = toolbar();
    sendDraftOnceReady("draft-one", "auto");
    sendDraftOnceReady("draft-two", "full_access");
    const two = mountComposer({ draftId: "draft-two", ready: true }, store);
    const one = mountComposer({ draftId: "draft-one", ready: true }, store);

    expect(two.sent).toEqual(["full_access"]);
    expect(one.sent).toEqual(["auto"]);
  });
});

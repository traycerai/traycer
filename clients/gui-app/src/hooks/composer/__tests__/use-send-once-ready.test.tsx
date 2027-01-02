import { act, cleanup, renderHook } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HOST_OWNER_CHANGED_MESSAGE, pressedHost } from "@/lib/host/host-owner";
import {
  installHostDirectoryRows,
  resetHostDirectoryRows,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import type { ComposerDictationControl } from "@/components/home/toolbar/composer-mic-button";
import type { VoiceDictationState } from "@/hooks/composer/use-voice-dictation";
import {
  forgetAskedSend,
  hasPendingDictation,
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

function dictationControl(
  state: VoiceDictationState,
): ComposerDictationControl {
  return {
    state,
    onToggle: () => undefined,
    onStop: () => undefined,
    onCancel: () => undefined,
    getStream: () => null,
  };
}

interface Composer {
  readonly draftId: string | null;
  readonly ready: boolean;
  readonly dictating: boolean;
}

function mountComposer(first: Composer, toolbarStore: ComposerToolbarStore) {
  const sent: string[] = [];
  const view = renderHook(
    (composer: Composer) =>
      useSendOnceReady({
        draftId: composer.draftId,
        toolbarStore,
        ready: composer.ready,
        dictating: composer.dictating,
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
    sendDraftOnceReady("draft-waits", "auto", pressedHost("host-1"));
    const composer = mountComposer(
      { draftId: "draft-waits", ready: false, dictating: false },
      store,
    );
    expect(composer.sent).toEqual([]);

    act(() =>
      composer.becomes({
        draftId: "draft-waits",
        ready: true,
        dictating: false,
      }),
    );
    expect(composer.sent).toHaveLength(1);

    act(() =>
      composer.becomes({
        draftId: "draft-waits",
        ready: false,
        dictating: false,
      }),
    );
    act(() =>
      composer.becomes({
        draftId: "draft-waits",
        ready: true,
        dictating: false,
      }),
    );
    expect(composer.sent).toHaveLength(1);
  });

  it("sends under the permission the person chose, not the composer's own", () => {
    const store = toolbar();
    expect(store.getState().permission).toBe("auto");
    sendDraftOnceReady(
      "draft-permission",
      "full_access",
      pressedHost("host-1"),
    );
    const composer = mountComposer(
      { draftId: "draft-permission", ready: true, dictating: false },
      store,
    );

    expect(composer.sent).toEqual(["full_access"]);
  });

  it("asked after the composer is ready sends as well", () => {
    const store = toolbar();
    const composer = mountComposer(
      { draftId: "draft-late-ask", ready: true, dictating: false },
      store,
    );
    expect(composer.sent).toEqual([]);

    act(() =>
      sendDraftOnceReady("draft-late-ask", "auto", pressedHost("host-1")),
    );
    expect(composer.sent).toEqual(["auto"]);
  });

  it("does not send a message asked more than 30 s ago, now or when it is ready later", () => {
    const store = toolbar();
    sendDraftOnceReady("draft-stale", "auto", pressedHost("host-1"));
    vi.advanceTimersByTime(READY_WITHIN_MS + 1);
    const composer = mountComposer(
      { draftId: "draft-stale", ready: true, dictating: false },
      store,
    );
    expect(composer.sent).toEqual([]);

    act(() =>
      composer.becomes({
        draftId: "draft-stale",
        ready: false,
        dictating: false,
      }),
    );
    vi.advanceTimersByTime(READY_WITHIN_MS);
    act(() =>
      composer.becomes({
        draftId: "draft-stale",
        ready: true,
        dictating: false,
      }),
    );
    expect(composer.sent).toEqual([]);
  });

  it("sends a message that is ready exactly at 30 s", () => {
    const store = toolbar();
    sendDraftOnceReady("draft-in-time", "auto", pressedHost("host-1"));
    vi.advanceTimersByTime(READY_WITHIN_MS);
    const composer = mountComposer(
      { draftId: "draft-in-time", ready: true, dictating: false },
      store,
    );

    expect(composer.sent).toEqual(["auto"]);
  });

  it("never sends a changed draft, and still sends another draft's waiting message", () => {
    const store = toolbar();
    sendDraftOnceReady("draft-changed", "auto", pressedHost("host-1"));
    sendDraftOnceReady("draft-kept", "full_access", pressedHost("host-1"));
    const changed = mountComposer(
      { draftId: "draft-changed", ready: false, dictating: false },
      store,
    );

    act(() => forgetAskedSend("draft-changed"));
    act(() =>
      changed.becomes({
        draftId: "draft-changed",
        ready: true,
        dictating: false,
      }),
    );
    const kept = mountComposer(
      { draftId: "draft-kept", ready: true, dictating: false },
      store,
    );

    expect(changed.sent).toEqual([]);
    expect(kept.sent).toEqual(["full_access"]);
  });

  it.each([
    {
      outcome: "after dictation settles back before the composer is ready",
      steps: [
        { ready: false, dictating: true },
        { ready: false, dictating: false },
        { ready: true, dictating: false },
      ],
    },
    {
      outcome:
        "when the composer becomes ready while dictation is still active",
      steps: [
        { ready: false, dictating: true },
        { ready: true, dictating: true },
        { ready: true, dictating: false },
      ],
    },
  ])(
    "forgets a waiting send as soon as dictation starts, and never sends $outcome",
    ({ steps }) => {
      const store = toolbar();
      sendDraftOnceReady("draft-dictated", "auto", pressedHost("host-1"));
      const composer = mountComposer(
        { draftId: "draft-dictated", ready: false, dictating: false },
        store,
      );

      for (const step of steps) {
        act(() => composer.becomes({ draftId: "draft-dictated", ...step }));
      }

      expect(composer.sent).toEqual([]);
    },
  );

  it("leaves another draft's composer alone", () => {
    const store = toolbar();
    sendDraftOnceReady("draft-asked", "auto", pressedHost("host-1"));
    const other = mountComposer(
      { draftId: "draft-other", ready: true, dictating: false },
      store,
    );
    const noDraft = mountComposer(
      { draftId: null, ready: true, dictating: false },
      store,
    );

    expect(other.sent).toEqual([]);
    expect(noDraft.sent).toEqual([]);

    const asked = mountComposer(
      { draftId: "draft-asked", ready: true, dictating: false },
      store,
    );
    expect(asked.sent).toEqual(["auto"]);
  });
});

describe("sendDraftOnceReady", () => {
  it("asks for each draft separately", () => {
    const store = toolbar();
    sendDraftOnceReady("draft-one", "auto", pressedHost("host-1"));
    sendDraftOnceReady("draft-two", "full_access", pressedHost("host-1"));
    const two = mountComposer(
      { draftId: "draft-two", ready: true, dictating: false },
      store,
    );
    const one = mountComposer(
      { draftId: "draft-one", ready: true, dictating: false },
      store,
    );

    expect(two.sent).toEqual(["full_access"]);
    expect(one.sent).toEqual(["auto"]);
  });
});

describe("hasPendingDictation", () => {
  it.each<{
    readonly state: VoiceDictationState | null;
    readonly dictationSessionOpen: boolean;
    readonly expected: boolean;
  }>([
    { state: "requesting", dictationSessionOpen: false, expected: true },
    { state: "recording", dictationSessionOpen: false, expected: true },
    { state: "transcribing", dictationSessionOpen: false, expected: true },
    { state: "idle", dictationSessionOpen: true, expected: true },
    { state: "error", dictationSessionOpen: true, expected: true },
    { state: null, dictationSessionOpen: true, expected: true },
    { state: "idle", dictationSessionOpen: false, expected: false },
    { state: "error", dictationSessionOpen: false, expected: false },
    { state: null, dictationSessionOpen: false, expected: false },
  ])(
    "returns $expected for state=$state and sessionOpen=$dictationSessionOpen",
    ({ state, dictationSessionOpen, expected }) => {
      expect(
        hasPendingDictation({
          dictationControl: state === null ? null : dictationControl(state),
          dictationSessionOpen,
        }),
      ).toBe(expected);
    },
  );
});

describe("useSendOnceReady when its computer changes owner first", () => {
  const PERSONAL = sandboxHostEntry("host-1", null);
  const TEAM = sandboxHostEntry("host-1", { id: "team-1", name: "Team" });

  afterEach(() => {
    resetHostDirectoryRows();
    toast.dismiss();
  });

  function readyAfter(draftId: string, row: typeof PERSONAL) {
    installHostDirectoryRows([PERSONAL]);
    sendDraftOnceReady(draftId, "auto", pressedHost("host-1"));
    const composer = mountComposer(
      { draftId, ready: false, dictating: false },
      toolbar(),
    );
    installHostDirectoryRows([row]);
    act(() => composer.becomes({ draftId, ready: true, dictating: false }));
    return composer;
  }

  it("leaves the message in its draft and says why, also when it is ready again", () => {
    const warn = vi.spyOn(toast, "warning");
    const composer = readyAfter("draft-moved", TEAM);
    expect(composer.sent).toEqual([]);
    expect(warn.mock.calls.map(([line]) => line)).toEqual([
      HOST_OWNER_CHANGED_MESSAGE,
    ]);

    for (const ready of [false, true])
      act(() =>
        composer.becomes({ draftId: "draft-moved", ready, dictating: false }),
      );
    expect(composer.sent).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("sends when the owner is the same", () => {
    expect(readyAfter("draft-same", PERSONAL).sent).toEqual(["auto"]);
  });
});

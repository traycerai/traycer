import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import {
  openLandingStagedTerminal,
  startPickedTerminal,
  type StagedSandboxRunner,
} from "@/components/composer/use-staged-sandbox-send";
import {
  readStagedSandbox,
  savedComposerCreate,
  takeComposerStage,
  useStagedSandboxStore,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useLandingPanelStore } from "@/stores/home/landing-panel-store";
import {
  composerSurfaceKey,
  newConversationSurfaceKey,
} from "@/stores/host/surface-host-selection-store";
import {
  persistKey,
  recordMapStoragePrefix,
  STORE_KEYS,
} from "@/lib/persist/keys";
import { reloadStagedSandboxStore } from "@/stores/composer/__tests__/reload-staged-sandbox-store";
import { runStagedSandbox } from "@/lib/sandboxes/staged-sandbox-run";
import { useLandingReturnedSandbox } from "@/hooks/sandboxes/use-returned-sandbox-stage";
import { act, renderHook } from "@testing-library/react";
import {
  NEW_HOST_ID,
  PERSONAL_NEW,
  SANDBOX_ID,
  created,
  harness,
  type RunHarness,
} from "./staged-sandbox-run-harness";

const SURFACE = composerSurfaceKey("window-1");
const OTHER_WINDOW = composerSurfaceKey("window-2");
const OTHER_HOST: StagedSandboxTarget = {
  kind: "existing",
  hostId: "host-other",
  sandboxId: "sbx-other",
  name: "other-box",
  configuration: { kind: "personal" },
  verb: "resume",
};

let run: RunHarness;
let runs: Promise<void>[];

/** The first create's answer never arrives; every later one is accepted. */
function newRun(): RunHarness {
  let answers = 0;
  return harness(
    {
      createSandbox: () => {
        answers += 1;
        return answers === 1
          ? Promise.reject(new Error("connection lost"))
          : created;
      },
    },
    true,
    Date.now(),
  );
}

const runner: StagedSandboxRunner = (surfaceKey, fresh, request) => {
  runs.push(runStagedSandbox(surfaceKey, fresh, request, run.deps));
};

beforeEach(() => {
  localStorage.clear();
  useStagedSandboxStore.setState({ bySurface: {} });
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  useLandingPanelStore.getState().resetForTests();
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "u1", username: "ada" },
  });
  run = newRun();
  runs = [];
});

afterEach(() => {
  run.directory.dispose();
});

/** The Open terminal press on the start page's staged sandbox. */
function pressOpenTerminal(): string {
  return openLandingStagedTerminal(SURFACE, SURFACE, runner).kind;
}

async function finished(): Promise<void> {
  await Promise.all(runs);
}

function createKeys(): Array<string | null> {
  return run.auth.requests.map((request) => request.clientRequestId);
}

describe("an Open terminal pressed on a staged New sandbox", () => {
  it.each([true, false])(
    "keeps a lost Open through an unrelated terminal, and reuses the key on the same pick in a new window only for a draft (draft owned %s)",
    async (draftOwned) => {
      if (draftOwned) {
        const draftId = useLandingDraftStore.getState().createDraft(null);
        useLandingDraftStore.setState({ activeDraftId: draftId });
      }
      useStagedSandboxStore.getState().stage(SURFACE, PERSONAL_NEW);
      expect(pressOpenTerminal()).toBe("taken");
      await finished();
      const [first] = createKeys();
      expect(first).toBeTruthy();

      await reloadStagedSandboxStore();
      expect(pressOpenTerminal()).toBe("not-taken");
      expect(createKeys()).toEqual([first]);
      const task = newConversationSurfaceKey("epic-1");
      useStagedSandboxStore.getState().stage(task, PERSONAL_NEW);
      expect(readStagedSandbox(task)?.clientRequestId).toBeNull();
      useStagedSandboxStore.getState().clear(task);
      useStagedSandboxStore.getState().stage(OTHER_WINDOW, PERSONAL_NEW);
      expect(
        openLandingStagedTerminal(OTHER_WINDOW, OTHER_WINDOW, runner).kind,
      ).toBe("taken");
      await finished();

      if (draftOwned) {
        expect(createKeys()).toEqual([first, first]);
      } else {
        expect(createKeys()).toHaveLength(2);
        expect(createKeys()[1]).not.toBe(first);
        useStagedSandboxStore.getState().stage(SURFACE, PERSONAL_NEW);
        expect(pressOpenTerminal()).toBe("taken");
        await finished();
        expect(createKeys()[2]).toBe(first);
      }
    },
  );

  it.each(["pick again", "press +"] as const)(
    "rejoins the draft's Open when another draft selected the same pick before switching back (%s)",
    async (action) => {
      const drafts = useLandingDraftStore.getState();
      const owner = drafts.createDraft(null);
      const other = drafts.createDraft(null);
      useLandingDraftStore.setState({ activeDraftId: owner });
      const store = useStagedSandboxStore.getState();
      store.stage(SURFACE, PERSONAL_NEW);
      expect(pressOpenTerminal()).toBe("taken");
      await finished();
      const [key] = createKeys();
      expect(key).toBeTruthy();

      await reloadStagedSandboxStore();
      useLandingDraftStore.setState({ activeDraftId: other });
      store.stage(SURFACE, PERSONAL_NEW);
      expect(readStagedSandbox(SURFACE)?.clientRequestId).toBeNull();
      useLandingDraftStore.setState({ activeDraftId: owner });
      if (action === "pick again") {
        store.stage(SURFACE, PERSONAL_NEW);
        expect(readStagedSandbox(SURFACE)?.clientRequestId).toBe(key);
      }
      expect(pressOpenTerminal()).toBe("taken");
      await finished();
      expect(createKeys()).toEqual([key, key]);
    },
  );

  it.each([
    { outcome: "completed", rehydrated: true },
    { outcome: "completed", rehydrated: false },
    { outcome: "cancelled", rehydrated: false },
  ])(
    "starts a fresh Open when another tab $outcome the recovered one (storage event arrived $rehydrated)",
    async ({ outcome, rehydrated }) => {
      const draftId = useLandingDraftStore.getState().createDraft(null);
      useLandingDraftStore.setState({ activeDraftId: draftId });
      const store = useStagedSandboxStore.getState();
      store.stage(SURFACE, PERSONAL_NEW);
      expect(pressOpenTerminal()).toBe("taken");
      await finished();
      const [key] = createKeys();
      expect(key).toBeTruthy();
      await reloadStagedSandboxStore();

      store.stage(OTHER_WINDOW, PERSONAL_NEW);
      expect(readStagedSandbox(OTHER_WINDOW)?.clientRequestId).toBe(key);
      const otherTab = useStagedSandboxStore.getState().bySurface;
      store.stage(SURFACE, PERSONAL_NEW);
      if (outcome === "cancelled") {
        store.cancel(SURFACE);
      } else {
        expect(pressOpenTerminal()).toBe("taken");
        await finished();
        expect(useLandingPanelStore.getState().terminalRequest).not.toBeNull();
        expect(createKeys()).toEqual([key, key]);
        useLandingPanelStore.getState().clearTerminalRequest();
      }
      const before = createKeys().length;
      // Resume the other tab's snapshot before or after its storage event.
      useStagedSandboxStore.setState({ bySurface: otherTab });
      if (rehydrated) await useStagedSandboxStore.persist.rehydrate();

      expect(
        openLandingStagedTerminal(OTHER_WINDOW, OTHER_WINDOW, runner).kind,
      ).toBe("taken");
      await finished();
      expect(createKeys()).toHaveLength(before + 1);
      expect(createKeys()[before]).not.toBe(key);
    },
  );

  it("refuses a silently dropped repeat and keeps the saved key for the next press", async () => {
    useStagedSandboxStore.getState().stage(SURFACE, PERSONAL_NEW);
    pressOpenTerminal();
    await finished();
    const [first] = createKeys();
    await reloadStagedSandboxStore();
    useStagedSandboxStore.getState().stage(SURFACE, PERSONAL_NEW);
    const selected = readStagedSandbox(SURFACE);
    const before = toast.getHistory().length;
    const writes = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => undefined);
    try {
      expect(pressOpenTerminal()).toBe("refused");
    } finally {
      writes.mockRestore();
    }
    expect(toast.getHistory().slice(before)).toMatchObject([
      {
        title: "Couldn't save your draft.",
        description: "Copy your message before closing this window.",
      },
    ]);
    expect(createKeys()).toEqual([first]);
    expect(readStagedSandbox(SURFACE)).toBe(selected);
    expect(pressOpenTerminal()).toBe("taken");
    await finished();
    expect(createKeys()).toEqual([first, first]);
  });

  it("never brings back an Open that was cancelled, after a restart", async () => {
    useStagedSandboxStore.getState().stage(SURFACE, PERSONAL_NEW);
    pressOpenTerminal();
    await finished();
    useStagedSandboxStore.getState().cancel(SURFACE);

    await reloadStagedSandboxStore();

    expect(pressOpenTerminal()).toBe("not-taken");
    expect(createKeys()).toHaveLength(1);
    useStagedSandboxStore.getState().stage(SURFACE, PERSONAL_NEW);
    expect(pressOpenTerminal()).toBe("taken");
    await finished();
    expect(createKeys()).toHaveLength(2);
    expect(createKeys()[1]).not.toBe(createKeys()[0]);
  });

  it.each([false, true])(
    "never brings back an Open once the surface picks another host (relaunch before picking %s)",
    async (relaunch) => {
      if (relaunch) {
        const draftId = useLandingDraftStore.getState().createDraft(null);
        useLandingDraftStore.setState({ activeDraftId: draftId });
      }
      useStagedSandboxStore.getState().stage(SURFACE, PERSONAL_NEW);
      pressOpenTerminal();
      await finished();
      if (relaunch) await reloadStagedSandboxStore();
      await useStagedSandboxStore.getState().pick(SURFACE, OTHER_HOST, null);

      await reloadStagedSandboxStore();

      expect(readStagedSandbox(SURFACE)).toBeNull();
      expect(pressOpenTerminal()).toBe("not-taken");
      expect(createKeys()).toHaveLength(1);
      useStagedSandboxStore.getState().stage(SURFACE, PERSONAL_NEW);
      expect(pressOpenTerminal()).toBe("taken");
      await finished();
      expect(createKeys()).toHaveLength(2);
      expect(createKeys()[1]).not.toBe(createKeys()[0]);
    },
  );

  it("starts a deliberate second Open fresh once the first has opened its terminal", async () => {
    useStagedSandboxStore.getState().stage(SURFACE, PERSONAL_NEW);
    pressOpenTerminal();
    await finished();
    // The first answer was lost; the retry is accepted and opens the terminal.
    pressOpenTerminal();
    await finished();
    expect(useLandingPanelStore.getState().terminalRequest).not.toBeNull();
    useLandingPanelStore.getState().clearTerminalRequest();
    await reloadStagedSandboxStore();
    useStagedSandboxStore.getState().stage(SURFACE, PERSONAL_NEW);

    pressOpenTerminal();
    await finished();

    const [first, retry, second] = createKeys();
    expect(retry).toBe(first);
    expect(createKeys()).toHaveLength(3);
    expect(second).not.toBe(first);
  });
});

describe("an Open terminal pressed before the stages could load", () => {
  it("refuses while the saved Open cannot be migrated, then rejoins its key", async () => {
    const draftId = useLandingDraftStore.getState().createDraft(null);
    useLandingDraftStore.setState({ activeDraftId: draftId });
    useStagedSandboxStore.getState().stage(SURFACE, PERSONAL_NEW);
    expect(pressOpenTerminal()).toBe("taken");
    await finished();
    const [first] = createKeys();

    const restore = await blockStagesAtLoad();
    useStagedSandboxStore.getState().stage(SURFACE, PERSONAL_NEW);
    try {
      const notices = toast.getHistory().length;
      expect(pressOpenTerminal()).toBe("refused");
      expect(toast.getHistory().slice(notices)).toMatchObject([
        { title: "Couldn't save your draft." },
      ]);
    } finally {
      restore();
    }

    expect(pressOpenTerminal()).toBe("taken");
    await finished();
    expect(createKeys()).toEqual([first, first]);
  });
});

/** An earlier build's single map holds the saved stages and storage has no
 * room to migrate them, so they cannot load. Returns the storage's restore. */
async function blockStagesAtLoad(): Promise<() => void> {
  const name = persistKey(STORE_KEYS.stagedSandboxSend);
  const prefix = recordMapStoragePrefix(name);
  const header: unknown = JSON.parse(localStorage.getItem(name) ?? "null");
  const records = Object.fromEntries(
    Object.keys(localStorage)
      .filter((key) => key.startsWith(prefix))
      .flatMap((key): Array<[string, unknown]> => {
        const value = localStorage.getItem(key);
        return value === null || value === "null"
          ? []
          : [[decodeURIComponent(key.slice(prefix.length)), JSON.parse(value)]];
      }),
  );
  useStagedSandboxStore.setState({ bySurface: {} });
  for (const key of Object.keys(localStorage))
    if (key.startsWith(prefix)) localStorage.removeItem(key);
  localStorage.setItem(
    name,
    JSON.stringify({
      state: { bySurface: records },
      version:
        typeof header === "object" && header !== null && "version" in header
          ? header.version
          : 0,
    }),
  );
  const real = localStorage.setItem.bind(localStorage);
  const full = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation((key, value) => {
      if (key.startsWith(prefix))
        throw new DOMException("full", "QuotaExceededError");
      real(key, value);
    });
  await useStagedSandboxStore.persist.rehydrate();
  expect(useStagedSandboxStore.persist.hasHydrated()).toBe(false);
  return () => full.mockRestore();
}

const RESTING: StagedSandboxTarget = {
  kind: "existing",
  hostId: NEW_HOST_ID,
  sandboxId: SANDBOX_ID,
  name: "build-box",
  configuration: { kind: "personal" },
  verb: "resume",
};

/** Settings' Open terminal on a sandbox row. */
function openPicked(target: StagedSandboxTarget): string {
  return startPickedTerminal(SURFACE, target, (fresh) => {
    runner(SURFACE, fresh, { taskId: null, resume: false, press: true });
  }).kind;
}

/** The Open reaches the existing sandbox and opens its terminal there,
 * creating nothing and refusing nothing. */
async function expectWokenUnsaved(): Promise<string | null | undefined> {
  const notices = toast.getHistory().length;
  expect(openPicked(RESTING)).toBe("taken");
  const key = readStagedSandbox(SURFACE)?.clientRequestId;
  await finished();
  expect(run.wake).toHaveBeenCalledExactlyOnceWith(
    NEW_HOST_ID,
    "open-terminal",
  );
  expect(useLandingPanelStore.getState().terminalRequest).toMatchObject({
    hostId: NEW_HOST_ID,
  });
  expect(createKeys()).toEqual([]);
  expect(toast.getHistory().slice(notices)).not.toContainEqual(
    expect.objectContaining({ title: "Couldn't save your draft." }),
  );
  return key;
}

describe("a browser whose saved stages could not load", () => {
  let restore: () => void;

  beforeEach(async () => {
    useStagedSandboxStore.getState().stage(OTHER_WINDOW, PERSONAL_NEW);
    expect(
      openLandingStagedTerminal(OTHER_WINDOW, OTHER_WINDOW, runner).kind,
    ).toBe("taken");
    await finished();
    run = newRun();
    restore = await blockStagesAtLoad();
  });

  afterEach(() => {
    restore();
  });

  it("starts the existing sandbox's Open terminal, creating nothing", async () => {
    await expectWokenUnsaved();
  });

  it("refuses an Open terminal that would create a sandbox", async () => {
    const notices = toast.getHistory().length;
    expect(openPicked(PERSONAL_NEW)).toBe("refused");
    await finished();
    expect(createKeys()).toEqual([]);
    expect(toast.getHistory().slice(notices)).toMatchObject([
      { title: "Couldn't save your draft." },
    ]);
  });

  it("refuses a Send to an existing resting sandbox, which must save its message first", () => {
    useStagedSandboxStore.getState().stage(SURFACE, RESTING);
    const stage = readStagedSandbox(SURFACE);
    if (stage === null) throw new Error("expected the staged pick");
    const notices = toast.getHistory().length;
    expect(
      takeComposerStage(SURFACE, stage, true, {
        ownerId: null,
        sendTaken: true,
      }),
    ).toBe(false);
    expect(run.wake).not.toHaveBeenCalled();
    expect(toast.getHistory().slice(notices)).toMatchObject([
      {
        title: "Couldn't save your draft.",
        description: "Copy your message before closing this window.",
      },
    ]);
  });
});

describe.each([
  {
    write: "throws",
    setItem: () => {
      throw new DOMException("full", "QuotaExceededError");
    },
  },
  { write: "is silently dropped", setItem: () => undefined },
])("a browser whose stage write $write", ({ setItem }) => {
  it.each(["first press", "repeat after reload"])(
    "wakes the existing sandbox on the Settings $0",
    async (press) => {
      await useStagedSandboxStore.persist.rehydrate();
      expect(useStagedSandboxStore.persist.hasHydrated()).toBe(true);
      let firstKey: string | null = null;
      if (press === "repeat after reload") {
        // Reload after the first run reserved its key, before the wake finishes.
        expect(
          startPickedTerminal(SURFACE, RESTING, (fresh) => {
            useStagedSandboxStore
              .getState()
              .begin(SURFACE, fresh, Date.now(), false);
          }).kind,
        ).toBe("taken");
        firstKey = readStagedSandbox(SURFACE)?.clientRequestId ?? null;
        expect(firstKey).toBeTruthy();
        await reloadStagedSandboxStore();
        expect(readStagedSandbox(SURFACE)).toBeNull();
        expect(savedComposerCreate(SURFACE, null)).toMatchObject({
          clientRequestId: firstKey,
          openTerminal: true,
          sendTaken: false,
          target: RESTING,
        });
      }
      const name = persistKey(STORE_KEYS.stagedSandboxSend);
      const real = localStorage.setItem.bind(localStorage);
      const fault = vi.fn(setItem);
      const refused = vi
        .spyOn(Storage.prototype, "setItem")
        .mockImplementation((key, value) => {
          if (key === name || key.startsWith(recordMapStoragePrefix(name)))
            fault();
          else real(key, value);
        });
      try {
        const key = await expectWokenUnsaved();
        expect(fault).toHaveBeenCalled();
        if (firstKey !== null) expect(key).toBe(firstKey);
      } finally {
        refused.mockRestore();
      }
    },
  );
});

describe("a draft's saved Open after a restart, with another draft's pick on the window", () => {
  /** B's Open sends create K, its answer is lost, and the app restarts. */
  async function savedOpenOfB(): Promise<{
    readonly a: string;
    readonly b: string;
    readonly first: string | null;
  }> {
    const drafts = useLandingDraftStore.getState();
    const a = drafts.createDraft(null);
    const b = drafts.createDraft(null);
    useLandingDraftStore.setState({ activeDraftId: b });
    useStagedSandboxStore.getState().stage(SURFACE, PERSONAL_NEW);
    expect(pressOpenTerminal()).toBe("taken");
    await finished();
    const [first] = createKeys();
    await reloadStagedSandboxStore();
    return { a, b, first: first ?? null };
  }

  it("keeps B's Open when A's restored pick is released after switching to B", async () => {
    const { a, b, first } = await savedOpenOfB();
    useLandingDraftStore.getState().setDraftReturnedSandbox(a, {
      target: OTHER_HOST,
      clientRequestId: null,
    });
    useLandingDraftStore.setState({ activeDraftId: a });
    const view = renderHook(
      ({ draftId }: { readonly draftId: string }) =>
        useLandingReturnedSandbox(SURFACE, draftId, true),
      { initialProps: { draftId: a } },
    );
    expect(readStagedSandbox(SURFACE)?.target).toEqual(OTHER_HOST);

    // A's cleanup runs once B is already the active draft.
    act(() => {
      useLandingDraftStore.setState({ activeDraftId: b });
    });
    view.rerender({ draftId: b });
    useStagedSandboxStore.getState().stage(SURFACE, PERSONAL_NEW);
    expect(pressOpenTerminal()).toBe("taken");
    await finished();
    view.unmount();

    expect(createKeys()).toEqual([first, first]);
  });

  it("keeps B's Open when another pick is staged on the window without the person choosing it", async () => {
    const { first } = await savedOpenOfB();

    useStagedSandboxStore.getState().stage(SURFACE, OTHER_HOST);
    useStagedSandboxStore.getState().clear(SURFACE);
    useStagedSandboxStore.getState().stage(SURFACE, PERSONAL_NEW);
    expect(pressOpenTerminal()).toBe("taken");
    await finished();

    expect(createKeys()).toEqual([first, first]);
  });
});

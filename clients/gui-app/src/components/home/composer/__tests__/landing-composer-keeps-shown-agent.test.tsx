/**
 * Which agent the Start Page's New bot box shows after its computer changes.
 * Real draft, run-settings and toolbar stores; `desktop.served` picks where
 * the app keeps a draft's run settings.
 */
import {
  clickComposerSend,
  payloadAt,
  setCodexProviderQuery,
  sharedComposerMocks,
  toolbar,
  typeComposerContent,
  HOST_ID,
  TYPED,
} from "./landing-composer-real-actions-harness";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { agentGuiListHarnessesV91 } from "@traycer/protocol/host/agent/gui/contracts";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { installNewTaskHostReader } from "@/lib/composer/new-task-host-reader";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import { accountPreferenceOperationSchema } from "@traycer-clients/shared/account-preference-operations";
import * as preferences from "@/lib/persist/preference-storage";
import { preferenceEditOutcome } from "@/lib/persist/apply-preference-operation";
import { buildChatRunSettings } from "@/lib/composer/chat-run-settings";
import { parseLandingRunSelections } from "@/stores/composer/composer-run-settings-persisted";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  commitProfileSelection,
  commitSelection,
} from "@/stores/composer/commit-selection";
import {
  selectLandingDraftRunSelection,
  useComposerRunSettingsStore,
} from "@/stores/composer/composer-run-settings-store";
import {
  releaseAutomaticDraftProfile,
  setLandingDraftDesktopProjectionBridge,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { ComposerWithDraftShell } from "./composer-with-draft-shell.fixture";

vi.mock(
  "@/lib/sandboxes/__tests__/pending-send-fixtures",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/lib/sandboxes/__tests__/pending-send-fixtures")
      >();
    return {
      ...actual,
      harnessRow: (...args: Parameters<typeof actual.harnessRow>) => ({
        ...actual.harnessRow(...args),
        supportedPermissionModes: ["auto", "full_access"],
      }),
    };
  },
);

const desktop = vi.hoisted(() => ({ served: false }));

vi.mock("@/lib/persist/landing-sends-port", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/persist/landing-sends-port")
  >()),
  desktopLandingSends: () => desktop.served,
}));

vi.mock("@/lib/persist/preference-storage", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/persist/preference-storage")>();
  return {
    ...actual,
    desktopWriteAdmission: () => ({
      accountId: "user-a",
      admissionId: 1,
      clearRevision: 0,
    }),
    currentDesktopClearRevision: () => 0,
    accountPreferencesServedByMainProcess: () => desktop.served,
    installedAccountPreferences: () =>
      desktop.served ? "user-a" : actual.installedAccountPreferences(),
    boundAccountPreferences: () =>
      desktop.served
        ? { accountId: "user-a" }
        : actual.boundAccountPreferences(),
  };
});

const { host, createEpic } = sharedComposerMocks();

/** `HOST_ID` remembers Claude. */
const BLANK_HOST = "host-remembers-nothing";
const CODEX_HOST = "host-remembers-codex";
const DRAFT_ID = "draft-on-start-page";

const CLAUDE = { harnessId: "claude", modelSlug: "sonnet-5.5" } as const;
const CODEX = { harnessId: "codex", modelSlug: "gpt-6-astra" } as const;

const CODEX_RUN: ChatRunSettings = {
  ultracode: false,
  harnessId: "codex",
  model: "gpt-6-astra",
  permissionMode: "supervised",
  reasoningEffort: "low",
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

const SHELLS = [
  { shell: "desktop", served: true },
  { shell: "web", served: false },
];

const DRAFT_SHELLS = SHELLS.flatMap((shell) =>
  [false, true].map((oldRecord) => ({ ...shell, oldRecord })),
);

/** The record from before settings were kept per computer. */
function keepOldRecord(settings: ChatRunSettings): void {
  useComposerRunSettingsStore.setState({
    legacyGlobalLastRunSettings: settings,
  });
}

function StartPage() {
  const draftId = useLandingDraftStore((state) => state.activeDraftId);
  // The fixture mints "pending-draft" on first input. Only a fork changes the key.
  const mountKey = draftId ?? "pending-draft";
  return <ComposerWithDraftShell key={mountKey} draftId={draftId} />;
}

/** Mounts the Start Page; the result moves its box to another computer. */
function mountStartPage(): (hostId: string) => void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  host.composerQueryClient = queryClient;
  const tree = () => (
    <QueryClientProvider client={queryClient}>
      <StartPage />
    </QueryClientProvider>
  );
  const view = render(tree());
  return (hostId) => {
    act(() => {
      const { activeDraftId } = useLandingDraftStore.getState();
      if (host.placementHostId !== hostId && activeDraftId !== null)
        releaseAutomaticDraftProfile(activeDraftId);
      host.placementHostId = hostId;
      view.rerender(tree());
    });
  };
}

function shownAgent() {
  if (host.toolbar === null) throw new Error("no New bot box");
  const { harnessId, modelSlug } = host.toolbar.getState().selection;
  return { harnessId, modelSlug };
}

function pick(agent: typeof CLAUDE | typeof CODEX): void {
  const toolbar = host.toolbar;
  if (toolbar === null) throw new Error("no New bot box");
  act(() => {
    commitSelection(toolbar, agent.harnessId, agent.modelSlug, undefined);
  });
  expect(shownAgent()).toEqual(agent);
}

function remember(hostId: string, settings: ChatRunSettings): void {
  useComposerRunSettingsStore
    .getState()
    .setGlobalRunSettings(hostId, settings, 2);
}

function openDraft(): void {
  useLandingDraftStore.getState().createDraftWithId(DRAFT_ID, null);
}

/** The run settings the draft made at the first edit keeps. */
function draftSettings(served: boolean): ChatRunSettings | null {
  const draftId = useLandingDraftStore.getState().activeDraftId;
  if (draftId === null) throw new Error("the first edit made no draft");
  if (served) {
    const row = useLandingDraftStore
      .getState()
      .drafts.find((d) => d.id === draftId);
    return (
      selectLandingDraftRunSelection(
        useComposerRunSettingsStore.getState(),
        row?.runSettingsKey ?? draftId,
      )?.settings ?? null
    );
  }
  return (
    useLandingDraftStore.getState().drafts.find((row) => row.id === draftId)
      ?.settings ?? null
  );
}

afterEach(() => {
  setLandingDraftDesktopProjectionBridge(null);
  resetNegotiatedManifests();
  preferences.bindAccountPreferences(null);
});

beforeEach(() => {
  draftRuntimeRegistry.resetForTesting();
  for (const id of [HOST_ID, BLANK_HOST, CODEX_HOST]) {
    recordNegotiatedHostManifest(id, {
      "agent.gui.listHarnesses": agentGuiListHarnessesV91.schemaVersion,
    });
  }
  desktop.served = false;
  // A new draft takes the settings of the computer the page shows.
  installNewTaskHostReader(() => ({
    hostId: host.placementHostId,
    tier: "effective",
  }));
  host.codexAvailable = true;
  useComposerRunSettingsStore.getState().resetForTests();
  useComposerRunSettingsStore.getState().setGlobalRunSettings(
    HOST_ID,
    {
      ...CODEX_RUN,
      harnessId: "claude",
      model: "sonnet-5.5",
    },
    1,
  );
});

describe("the Start page's New bot box after its computer changes", () => {
  it.each(DRAFT_SHELLS)(
    "keeps the agent it showed over a draft on $shell (old record: $oldRecord)",
    ({ served, oldRecord }) => {
      desktop.served = served;
      if (oldRecord) keepOldRecord(CODEX_RUN);
      openDraft();
      const moveTo = mountStartPage();
      expect(shownAgent()).toEqual(CLAUDE);

      moveTo(BLANK_HOST);

      expect(shownAgent()).toEqual(CLAUDE);
    },
  );

  it.each(DRAFT_SHELLS)(
    "keeps the agent it showed before any draft on $shell (old record: $oldRecord)",
    ({ served, oldRecord }) => {
      desktop.served = served;
      if (oldRecord) keepOldRecord(CODEX_RUN);
      const moveTo = mountStartPage();
      expect(shownAgent()).toEqual(CLAUDE);

      moveTo(BLANK_HOST);

      expect(shownAgent()).toEqual(CLAUDE);
      expect(useLandingDraftStore.getState().drafts).toEqual([]);
    },
  );

  it.each(SHELLS)(
    "keeps a picked agent over a draft on $shell",
    ({ served }) => {
      desktop.served = served;
      remember(HOST_ID, CODEX_RUN);
      openDraft();
      const moveTo = mountStartPage();
      pick(CLAUDE);

      moveTo(BLANK_HOST);

      expect(shownAgent()).toEqual(CLAUDE);
    },
  );

  it.each(SHELLS)(
    "keeps a pick made before any draft, and the first edit's draft holds it, on $shell",
    ({ served }) => {
      desktop.served = served;
      remember(HOST_ID, CODEX_RUN);
      remember(CODEX_HOST, CODEX_RUN);
      const moveTo = mountStartPage();
      pick(CLAUDE);

      moveTo(CODEX_HOST);

      expect(shownAgent()).toEqual(CLAUDE);

      act(() => {
        host.editContent?.(TYPED, { from: 1, to: 1 });
      });

      expect(draftSettings(served)).toMatchObject({
        harnessId: "claude",
        model: "sonnet-5.5",
      });
      expect(shownAgent()).toEqual(CLAUDE);
    },
  );

  it("keeps the agent it showed in the draft the first edit makes", () => {
    keepOldRecord(CODEX_RUN);
    const moveTo = mountStartPage();
    moveTo(BLANK_HOST);

    act(() => {
      host.editContent?.(TYPED, { from: 1, to: 1 });
    });

    expect(draftSettings(false)).toMatchObject({
      harnessId: "claude",
      model: "sonnet-5.5",
    });
    expect(shownAgent()).toEqual(CLAUDE);
  });

  it("shows the old record's agent when it starts on a computer with none", () => {
    keepOldRecord({ ...CODEX_RUN, harnessId: "claude", model: "sonnet-5.5" });
    host.placementHostId = BLANK_HOST;

    mountStartPage();

    expect(shownAgent()).toEqual(CLAUDE);
  });

  it.each(SHELLS)(
    "keeps the agent picked in the draft, not the one picked before it, on $shell",
    ({ served }) => {
      desktop.served = served;
      remember(HOST_ID, CODEX_RUN);
      const moveTo = mountStartPage();
      pick(CLAUDE);
      act(() => {
        host.editContent?.(TYPED, { from: 1, to: 1 });
      });
      pick(CODEX);

      moveTo(BLANK_HOST);

      expect(shownAgent()).toEqual(CODEX);
    },
  );

  it("shows what the draft holds, not the pick made before it, once another window changes it", () => {
    remember(HOST_ID, CODEX_RUN);
    mountStartPage();
    pick(CLAUDE);
    act(() => {
      host.editContent?.(TYPED, { from: 1, to: 1 });
    });
    const draftId = useLandingDraftStore.getState().activeDraftId;
    if (draftId === null) throw new Error("the first edit made no draft");

    act(() => {
      useLandingDraftStore.getState().setDraftSettings(draftId, CODEX_RUN);
    });

    expect(shownAgent()).toEqual(CODEX);
  });

  it("drops a pick made before any draft once another account's records are bound", () => {
    remember(CODEX_HOST, CODEX_RUN);
    const moveTo = mountStartPage();
    pick(CLAUDE);
    moveTo(CODEX_HOST);
    expect(shownAgent()).toEqual(CLAUDE);

    act(() => {
      preferences.bindAccountPreferences({
        accountId: "user-b",
        legacyEmail: "user-b@example.com",
      });
    });
    moveTo(CODEX_HOST);

    expect(shownAgent()).toEqual(CODEX);
  });

  it("shows the other computer's last used agent in a box nobody picked in", () => {
    remember(CODEX_HOST, CODEX_RUN);
    const moveTo = mountStartPage();
    expect(shownAgent()).toEqual(CLAUDE);

    moveTo(CODEX_HOST);

    expect(shownAgent()).toEqual(CODEX);
  });

  it("shows an agent that can run where the picked one cannot, and the pick again on the way back", () => {
    const moveTo = mountStartPage();
    pick(CODEX);

    host.codexAvailable = false;
    moveTo(BLANK_HOST);

    expect(shownAgent()).toEqual(CLAUDE);

    host.codexAvailable = true;
    moveTo(HOST_ID);

    expect(shownAgent()).toEqual(CODEX);
  });
});

const AUTOMATIC: ChatRunSettings = {
  ...CODEX_RUN,
  permissionMode: "auto",
  profileId: "codex-one",
};

const WIDER: ChatRunSettings = {
  ...CODEX_RUN,
  harnessId: "claude",
  model: "sonnet-5.5",
  permissionMode: "full_access",
  reasoningEffort: "high",
};

async function expectSent(expected: ChatRunSettings) {
  act(() => host.installEditor?.());
  await clickComposerSend();
  await waitFor(() => expect(createEpic).toHaveBeenCalledTimes(1));
  expect(
    payloadAt(createEpic.mock.calls[0]?.[0], [
      "chat",
      "initialMessage",
      "settings",
    ]),
  ).toMatchObject(expected);
}

function restartOn(hostId: string) {
  cleanup();
  draftRuntimeRegistry.resetForTesting();
  const { drafts, activeDraftId } = useLandingDraftStore.getState();
  const { landingRunSettingsByDraftId } =
    useComposerRunSettingsStore.getState();
  useLandingDraftStore.setState({
    drafts: structuredClone(drafts),
    activeDraftId,
  });
  useComposerRunSettingsStore.getState().resetForTests();
  useComposerRunSettingsStore.setState({
    landingRunSettingsByDraftId: parseLandingRunSelections(
      structuredClone(landingRunSettingsByDraftId),
    ),
  });
  host.placementHostId = hostId;
}

describe("settings of a desktop draft with text", () => {
  beforeEach(() => {
    preferences.bindAccountPreferences({
      accountId: "user-a",
      legacyEmail: "user-a@example.com",
    });
    setLandingDraftDesktopProjectionBridge({
      update: () => Promise.resolve(),
      flush: () => Promise.resolve(),
      dispose: () => undefined,
    });

    desktop.served = true;
    setCodexProviderQuery("success", false);
  });

  it.each([
    { computer: "local", hostId: HOST_ID },
    { computer: "remote", hostId: CODEX_HOST },
  ])(
    "shows and sends the saved $computer settings after another run",
    async ({ hostId }) => {
      remember(hostId, CODEX_RUN);
      if (hostId === HOST_ID) openDraft();
      const moveTo = mountStartPage();
      moveTo(hostId);
      expect(buildChatRunSettings(toolbar().getState())).toEqual(AUTOMATIC);
      typeComposerContent();

      restartOn(hostId);
      remember(hostId, WIDER);
      useComposerHarnessMemoryStore
        .getState()
        .recordProfileSelection(hostId, "codex", "codex-two");
      mountStartPage();
      expect(buildChatRunSettings(toolbar().getState())).toEqual(AUTOMATIC);
      expect(toolbar().getState().accountChosen).toBe(false);
      expect(draftSettings(true)).toEqual(AUTOMATIC);
      await expectSent(AUTOMATIC);
    },
  );

  function editReplica(pending: boolean, edit: () => void) {
    remember(HOST_ID, CODEX_RUN);
    openDraft();
    useLandingDraftStore.getState().setDraftContent(
      DRAFT_ID,
      {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "old text" }],
          },
        ],
      },
      null,
    );
    useLandingDraftStore.setState((state) => ({
      drafts: state.drafts.map((row) => ({
        ...row,
        origin: "replica" as const,
        ownerHostId: "other-host",
      })),
    }));
    if (pending) setCodexProviderQuery("pending", true);
    mountStartPage();
    if (!pending)
      expect(buildChatRunSettings(toolbar().getState())).toEqual(AUTOMATIC);
    edit();
    if (pending) expect(draftSettings(true)).toBeNull();
    const { drafts, activeDraftId } = useLandingDraftStore.getState();
    expect(activeDraftId).not.toBe(DRAFT_ID);
    expect(
      drafts.find((draft) => draft.id === activeDraftId)?.runSettingsKey,
    ).toBe(DRAFT_ID);
    if (activeDraftId === null) throw new Error("missing fork");
    return activeDraftId;
  }

  it.each([false, true])(
    "keeps the first edit of a replica across its fork and restart (accounts pending: %s)",
    async (pending) => {
      editReplica(pending, typeComposerContent);
      if (pending) act(() => setCodexProviderQuery("success", false));
      expect(
        selectLandingDraftRunSelection(
          useComposerRunSettingsStore.getState(),
          DRAFT_ID,
        )?.settings,
      ).toEqual(AUTOMATIC);
      restartOn(HOST_ID);
      remember(HOST_ID, WIDER);
      mountStartPage();
      expect(buildChatRunSettings(toolbar().getState())).toEqual(AUTOMATIC);
      await expectSent(AUTOMATIC);
    },
  );

  it("keeps another window's pick made while the fork waits for accounts", () => {
    const id = editReplica(true, typeComposerContent);
    act(() => {
      useLandingDraftStore.getState().setDraftRunSelection(id, WIDER, true);
      setCodexProviderQuery("success", false);
    });
    expect(draftSettings(true)).toEqual(WIDER);
  });

  it("does not carry a pending edit into a second fork", () => {
    const id = editReplica(true, typeComposerContent);
    // A workspace edit forks the new replica without another keystroke.
    act(() => {
      useLandingDraftStore.setState(({ drafts }) => ({
        drafts: drafts.map((draft) =>
          draft.id === id
            ? {
                ...draft,
                origin: "replica" as const,
                ownerHostId: "other-host",
                workspace: { ...draft.workspace, folders: ["/repo"] },
                generation: draft.generation + 1,
              }
            : draft,
        ),
      }));
    });
    expect(useLandingDraftStore.getState().activeDraftId).not.toBe(id);
    act(() => setCodexProviderQuery("success", false));
    expect(draftSettings(true)).toBeNull();
  });

  it.each(["key", "account lifetime", "copy"])(
    "leaves a pending fork alone if its %s changes",
    (change) => {
      const id = editReplica(true, typeComposerContent);
      cleanup();
      if (change === "account lifetime") {
        preferences.bindAccountPreferences(null);
        preferences.bindAccountPreferences({
          accountId: "user-a",
          legacyEmail: "user-a@example.com",
        });
      } else {
        useLandingDraftStore.setState(({ drafts }) => ({
          drafts: drafts.map((draft) => {
            if (draft.id !== id) return draft;
            return change === "key"
              ? { ...draft, runSettingsKey: "unrelated" }
              : structuredClone(draft);
          }),
        }));
        draftRuntimeRegistry.resetForTesting();
      }
      setCodexProviderQuery("success", false);
      mountStartPage();
      expect(
        useComposerRunSettingsStore.getState().landingRunSettingsByDraftId,
      ).toEqual({});
    },
  );

  it.each(["mounted", "remount", "close and reopen", "fork"])(
    "keeps the settings shown at the edit when another run finishes before accounts load (%s)",
    async (mode) => {
      if (mode === "fork") editReplica(true, typeComposerContent);
      else {
        remember(HOST_ID, CODEX_RUN);
        setCodexProviderQuery("pending", true);
        mountStartPage();
        expect(shownAgent()).toEqual(CODEX);
        typeComposerContent();
      }
      expect(draftSettings(true)).toBeNull();
      const { activeDraftId } = useLandingDraftStore.getState();
      if (!activeDraftId) throw new Error("missing draft");
      if (mode !== "mounted") cleanup();
      if (mode === "close and reopen")
        useLandingDraftStore.getState().closeDraft(activeDraftId);
      act(() => remember(HOST_ID, WIDER));
      act(() => setCodexProviderQuery("success", false));
      if (mode === "close and reopen")
        useLandingDraftStore.getState().openDraft(activeDraftId);
      if (mode !== "mounted") mountStartPage();
      expect(draftSettings(true)).toEqual(AUTOMATIC);
      expect(buildChatRunSettings(toolbar().getState())).toEqual(AUTOMATIC);
      await expectSent(AUTOMATIC);
    },
  );

  it("drops an edit with no settled model when its box goes away", () => {
    remember(HOST_ID, CODEX_RUN);
    host.codexAvailable = false;
    mountStartPage();
    expect(shownAgent()).toEqual(CLAUDE);
    typeComposerContent();
    expect(draftSettings(true)).toBeNull();
    cleanup();
    remember(HOST_ID, WIDER);
    host.codexAvailable = true;
    mountStartPage();
    expect(draftSettings(true)).toBeNull();
  });

  function editAndLeave() {
    act(() => host.installEditor?.());
    act(() => {
      host.editContent?.(TYPED, { from: 1, to: 1 });
      cleanup();
    });
  }

  it.each(["local", "replica"])(
    "drops an unresolved %s edit when leaving in the same event",
    (kind) => {
      host.codexAvailable = false;
      if (kind === "replica") editReplica(true, editAndLeave);
      else {
        remember(HOST_ID, CODEX_RUN);
        openDraft();
        mountStartPage();
        expect(shownAgent()).toEqual(CLAUDE);
        editAndLeave();
      }
      host.codexAvailable = true;
      setCodexProviderQuery("success", false);
      mountStartPage();
      const state = useLandingDraftStore.getState();
      expect(
        state.drafts.find((row) => row.id === state.activeDraftId)?.content,
      ).toEqual(TYPED);
      expect(draftSettings(true)).toBeNull();
    },
  );

  it("lets a model settle through the edit's own fork", () => {
    host.codexAvailable = false;
    editReplica(true, typeComposerContent);
    act(() => remember(HOST_ID, WIDER));
    host.codexAvailable = true;
    act(() => setCodexProviderQuery("success", false));
    expect(draftSettings(true)).toEqual(AUTOMATIC);
  });

  it("drops an unsettled model on a later remount of the fork", () => {
    host.codexAvailable = false;
    editReplica(true, typeComposerContent);
    cleanup();
    host.codexAvailable = true;
    setCodexProviderQuery("success", false);
    remember(HOST_ID, WIDER);
    mountStartPage();
    expect(draftSettings(true)).toBeNull();
  });

  it("finishes an early edit after the same draft remounts in this window", () => {
    remember(HOST_ID, CODEX_RUN);
    setCodexProviderQuery("pending", true);
    mountStartPage();
    typeComposerContent();
    expect(draftSettings(true)).toBeNull();
    cleanup();
    mountStartPage();
    act(() => setCodexProviderQuery("success", false));
    expect(draftSettings(true)).toEqual(AUTOMATIC);
  });

  it("does not seed a restored draft from a previous session's unfinished wait", () => {
    remember(HOST_ID, CODEX_RUN);
    setCodexProviderQuery("pending", true);
    mountStartPage();
    typeComposerContent();
    expect(draftSettings(true)).toBeNull();
    restartOn(HOST_ID);
    setCodexProviderQuery("success", false);
    remember(HOST_ID, WIDER);
    mountStartPage();
    expect(useLandingDraftStore.getState().drafts[0]?.content).toEqual(TYPED);
    expect(draftSettings(true)).toBeNull();
  });

  it("waits for the automatic account after an early edit", () => {
    remember(HOST_ID, CODEX_RUN);
    setCodexProviderQuery("pending", true);
    mountStartPage();
    typeComposerContent();
    expect(draftSettings(true)).toBeNull();
    act(() => setCodexProviderQuery("success", false));
    expect(draftSettings(true)).toEqual(AUTOMATIC);
    expect(toolbar().getState().accountChosen).toBe(false);
  });

  it.each(["before", "after", "neither"])(
    "keeps the draft on a different computer with its own automatic account (restart: %s)",
    async (restart) => {
      remember(HOST_ID, CODEX_RUN);
      remember(CODEX_HOST, WIDER);
      let moveTo = mountStartPage();
      typeComposerContent();
      expect(draftSettings(true)).toEqual(AUTOMATIC);
      useComposerHarnessMemoryStore
        .getState()
        .recordProfileSelection(CODEX_HOST, "codex", "codex-two");
      if (restart === "before") {
        restartOn(HOST_ID);
        moveTo = mountStartPage();
      }
      moveTo(CODEX_HOST);
      const expected = { ...AUTOMATIC, profileId: "codex-two" };
      expect(buildChatRunSettings(toolbar().getState())).toEqual(expected);
      if (restart === "after") {
        restartOn(CODEX_HOST);
        remember(CODEX_HOST, WIDER);
        mountStartPage();
      }
      expect(toolbar().getState().accountChosen).toBe(false);
      expect(buildChatRunSettings(toolbar().getState())).toEqual(expected);
      await expectSent(expected);
    },
  );

  it("takes only the new computer's account when moved before the first list", async () => {
    remember(HOST_ID, { ...CODEX_RUN, profileId: "codex-one" });
    remember(CODEX_HOST, WIDER);
    useComposerHarnessMemoryStore
      .getState()
      .recordProfileSelection(CODEX_HOST, "codex", "codex-two");
    setCodexProviderQuery("pending", true);
    const moveTo = mountStartPage();
    expect(shownAgent()).toEqual(CODEX);
    typeComposerContent();
    moveTo(CODEX_HOST);
    expect(draftSettings(true)).toBeNull();
    act(() => setCodexProviderQuery("success", false));
    const expected = { ...AUTOMATIC, profileId: "codex-two" };
    expect(draftSettings(true)).toEqual(expected);
    await expectSent(expected);
  });

  it("remembers what was shown on a computer with no last run", () => {
    remember(HOST_ID, CODEX_RUN);
    const moveTo = mountStartPage();
    moveTo(BLANK_HOST);
    expect(buildChatRunSettings(toolbar().getState())).toEqual(AUTOMATIC);
    typeComposerContent();
    restartOn(BLANK_HOST);
    keepOldRecord(WIDER);
    mountStartPage();
    expect(buildChatRunSettings(toolbar().getState())).toEqual(AUTOMATIC);
    expect(
      useComposerRunSettingsStore.getState().globalLastRunSettingsByHostId,
    ).toEqual({});
  });

  it("leaves an empty page and an older draft alone on open", () => {
    openDraft();
    mountStartPage();
    expect(draftSettings(true)).toBeNull();
    cleanup();
    useLandingDraftStore.getState().setDraftContent(DRAFT_ID, TYPED, null);
    remember(HOST_ID, WIDER);
    mountStartPage();
    expect(draftSettings(true)).toBeNull();
    expect(shownAgent()).toEqual(CLAUDE);
    typeComposerContent();
    expect(draftSettings(true)?.model).toBe("sonnet-5.5");
  });
});

describe("who owns a desktop draft's selection", () => {
  beforeEach(() => {
    desktop.served = true;
    setCodexProviderQuery("success", false);
  });

  it("does not remember a substitute while the chosen agent is unavailable", () => {
    remember(HOST_ID, CODEX_RUN);
    host.codexAvailable = false;
    const moveTo = mountStartPage();
    expect(shownAgent()).toEqual(CLAUDE);
    typeComposerContent();
    expect(draftSettings(true)).toBeNull();
    host.codexAvailable = true;
    moveTo(HOST_ID);
    expect(draftSettings(true)).toEqual(AUTOMATIC);
  });

  it("keeps an explicit Local pick when a draft is restored", () => {
    remember(HOST_ID, CODEX_RUN);
    mountStartPage();
    expect(toolbar().getState().selection.profileId).toBe("codex-one");
    act(() => commitProfileSelection(toolbar(), null));
    typeComposerContent();
    restartOn(HOST_ID);
    remember(HOST_ID, WIDER);
    mountStartPage();
    expect(toolbar().getState().accountChosen).toBe(true);
    expect(toolbar().getState().selection.profileId).toBeNull();
    expect(shownAgent()).toEqual(CODEX);
  });

  it("drops a pending snapshot on sign-out", () => {
    remember(HOST_ID, CODEX_RUN);
    setCodexProviderQuery("pending", true);
    mountStartPage();
    typeComposerContent();
    act(() => {
      useAuthStore.setState({
        status: "signed-out",
        profile: null,
        contextMetadata: null,
      });
      setCodexProviderQuery("success", false);
    });
    expect(
      useComposerRunSettingsStore.getState().landingRunSettingsByDraftId,
    ).toEqual({});
  });

  it("sends only the draft key on a move and cannot recreate a removed pick", () => {
    remember(HOST_ID, CODEX_RUN);
    openDraft();
    const moveTo = mountStartPage();
    typeComposerContent();
    expect(draftSettings(true)).toEqual(AUTOMATIC);
    const writes = vi.spyOn(preferences, "withPreferenceOperation");
    try {
      moveTo(CODEX_HOST);
      const operations = writes.mock.calls
        .map(([operation]) => operation)
        .filter((operation) => "draftKey" in operation);
      expect(operations).toEqual([
        { kind: "run-release-draft-profile", draftKey: DRAFT_ID },
      ]);
      const operation = accountPreferenceOperationSchema.parse(operations[0]);
      expect(
        preferenceEditOutcome(null, { version: 2, fields: [], operation }),
      ).toEqual({ kind: "unchanged" });
    } finally {
      writes.mockRestore();
    }
  });

  it("keeps another window's permission pick in either delivery order", () => {
    remember(HOST_ID, WIDER);
    openDraft();
    mountStartPage();
    const writes = vi.spyOn(preferences, "withPreferenceOperation");
    try {
      typeComposerContent();
      const automatic = {
        version: 2,
        fields: [],
        operation: accountPreferenceOperationSchema.parse(
          writes.mock.calls.find(([op]) => op.kind === "run-draft")?.[0],
        ),
      };
      const pick = {
        version: 2,
        fields: [],
        operation: accountPreferenceOperationSchema.parse({
          kind: "run-draft",
          draftKey: DRAFT_ID,
          settings: AUTOMATIC,
          followsDefault: true,
        }),
      };
      const earlier = preferenceEditOutcome(null, pick);
      const seeded = preferenceEditOutcome(null, automatic);
      if (earlier.kind !== "applied" || seeded.kind !== "applied")
        throw new Error("expected both writes to seed an empty draft");
      expect(preferenceEditOutcome(earlier.record, automatic)).toEqual({
        kind: "unchanged",
      });
      expect(preferenceEditOutcome(seeded.record, pick)).toEqual(earlier);
    } finally {
      writes.mockRestore();
    }
  });

  it("does not replace a second window's selection while the list loads", () => {
    openDraft();
    remember(HOST_ID, CODEX_RUN);
    setCodexProviderQuery("pending", true);
    mountStartPage();
    typeComposerContent();
    act(() => {
      useLandingDraftStore
        .getState()
        .setDraftRunSelection(DRAFT_ID, WIDER, false);
      setCodexProviderQuery("success", false);
    });
    expect(draftSettings(true)).toEqual(WIDER);
    expect(toolbar().getState().accountChosen).toBe(true);
  });
});

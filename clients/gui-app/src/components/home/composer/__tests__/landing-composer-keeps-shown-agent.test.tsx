/**
 * Which agent the Start Page's New bot box shows after its computer changes.
 * Real draft, run-settings and toolbar stores; `desktop.served` picks where
 * the app keeps a draft's run settings.
 */
import {
  sharedComposerMocks,
  HOST_ID,
  TYPED,
} from "./landing-composer-real-actions-harness";
import { act, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { commitSelection } from "@/stores/composer/commit-selection";
import {
  selectLandingDraftRunSelection,
  useComposerRunSettingsStore,
} from "@/stores/composer/composer-run-settings-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { ComposerWithDraftShell } from "./composer-with-draft-shell.fixture";

const desktop = vi.hoisted(() => ({ served: false }));

vi.mock("@/lib/persist/preference-storage", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/persist/preference-storage")>();
  return {
    ...actual,
    accountPreferencesServedByMainProcess: () => desktop.served,
    boundAccountPreferences: () =>
      desktop.served
        ? { accountId: "user-a" }
        : actual.boundAccountPreferences(),
  };
});

const { host } = sharedComposerMocks();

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

function StartPage() {
  const draftId = useLandingDraftStore((state) => state.activeDraftId);
  return <ComposerWithDraftShell draftId={draftId} />;
}

/** Mounts the Start Page; the result moves its box to another computer. */
function mountStartPage(): (hostId: string) => void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const tree = () => (
    <QueryClientProvider client={queryClient}>
      <StartPage />
    </QueryClientProvider>
  );
  const view = render(tree());
  return (hostId) => {
    host.placementHostId = hostId;
    act(() => {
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
    return (
      selectLandingDraftRunSelection(
        useComposerRunSettingsStore.getState(),
        draftId,
      )?.settings ?? null
    );
  }
  return (
    useLandingDraftStore.getState().drafts.find((row) => row.id === draftId)
      ?.settings ?? null
  );
}

beforeEach(() => {
  desktop.served = false;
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
  it.each(SHELLS)(
    "keeps the agent it showed over a draft on $shell",
    ({ served }) => {
      desktop.served = served;
      openDraft();
      const moveTo = mountStartPage();
      expect(shownAgent()).toEqual(CLAUDE);

      moveTo(BLANK_HOST);

      expect(shownAgent()).toEqual(CLAUDE);
    },
  );

  it.each(SHELLS)(
    "keeps the agent it showed before any draft on $shell",
    ({ served }) => {
      desktop.served = served;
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

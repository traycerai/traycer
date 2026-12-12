import { useSyncExternalStore, type ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SettingsSectionId } from "@/lib/settings-sections";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";
import {
  armSkillReviewOpenIntent,
  resetSettingsOpenIntentForTests,
  useSettingsOpenIntentStore,
  useSkillReviewAsked,
} from "@/stores/tabs/settings-open-intent-store";

const TEAM = "env-team";

// The Skills page waits on its configuration's read before it renders the
// page that takes the Review; this one holds that read until a test answers it.
const configurationRead = vi.hoisted(() => {
  let read = false;
  const listeners = new Set<() => void>();
  return {
    isRead: (): boolean => read,
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    answer: (next: boolean): void => {
      read = next;
      for (const listener of listeners) listener();
    },
  };
});

vi.mock(
  "@/components/settings/panels/providers-settings-panel",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/settings/panels/providers-settings-panel")
    >()),
    SkillsSettingsPanel: () => <SkillsPageAfterConfiguration />,
  }),
);

vi.mock("@/components/settings/panels/general-settings-panel", () => ({
  GeneralSettingsPanel: () => <p>General page</p>,
}));

// The rail's rows, pressed through the modal's own section action.
vi.mock("@/components/settings/settings-sidebar", () => ({
  SettingsSidebar: (props: {
    readonly mode: { readonly onSelect: (section: SettingsSectionId) => void };
  }) => (
    <nav>
      <button type="button" onClick={() => props.mode.onSelect("general")}>
        General
      </button>
      <button type="button" onClick={() => props.mode.onSelect("skills")}>
        Skills
      </button>
    </nav>
  ),
}));

// As in `settings-modal-content.test.tsx`: the pick's upkeep, the Local-move
// gate and the Personal frame have their own suites.
vi.mock("@/components/settings/environment-picker", () => ({
  EnvironmentPickUpkeep: () => null,
}));
vi.mock("@/components/settings/environment/local-move-page", () => ({
  LocalMovePageOr: (props: { readonly children: ReactNode }) => props.children,
}));
vi.mock("@/components/settings/personal/personal-page-frame", () => ({
  PersonalPageFrame: (props: { readonly children: ReactNode }) =>
    props.children,
}));

import { SettingsModalContent } from "@/components/settings/settings-modal-content";

function SkillsPageAfterConfiguration(): ReactNode {
  const read = useSyncExternalStore(
    configurationRead.subscribe,
    configurationRead.isRead,
  );
  return read ? <ReviewTaker /> : <p>Reading configuration</p>;
}

function ReviewTaker(): ReactNode {
  const asked = useSkillReviewAsked(TEAM);
  return <p>{asked === null ? "No review" : "Review asked"}</p>;
}

function ModalOnItsSection(): ReactNode {
  const section = useSettingsSectionStore((state) => state.section);
  return <SettingsModalContent section={section} />;
}

function mountModal(): void {
  const rootRoute = createRootRoute({ component: ModalOnItsSection });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(<RouterProvider router={router} />);
}

function askReview(): void {
  armSkillReviewOpenIntent({
    environmentId: TEAM,
    skillId: "notes",
    version: "w1",
  });
}

beforeEach(() => {
  configurationRead.answer(false);
});

afterEach(() => {
  cleanup();
  resetSettingsOpenIntentForTests();
  useSettingsSectionStore.setState({ section: null });
});

describe("a Review from the bell and the Settings visit", () => {
  it("ends when the visit goes to General before the configuration is read", async () => {
    useSettingsSectionStore.setState({ section: "skills" });
    askReview();
    mountModal();
    await screen.findByText("Reading configuration");

    fireEvent.click(screen.getByRole("button", { name: "General" }));
    await screen.findByText("General page");
    act(() => configurationRead.answer(true));
    fireEvent.click(screen.getByRole("button", { name: "Skills" }));

    expect(await screen.findByText("No review")).toBeTruthy();
    expect(useSettingsOpenIntentStore.getState().intent).toBeNull();
  });

  it("reaches the Skills page when the visit moves there for it", async () => {
    useSettingsSectionStore.setState({ section: "general" });
    mountModal();
    await screen.findByText("General page");

    act(() => {
      useSettingsSectionStore.getState().setSection("skills");
      askReview();
    });
    await screen.findByText("Reading configuration");
    act(() => configurationRead.answer(true));

    expect(await screen.findByText("Review asked")).toBeTruthy();
  });
});

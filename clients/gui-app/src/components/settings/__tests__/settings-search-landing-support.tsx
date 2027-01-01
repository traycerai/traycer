/**
 * The mounted Settings modal and its search box, for the suites about where a
 * search result lands: `settings-search-landing.test.tsx` and
 * `settings-search-landing-page.test.tsx`. Import it first in each, before
 * anything that loads the page: it brings the page's mocks.
 */
import {
  resetSettingsPage,
  restoreSettingsPage,
} from "@/components/settings/__tests__/settings-page-test-mocks";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { vi } from "vitest";
import {
  letLandingsEnd,
  publishSettingsSurface,
} from "@/components/settings/__tests__/settings-surface-fixture";
import { SettingsModalContent } from "@/components/settings/settings-modal-content";
import { useLayoutEditorStore } from "@/stores/layout/layout-editor-store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";
import type { SettingsSectionId } from "@/lib/settings-sections";

export function startSearchLandingTest(): void {
  resetSettingsPage();
  letLandingsEnd();
  useSettingsSectionStore.setState({ section: "general" });
  useLayoutEditorStore.setState({ session: null });
  publishSettingsSurface((section: SettingsSectionId) => {
    useSettingsSectionStore.getState().setSection(section);
  });
}

export function endSearchLandingTest(): void {
  cleanup();
  restoreSettingsPage();
  setSystemTabModalApi(null);
  vi.restoreAllMocks();
}

export async function renderModal(): Promise<void> {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  function Page(): ReactElement {
    const section = useSettingsSectionStore((state) => state.section);
    return <SettingsModalContent section={section} />;
  }
  const root = createRootRoute({ component: Page });
  const router = createRouter({
    routeTree: root,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await screen.findByRole("combobox", { name: "Search settings" });
}

export function searchBox(): HTMLElement {
  return screen.getByRole("combobox", { name: "Search settings" });
}

export function typeQuery(value: string): void {
  fireEvent.change(searchBox(), { target: { value } });
}

export function isSelected(tab: string): boolean {
  return (
    screen.getByRole("tab", { name: tab }).getAttribute("aria-selected") ===
    "true"
  );
}

export function lit(): Element | null {
  return document.querySelector("[data-settings-anchor-flash]");
}

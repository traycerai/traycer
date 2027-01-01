import {
  act,
  fireEvent,
  render,
  screen,
  type RenderResult,
} from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { __resetAgentActivityStoreForTests } from "@/stores/agent-activity-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useLayoutEditorStore } from "@/stores/layout/layout-editor-store";
import { AppearanceSettingsPanel } from "@/components/settings/panels/appearance-settings-panel";
import { useThemeLibraryStore } from "@/stores/settings/theme-library-store";
import {
  HARNESS_LOCAL_HOST,
  seedTabs,
  seedEpicCanvas,
  openEpicSession,
  seedResourceStreams,
  resetToShippedLayout,
  sweepAct,
  tick,
  normalisedMintedIds,
  type SweepMount,
  type SweepWindow,
} from "@/components/layout-editor/__tests__/layout-sweep-fixtures";
import {
  SweepColumn,
  SweepProviders,
} from "@/components/layout-editor/__tests__/layout-sweep-surfaces";

/**
 * The app column, mounted the way `app-shell.tsx` arranges it, in the two
 * windows the layout settings can be seen in: a SAMPLE window (the sample
 * workspace's transcript, dock, composer and rail) and an EPIC window (a task's
 * panel with the real rail and task header, and its content sheet).
 *
 * Use production headers, tab strips and status bar around the sample
 * workspace or epic panel. Mock the host boundary so layout settings
 * still flow through the real stores and components.
 *
 * Avoid importing the browser fixture layout-editor-canvas.tsx.
 * It mounts itself on import (a top-level
 * `createRoot`, `window` listeners, a resource stream) and states a
 * composition this harness states once more, in one place, on purpose.
 */

function sweepRoot(container: HTMLElement): HTMLElement {
  const root = container.querySelector<HTMLElement>("[data-sweep-root]");
  if (root === null) throw new Error("the app column did not mount");
  return root;
}

/**
 * Mounts one window ONCE: the real router around the real providers around the
 * app column, with the stores seeded the way `applyVariant` seeds the fixture.
 * Nothing is re-mounted afterwards; a sweep writes stores and reads the HTML.
 */
export async function mountSweepWindow(
  windowKind: SweepWindow,
): Promise<SweepMount> {
  return mountSweepTree(windowKind);
}

/**
 * Mount the Layout tab under the same providers to inventory controls
 * and operate them to verify the writes mirrored by the sweep.
 */
export async function mountSweepSettingsPanel(): Promise<SweepMount> {
  return mountSweepTree("panel");
}

async function mountSweepTree(
  windowKind: SweepWindow | "panel",
): Promise<SweepMount> {
  localStorage.clear();
  useThemeLibraryStore.setState({ panelAnimations: false });
  useAuthStore.getState().setSignedIn(
    {
      userId: "sweep-user",
      userName: "Ada Lovelace",
      email: "ada@example.com",
      avatarUrl: null,
    },
    { userId: "sweep-user", username: "ada" },
    [],
  );
  useLayoutEditorStore.getState().endSession();
  resetToShippedLayout();
  seedTabs(windowKind !== "epic");
  if (windowKind === "epic") seedEpicCanvas();

  seedResourceStreams(windowKind);

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const runnerHost = new MockRunnerHost({
    signInUrl: "http://127.0.0.1:9/sign-in",
    authnBaseUrl: "http://127.0.0.1:9",
    localHost: HARNESS_LOCAL_HOST,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  const session = windowKind === "epic" ? openEpicSession() : null;

  const rootRoute = createRootRoute({
    component: () => (
      <SweepProviders queryClient={queryClient} runnerHost={runnerHost}>
        {windowKind === "panel" ? (
          <div data-sweep-root>
            <AppearanceSettingsPanel />
          </div>
        ) : (
          <SweepColumn windowKind={windowKind} session={session} />
        )}
      </SweepProviders>
    ),
  });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => null,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });

  const view: RenderResult = render(<RouterProvider router={router} />);
  await sweepAct(async () => {
    await router.load();
  });
  if (windowKind === "panel") {
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Layout" }));
  }
  const container = view.container;
  // Only Layout's controls are the panel's to list: Look's stay mounted beside.
  const layoutTab =
    windowKind === "panel"
      ? screen.getByRole("tabpanel", { name: "Layout" })
      : null;

  const mount: SweepMount = {
    root: () => layoutTab ?? sweepRoot(container),
    rawHtml: () => sweepRoot(container).innerHTML,
    signature: () => normalisedMintedIds(sweepRoot(container).innerHTML),
    apply: async (write) => {
      act(() => {
        write();
      });
      await mount.settle();
    },
    poke: async (write) => {
      act(() => {
        write();
      });
      await tick();
    },
    settle: async () => {
      if (windowKind === "panel") {
        // The panel is only ever LISTED and operated, never compared, and its
        // HTML is the whole page, so reading it twice per settle is most of
        // the cost of walking it. Two macrotasks let what a write queued land.
        await tick();
        await tick();
        return;
      }
      // Two reads a macrotask apart that agree: nothing is mid-render.
      let previous = mount.signature();
      for (let attempt = 0; attempt < 40; attempt += 1) {
        await tick();
        const next = mount.signature();
        if (next === previous) return;
        previous = next;
      }
    },
    unmount: () => {
      view.unmount();
      session?.dispose();
      __getOpenEpicRegistryForTests().disposeAll();
      __resetAgentActivityStoreForTests();
    },
  };
  await mount.settle();
  return mount;
}

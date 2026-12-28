import { expect, it, vi } from "vitest";

const app = vi.hoisted(() => ({ setSharingEnvironment: vi.fn() }));

vi.mock("@traycer-clients/gui-app", () => ({
  TraycerApp: () => null,
  APP_FONT_WAIT_LIMIT_MS: 0,
  waitForAppFonts: () => Promise.resolve(),
  hostRpcRegistry: {},
  initializeWindowLineage: vi.fn(),
  installLaunchGroundMemory: vi.fn(),
  installTitleBarOverlayThemeSync: vi.fn(),
  installWindowReloadDirtyPublisher: vi.fn(),
  setArtifactSharingDogfoodEnvironment: app.setSharingEnvironment,
}));
vi.mock("react-dom/client", () => ({
  createRoot: () => ({ render: vi.fn() }),
}));
vi.mock("@sentry/electron/renderer", () => ({ init: vi.fn() }));
vi.mock("../desktop-runner-host", () => ({ DesktopRunnerHost: class {} }));
vi.mock("../../config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../config")>();
  return { ...actual, config: { ...actual.config, environment: "staging" } };
});

it("hands the build's environment to the gate on artifact sharing", async () => {
  vi.stubGlobal("runnerHost", {
    menu: { platform: "darwin" },
    platform: {
      systemPreferences: {
        getAccessibilityTheme: () =>
          Promise.resolve({ softwareCompositing: false }),
        onAccessibilityThemeChange: vi.fn(),
      },
    },
    sentryRendererDsn: "",
    authRedirectUri: "",
    initialRoute: null,
  });
  const root = document.createElement("div");
  root.id = "root";
  document.body.append(root);
  const { bootstrap } = await import("../renderer-app");

  bootstrap();

  expect(app.setSharingEnvironment).toHaveBeenCalledExactlyOnceWith("staging");
});

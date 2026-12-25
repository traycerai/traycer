import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
/**
 * The Rules editor's unsaved text across a walk through OTHER Settings
 * sections, through the REAL `SettingsModalContent` / `SettingsSurface`, the
 * real `PermissionsSettingsPanel` and `RulesTab`. Leaving Permissions inside
 * Settings must not drop the edit. Closing Settings resets it in the host
 * (`useRulesEditLifetime`), so that is asserted through the real modal shell in
 * `system-tab-modal-rules-edit.test.tsx`, not by unmounting content here.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetRulesEditForTests } from "@/components/settings/panels/permissions/rules-edit-store";
import type { AutoPolicyGetResponse } from "@traycer/protocol/host/auto-mode/contracts";
import { hostScopeFixture } from "@/components/settings/host-scope/host-scope-fixture";
import type { HostScope } from "@/components/settings/host-scope/use-host-scope";
import {
  EMPTY_AUTO_POLICY_SECTIONS,
  joinAutoPolicySections,
} from "@/components/settings/panels/auto-policy-document";
import { SettingsModalContent } from "@/components/settings/settings-modal-content";
import { SettingsSurface } from "@/components/settings/settings-surface";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@/lib/host";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { HostRuntimeTestProvider } from "@/lib/host/__tests__/host-runtime-test-provider";

import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";
import {
  armSettingsOpenIntent,
  resetSettingsOpenIntentForTests,
} from "@/stores/tabs/settings-open-intent-store";
import { loadSettingsCode } from "@/components/settings/__tests__/settings-code-fixture";

await loadSettingsCode();

// ---- surface boundary -----------------------------------------------------

const route = vi.hoisted((): { pathname: string; mobile: boolean } => ({
  pathname: "/settings/permissions",
  mobile: false,
}));
vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    useRouterState: ({
      select,
    }: {
      select: (state: {
        readonly location: { readonly pathname: string };
      }) => unknown;
    }) => select({ location: { pathname: route.pathname } }),
  };
});
vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: (): boolean => route.mobile,
}));
vi.mock("@/components/settings/settings-sidebar", () => ({
  SettingsSidebar: (): ReactNode => (
    <div data-testid="settings-sidebar-probe" />
  ),
}));
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({
    setSection: (): void => undefined,
    openSettings: (): void => undefined,
  }),
}));
vi.mock("@/components/settings/panels/providers-settings-panel", () => ({
  ProvidersSettingsPanel: (): ReactNode => (
    <div data-testid="providers-panel-probe" />
  ),
  SkillsSettingsPanel: (): ReactNode => null,
}));
vi.mock("@/components/settings/environment/environment-mcp-servers", () => ({
  McpServersSettingsPanel: (): ReactNode => null,
}));
// The Providers probe stands in for a Personal page. The status frame has
// its own suite (`personal/__tests__/personal-page-frame.test.tsx`).
vi.mock("@/components/settings/personal/personal-page-frame", () => ({
  PersonalPageFrame: (props: { readonly children: ReactNode }): ReactNode =>
    props.children,
  PersonalPageHeaderStatus: (): ReactNode => null,
}));

// ---- host boundary, as in rules-tab-host-continuity -----------------------

// Every section mounts the pick's upkeep, which reads the window's host scope
// and the account's queries; it has its own cases (`local-move-page.test.tsx`)
// and this file holds the pick fixed.
vi.mock("@/components/settings/environment/environment-pick-upkeep", () => ({
  EnvironmentPickUpkeep: () => null,
}));

vi.mock("@/components/settings/host-scope/use-host-scope", () => {
  const WINDOW_HOST_SELECTION = {
    scopedHostId: null,
    setScopedHostId: () => undefined,
  };
  const useHostScope = () =>
    hostScopeFixture({ status: "following", hostId: "host-a" });
  return {
    useHostScope,
    usePersonalHostScope: useHostScope,
    useHostScopeFor: useHostScope,
    WINDOW_HOST_SELECTION,
  };
});
vi.mock(
  "@/components/settings/host-scope/use-scoped-host-binding",
  async () => {
    const { scopedHostBindingFixture } =
      await import("@/components/settings/host-scope/host-scope-fixture");
    return {
      useScopedHostBinding: (scope: HostScope) =>
        scopedHostBindingFixture(scope),
    };
  },
);
vi.mock("@/hooks/host/use-host-capability-probe", () => ({
  useHostCapabilityProbe: (): void => undefined,
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: (): string => "viewer-a",
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostMethodSupport: () => true,
  useHostSupportsMethod: () => true,
}));

const policy = vi.hoisted(
  (): { current: AutoPolicyGetResponse | undefined } => ({
    current: undefined,
  }),
);
vi.mock("@/hooks/auto-mode/use-auto-policy-query", () => ({
  useAutoPolicyQuery: () => ({
    data: policy.current,
    isError: false,
    refetch: (): Promise<{ readonly isError: boolean }> =>
      Promise.resolve({ isError: false }),
  }),
}));
vi.mock("@/hooks/auto-mode/use-auto-policy-set-mutation", () => ({
  useAutoPolicySetMutation: () => ({
    mutate: (): void => undefined,
    isPending: false,
  }),
}));
vi.mock("@/components/settings/panels/permissions/judge-tab", () => ({
  JudgeTab: (): ReactNode => <div data-testid="judge-body" />,
}));
vi.mock("@/components/settings/panels/permissions/activity-tab", () => ({
  ActivityTab: (): ReactNode => <div data-testid="activity-body" />,
}));
// Permissions' Browser agent access region reads its host through the real
// binding, which this suite's scoped-binding fixture does not carry. The
// region has its own suite (`browser-agent-access-group.test.tsx`).
vi.mock("@/components/settings/panels/browser-agent-access-group", () => ({
  BrowserAgentAccessGroup: (): ReactNode => (
    <div data-testid="browser-agent-access-probe" />
  ),
}));

// ---- helpers --------------------------------------------------------------

const STORED_ALLOW = "- Run the linter";
const TYPED = "typed edit";
const DRAFTED = "drafted rule";

function renderWithSettingsProviders(ui: ReactNode) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false },
    },
  });
  return render(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={queryClient}>
        <HostRuntimeTestProvider>{children}</HostRuntimeTestProvider>
      </QueryClientProvider>
    ),
  });
}

beforeEach(() => {
  route.pathname = "/settings/permissions";
  route.mobile = false;
  policy.current = {
    body: joinAutoPolicySections({
      ...EMPTY_AUTO_POLICY_SECTIONS,
      allow: STORED_ALLOW,
    }),
    updatedAt: "2026-09-10T00:00:00.000Z",
    source: "account",
    readState: "fresh",
  };
  useSettingsHostScopeStore.getState().reset();
  useSettingsSearchStore.setState({ pendingReveal: null });
  resetSettingsOpenIntentForTests();
  resetRulesEditForTests();
});
afterEach(() => {
  cleanup();
  resetRulesEditForTests();
});

function allowField(): HTMLTextAreaElement {
  const element = screen.getByTestId("auto-policy-input-allow");
  if (!(element instanceof HTMLTextAreaElement)) {
    throw new Error("auto-policy-input-allow is not a textarea");
  }
  return element;
}

async function openRules(): Promise<void> {
  const user = userEvent.setup();
  const tab = screen.queryByTestId("permissions-tab-rules");
  if (tab !== null) {
    await user.click(tab);
    return;
  }
  // A phone swaps the tab strip for a Section select.
  await user.click(screen.getByRole("combobox", { name: "Section" }));
  await user.click(screen.getByRole("option", { name: /rules/i }));
}

function occurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

async function typeAndDeliverDraft(): Promise<void> {
  await openRules();
  fireEvent.change(allowField(), { target: { value: TYPED } });
  act(() => {
    armSettingsOpenIntent({
      section: "permissions",
      tab: "rules",
      draft: { section: "allow", text: DRAFTED },
      hostId: null,
      resetToGeneral: false,
    });
  });
  expect(allowField().value).toContain(TYPED);
  expect(allowField().value).toContain(DRAFTED);
}

function expectEditKeptOnce(): void {
  const value = allowField().value;
  expect(occurrences(value, TYPED)).toBe(1);
  expect(occurrences(value, DRAFTED)).toBe(1);
}

describe("Rules edit across sections inside Settings", () => {
  it("modal: keeps the typed text and the consumed draft, each once, through another section", async () => {
    const view = renderWithSettingsProviders(
      <SettingsModalContent section="permissions" />,
    );
    await typeAndDeliverDraft();

    view.rerender(<SettingsModalContent section="providers" />);
    expect(screen.getByTestId("providers-panel-probe")).not.toBeNull();
    view.rerender(<SettingsModalContent section="permissions" />);
    await openRules();

    expectEditKeptOnce();
  });

  it("modal under StrictMode: an intent's draft is queued once", async () => {
    const modal = (section: "permissions" | "providers"): ReactNode => (
      <StrictMode>
        <SettingsModalContent section={section} />
      </StrictMode>
    );
    const view = renderWithSettingsProviders(null);
    act(() => {
      armSettingsOpenIntent({
        section: "permissions",
        tab: "rules",
        draft: { section: "allow", text: DRAFTED },
        hostId: null,
        resetToGeneral: false,
      });
    });
    view.rerender(modal("permissions"));
    await openRules();

    expect(occurrences(allowField().value, DRAFTED)).toBe(1);

    view.rerender(modal("providers"));
    view.rerender(modal("permissions"));
    await openRules();

    expect(occurrences(allowField().value, DRAFTED)).toBe(1);
  });

  it("routed surface on a phone: keeps the edit through the index and another section", async () => {
    route.mobile = true;
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const runnerHost = new MockRunnerHost({
      signInUrl: "https://auth.traycer.invalid/sign-in",
      authnBaseUrl: "https://authn.traycer.invalid",
      localHost: null,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
    });
    const messengerFactory = (args: { readonly registry: HostRpcRegistry }) =>
      new MockHostMessenger<HostRpcRegistry>({
        registry: args.registry,
        requestId: () => "req-runtime",
        handlers: {},
      });
    const remoteFetcher = () =>
      Promise.resolve({ kind: "hosts" as const, entries: [] });
    const view = render(<SettingsSurface lastPath={null} />, {
      wrapper: ({ children }) => (
        <QueryClientProvider client={queryClient}>
          <RunnerHostProvider runnerHost={runnerHost}>
            <HostRuntimeProvider
              registry={hostRpcRegistry}
              messengerFactory={messengerFactory}
              invalidator={null}
              requestId={null}
              remoteFetcher={remoteFetcher}
              fallback={null}
            >
              {children}
            </HostRuntimeProvider>
          </RunnerHostProvider>
        </QueryClientProvider>
      ),
    });
    await screen.findByRole("combobox", { name: "Section" });
    await typeAndDeliverDraft();

    route.pathname = "/settings";
    view.rerender(<SettingsSurface lastPath={null} />);
    expect(screen.queryByTestId("auto-policy-input-allow")).toBeNull();
    route.pathname = "/settings/providers";
    view.rerender(<SettingsSurface lastPath={null} />);
    expect(screen.getByTestId("providers-panel-probe")).not.toBeNull();
    route.pathname = "/settings/permissions";
    view.rerender(<SettingsSurface lastPath={null} />);
    await openRules();

    expectEditKeptOnce();
  });
});

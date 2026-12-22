// First: the preference storage module is half of an import cycle with the
// migrations that read it, and loading it first is what lets the Vite dev
// server evaluate them in order.
import "@/lib/persist/preference-storage";
import { useEffect, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { LazyMotion, domAnimation } from "motion/react";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { OrganizationCommandAction } from "@/hooks/organization/organization-context";
import { TaskOrganizationMenu } from "@/components/organization/task-organization-menu";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { fixtureOrganizationCommands } from "./organization-fixture-commands";
import { FixtureOrganizationContext } from "./organization-fixture-context";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * A TASK ROW'S RIGHT-CLICK MENU, in real Chrome with a real mouse, for the
 * claims about the Labels panel that only a real pointer and real focus
 * answer.
 *
 * The real `TaskOrganizationMenu` for a task the account may change, with the
 * command rows a task tab's menu has beside it ("Duplicate Tab", "Close Tab").
 * Those two are recorded, not performed: what a press on one of them would
 * have done is `ranCommands()`, and the organization commands the panel sent
 * are `organizationCommands()`. Only the host messenger is faked, and no
 * computer connects, so the Type choices are drawn disabled.
 *
 * `window.__taskLabelsMenuProbe.ready` gates all of it.
 */
interface TaskLabelsMenuProbe {
  readonly ready: boolean;
  /** The menu rows pressed, by name. */
  readonly ranCommands: () => ReadonlyArray<string>;
  /** The organization commands the account was sent, in order. */
  readonly organizationCommands: () => ReadonlyArray<OrganizationCommandAction>;
}

declare global {
  interface Window {
    __taskLabelsMenuProbe?: TaskLabelsMenuProbe;
  }
}

const TASK_ID = "fixture-task";
const ranCommands: string[] = [];

const runnerHost = new MockRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: null,
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});

let requestCounter = 0;

const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) =>
  new MockHostMessenger<HostRpcRegistry>({
    registry,
    requestId: () => `task-labels-menu-${String(++requestCounter)}`,
    handlers: {
      "host.status": () => ({
        ready: true,
        hostVersion: "2.0.0",
        protocolVersion: { major: 1, minor: 2 },
        busy: false,
        busySessionCount: 0,
        updateProgress: null,
        busyBreakdown: null,
        updateOperation: null,
        updateTransaction: null,
        storeFormats: null,
        install: null,
        processMemory: null,
        crossHostMessaging: null,
        sessions: null,
        updatesExternallyManaged: null,
        previousExit: null,
        recordsHub: false,
      }),
      "host.notifications.indicatorState": () => ({
        epics: {},
        chats: {},
        complete: true,
        copyDelta: null,
      }),
      "epic.getTaskContexts": () => ({ tasks: {} }),
    },
  });

export function Page(): ReactNode {
  useEffect(() => {
    window.__taskLabelsMenuProbe = {
      ready: true,
      ranCommands: () => [...ranCommands],
      organizationCommands: fixtureOrganizationCommands,
    };
    return () => {
      window.__taskLabelsMenuProbe = undefined;
    };
  }, []);
  return (
    <FixtureOrganizationContext>
      <div className="h-safe-dvh bg-background p-4 text-foreground">
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <button type="button" className="w-56 rounded-md border p-3">
              Task row
            </button>
          </ContextMenuTrigger>
          <ContextMenuContent>
            <TaskOrganizationMenu
              taskId={TASK_ID}
              canEdit
              title="Fix login"
              poolLabelFallback={false}
              includeType={false}
              rightsUnknown={false}
            />
            {["Duplicate Tab", "Close Tab"].map((name) => (
              <ContextMenuItem
                key={name}
                onSelect={() => {
                  ranCommands.push(name);
                }}
              >
                {name}
              </ContextMenuItem>
            ))}
          </ContextMenuContent>
        </ContextMenu>
      </div>
    </FixtureOrganizationContext>
  );
}

const container = document.getElementById("root");
if (container !== null)
  createRoot(container).render(
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <HostRuntimeProvider
          registry={hostRpcRegistry}
          messengerFactory={messengerFactory}
          invalidator={null}
          requestId={null}
          remoteFetcher={() => Promise.resolve({ kind: "hosts", entries: [] })}
          fallback={<div data-fixture-runtime-fallback />}
        >
          <LazyMotion features={domAnimation}>
            <TooltipProvider>
              <Page />
            </TooltipProvider>
          </LazyMotion>
        </HostRuntimeProvider>
      </RunnerHostProvider>
    </QueryClientProvider>,
  );

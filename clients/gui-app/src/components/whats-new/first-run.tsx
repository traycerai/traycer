import {
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useNavigate, useRouter } from "@tanstack/react-router";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import { OnboardingDetectedAgents } from "@/components/onboarding/onboarding-detected-agents";
import {
  OnboardingHostPickerBar,
  OnboardingHostUnavailableNotice,
} from "@/components/onboarding/onboarding-host-picker";
import {
  onboardingHostIsUsable,
  type OnboardingHostPicker,
} from "@/components/onboarding/onboarding-host-picker-model";
import { OnboardingProviderPrefetch } from "@/components/onboarding/onboarding-provider-discovery";
import { OnboardingSessionImportStage } from "@/components/onboarding/onboarding-session-import-stage";
import {
  useSessionImportScan,
  type SessionImportScanHandle,
} from "@/components/session-import/use-session-import-scan";
import { useHostChoiceRecents } from "@/components/settings/host-scope/host-choice-recents";
import {
  useHostScopeFor,
  type HostScope,
} from "@/components/settings/host-scope/use-host-scope";
import { useScopedHostBinding } from "@/components/settings/host-scope/use-scoped-host-binding";
import { useScopedStreamBinding } from "@/components/settings/host-scope/use-scoped-stream-binding";
import { viewPickerHosts } from "@/components/settings/host-scope/view-host-choices";
import { agentLook } from "@/components/whats-new/agent-looks";
import type { SetupStep } from "@/components/whats-new/building/scene";
import { WhatsNewPage } from "@/components/whats-new/whats-new-page";
import { useProvidersList } from "@/hooks/providers/use-providers-list-query";
import { useSessionImportAvailable } from "@/hooks/session-import/use-session-import-available";
import { WHATS_NEW_ANNOUNCEMENT } from "@/hooks/whats-new/use-whats-new-launch";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { HostRuntimeContext, useHostBinding } from "@/lib/host";
import {
  StreamRuntimeContext,
  useStreamHostId,
  useStreamRuntimeBinding,
} from "@/lib/host/stream-runtime-context";
import { AddHostDialog } from "@/components/settings/host-scope/add-host-dialog";
import { useNoOwnComputer } from "@/hooks/host/use-no-own-computer";
import { readActiveEpicIdFromPath } from "@/lib/routes";
import { useAddHostDialogStore } from "@/stores/settings/add-host-dialog-store";
import { isMobileApp, isWebApp } from "@/lib/mobile-app";
import { providerIdToGuiHarnessId } from "@/lib/provider-ordering";
import { accountUserId, useAuthStore } from "@/stores/auth/auth-store";
import { useFirstTaskGuideStore } from "@/stores/onboarding/first-task-guide-store";
import { useOnboardingStore } from "@/stores/onboarding/onboarding-store";
import { leaveWhatsNew } from "@/stores/onboarding/whats-new-progress-store";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import {
  sessionImportIsRunning,
  useSessionImportRun,
} from "@/stores/session-import/session-import-run-store";
import { useFeatureAnnouncementsStore } from "@/stores/settings/feature-announcements-store";

type LastStep = "intro" | SetupStep;

/** The steps' names in the usage numbers. */
const STEP_NAMES = {
  intro: "welcome",
  agents: "providers",
  work: "session-import",
} as const;

/**
 * The first launch on a device: the tour, with the setup of this computer on
 * its ground floor. Whoever has seen the tour elsewhere gets the setup alone.
 */
export function FirstRun(): ReactNode {
  const [rides] = useState(
    () => useWhatsNewStore.getState().phase === "launch",
  );
  const end = useSetupEnd(rides);
  // A phone works through the person's computers, which are set up already.
  if (isMobileApp()) return <PhoneFirstRun rides={rides} end={end} />;
  return <ComputerFirstRun rides={rides} end={end} />;
}

/** Answers whether this ended it: it can't end twice. */
type EndSetup = (outcome: "completed" | "skipped", last: LastStep) => boolean;

/** Ends the setup, once: whoever rides on can come back to it and leave. */
function useSetupEnd(rides: boolean): EndSetup {
  const complete = useOnboardingStore((state) => state.complete);
  const completedAt = useOnboardingStore((state) => state.completedAt);
  const ended = useRef(false);
  useLayoutEffect(() => {
    useFirstTaskGuideStore.getState().prepare();
    // Browser setup stays in Getting started instead of interrupting the first task.
    useFeatureAnnouncementsStore.getState().consume("login-import");
  }, []);
  useEffect(() => {
    Analytics.getInstance().track(AnalyticsEvent.OnboardingStarted, {
      mode: "first_run",
    });
  }, []);
  // Another window ended it, and has the tour.
  useEffect(() => {
    if (completedAt === null || ended.current) return;
    ended.current = true;
    if (rides) useWhatsNewStore.getState().close();
  }, [completedAt, rides]);
  return useCallback(
    (outcome, last) => {
      if (ended.current) return false;
      ended.current = true;
      const completed = outcome === "completed";
      Analytics.getInstance().track(
        completed
          ? AnalyticsEvent.OnboardingCompleted
          : AnalyticsEvent.OnboardingSkipped,
        { last_step: STEP_NAMES[last] },
      );
      const guide = useFirstTaskGuideStore.getState();
      if (completed) guide.activate();
      else guide.dismiss();
      // Not before: whoever quits in the middle of the setup still gets the
      // tour with it at the next launch.
      if (rides) {
        useFeatureAnnouncementsStore.getState().consume(WHATS_NEW_ANNOUNCEMENT);
      }
      complete();
      return true;
    },
    [complete, rides],
  );
}

function useOpenDraft(): () => void {
  const navigate = useNavigate();
  const router = useRouter();
  return useCallback(() => {
    // A task opened by link is already under the setup.
    if (readActiveEpicIdFromPath(router.state.location.pathname) !== null)
      return;
    void navigate({ to: "/draft/new", replace: true });
  }, [navigate, router]);
}

function PhoneFirstRun(props: {
  readonly rides: boolean;
  readonly end: EndSetup;
}): ReactNode {
  const { end } = props;
  const openDraft = useOpenDraft();
  useEffect(() => {
    // Sessions are imported on the computer that has them.
    useFeatureAnnouncementsStore.getState().consume("session-import");
    if (end("completed", "intro")) openDraft();
  }, [end, openDraft]);
  return props.rides ? (
    <WhatsNewPage setup={null} rides />
  ) : (
    <div className="h-full bg-background" aria-busy />
  );
}

/** Everything below reads the computer that is picked in the setup. */
function ComputerFirstRun(props: {
  readonly rides: boolean;
  readonly end: EndSetup;
}): ReactNode {
  const [scopedHostId, setScopedHostId] = useState<string | null>(null);
  const scope = useHostScopeFor({
    scopedHostId,
    setScopedHostId,
    defaultsToFirstHost: true,
  });
  const hosts = useMemo(
    () => viewPickerHosts(scope.hosts, scope.hostId),
    [scope.hosts, scope.hostId],
  );
  const { recentIds, recordAccepted } = useHostChoiceRecents(null, hosts);
  const { readHostAtDispatch } = scope;
  const selectHost = (hostId: string): boolean => {
    if (
      !hosts.some((host) => host.hostId === hostId) ||
      !readHostAtDispatch(hostId)?.connectable
    )
      return false;
    setScopedHostId(hostId);
    recordAccepted(hostId);
    return true;
  };
  // Of the window's own computer. The import screen asks the picked one again
  // before it offers anything.
  const noOwnComputer = useNoOwnComputer();
  const canImport = useSessionImportAvailable() && !noOwnComputer;
  useEffect(() => {
    if (!isWebApp()) return;
    return () => useAddHostDialogStore.getState().closeDialog();
  }, []);
  const scopedBinding = useScopedHostBinding(scope);
  const ambientBinding = useHostBinding();
  const scopedStreamBinding = useScopedStreamBinding(scope);
  const ambientStreamBinding = use(StreamRuntimeContext);
  return (
    <>
      {isWebApp() ? <AddHostDialog /> : null}
      <HostRuntimeContext.Provider value={scopedBinding ?? ambientBinding}>
        <StreamRuntimeContext.Provider
          value={scopedStreamBinding ?? ambientStreamBinding}
        >
          <SetupInTheBuilding
            rides={props.rides}
            end={props.end}
            canImport={canImport}
            scope={{ ...scope, hosts }}
            hasExplicitPick={scopedHostId !== null}
            recentIds={recentIds}
            onSelectHost={selectHost}
          />
        </StreamRuntimeContext.Provider>
      </HostRuntimeContext.Provider>
    </>
  );
}

function SetupInTheBuilding(props: {
  readonly rides: boolean;
  readonly end: EndSetup;
  readonly canImport: boolean;
  readonly scope: HostScope;
  readonly hasExplicitPick: boolean;
  readonly recentIds: readonly string[];
  readonly onSelectHost: (hostId: string) => boolean;
}): ReactNode {
  const { rides, end, canImport, scope } = props;
  const openDraft = useOpenDraft();
  const [step, setStep] = useState<LastStep>("intro");
  const [sawWork, setSawWork] = useState(false);
  const streamBinding = useStreamRuntimeBinding();
  const streamHostId = useStreamHostId();
  const run = useSessionImportRun(streamHostId);
  const scan = useSessionImportScan(canImport && !sessionImportIsRunning(run));
  const sessions = scan.state.groups.reduce(
    (count, group) => count + group.sessions.length,
    0,
  );
  const picker: OnboardingHostPicker = {
    scope,
    recentIds: props.recentIds,
    onSelectHost: props.onSelectHost,
    hasExplicitPick: props.hasExplicitPick,
    streamOnPickedHost:
      streamBinding !== null && streamBinding.hostId === scope.hostId,
  };
  const usable = onboardingHostIsUsable(picker);
  const { data } = useProvidersList({ enabled: true, subscribed: true });
  const providers = usable && data !== undefined ? data.providers : [];
  useLeaveOutAgentsThatAreOff(scope.hostId, providers, scan);
  // Left out when there is nothing to bring along, but never taken from under
  // somebody who is on it.
  const hasWork =
    sawWork || (canImport && (sessions > 0 || scan.state.phase === "scanning"));

  const makeWayForTask = (): void => {
    end("completed", "work");
    if (!rides) return;
    leaveWhatsNew(accountUserId(useAuthStore.getState()));
    useWhatsNewStore.getState().close();
  };

  const showStep = (next: SetupStep): void => {
    Analytics.getInstance().track(AnalyticsEvent.OnboardingNavigated, {
      direction: step === "work" ? "back" : "continue",
      step: STEP_NAMES[next],
    });
    setStep(next);
    if (next !== "work") return;
    setSawWork(true);
    // This is where importing is announced. Whoever skips the setup before it
    // still gets the notice in the app.
    useFeatureAnnouncementsStore.getState().consume("session-import");
  };

  return (
    <>
      {usable && step !== "agents" ? (
        <OnboardingProviderPrefetch key={scope.hostId} />
      ) : null}
      <WhatsNewPage
        rides={rides}
        setup={{
          steps: hasWork ? ["agents", "work"] : ["agents"],
          crew: providers
            .filter(worksHere)
            .map(({ providerId }) => agentLook(providerId)),
          boxes: sessions,
          nothingBrought: run.status === "idle",
          panels: {
            agents: <AgentsPanel picker={picker} usable={usable} />,
            work: (
              <WorkPanel
                key={scope.hostId}
                scan={scan}
                picker={picker}
                hostId={streamHostId}
                onTaskOpens={makeWayForTask}
              />
            ),
          },
          onStep: showStep,
          onDone: () => {
            if (end("completed", step)) openDraft();
          },
          onSkip: (last) => {
            if (end("skipped", last)) openDraft();
          },
        }}
      />
    </>
  );
}

/**
 * The sessions of an agent that is off start unticked, whichever of the two is
 * known first. Only a change to the agent counts: what the person ticked
 * themselves stays, until they pick another computer.
 */
function useLeaveOutAgentsThatAreOff(
  hostId: string | null,
  providers: readonly ProviderCliState[],
  { state, dispatch }: SessionImportScanHandle,
): void {
  const { scannedProviders, disabledHarnesses } = state;
  /** The agents whose sessions were left out here. */
  const leftOut = useRef<ReadonlySet<GuiHarnessId>>(new Set());
  const readHostId = useRef(hostId);
  useEffect(() => {
    const next = new Set(leftOut.current);
    if (readHostId.current !== hostId) {
      readHostId.current = hostId;
      for (const harness of leftOut.current) {
        if (!disabledHarnesses.has(harness)) next.delete(harness);
      }
    }
    for (const { providerId, enabled } of providers) {
      const harness = providerIdToGuiHarnessId(providerId);
      if (!scannedProviders.includes(harness)) continue;
      if (enabled !== next.has(harness)) continue;
      if (enabled) next.delete(harness);
      else next.add(harness);
      if (enabled === disabledHarnesses.has(harness))
        dispatch({ kind: "providerScopeToggled", harness });
    }
    leftOut.current = next;
  }, [hostId, providers, scannedProviders, disabledHarnesses, dispatch]);
}

function AgentsPanel(props: {
  readonly picker: OnboardingHostPicker;
  readonly usable: boolean;
}): ReactNode {
  const { picker } = props;
  const noOwnComputer = useNoOwnComputer();
  return (
    <div className="onboarding-provider-panel flex h-full min-h-0 w-full flex-col">
      <OnboardingHostPickerBar
        picker={picker}
        className="onboarding-device-picker"
      />
      {props.usable || noOwnComputer ? (
        <OnboardingDetectedAgents key={picker.scope.hostId} />
      ) : (
        <OnboardingHostUnavailableNotice picker={picker} refusal={null} />
      )}
    </div>
  );
}

function WorkPanel(props: {
  readonly scan: SessionImportScanHandle;
  readonly picker: OnboardingHostPicker;
  /** The computer the sessions are imported on. */
  readonly hostId: string | null;
  readonly onTaskOpens: () => void;
}): ReactNode {
  const { hostId, onTaskOpens } = props;
  // A task of the import can take a while to open. Whoever has moved on by then
  // is not taken away from where they are.
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  return (
    <OnboardingSessionImportStage
      scan={props.scan}
      hostPicker={props.picker}
      onImportStarted={() => {
        if (hostId !== null) {
          useFirstTaskGuideStore.getState().rememberImport(hostId);
        }
      }}
      onBeforeTaskOpen={() => {
        if (here.current) onTaskOpens();
        return Promise.resolve(here.current);
      }}
    />
  );
}

const worksHere = (agent: ProviderCliState): boolean =>
  agent.enabled &&
  (agent.providerId === "traycer" ||
    agent.candidates.some(({ available }) => available));

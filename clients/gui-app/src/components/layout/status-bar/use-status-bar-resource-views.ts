import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
} from "react";
import { subscribeDesktopAppResourceUsage } from "@/hooks/resources/use-desktop-app-resource-usage";
import { useGlobalResourcesPreCheckUnsupported } from "@/hooks/resources/use-global-resources-unsupported";
import {
  statusBarResourceMetricViews,
  statusBarResourceSegmentLabel,
  type StatusBarResourceMetricView,
} from "@/lib/resources/status-bar-resource-reading";
import { CPU_WARNING_PERCENT } from "@/lib/layout/reading-density";
import { EMPTY_GLOBAL_RESOURCE_PROJECTION } from "@/stores/resources/resources-registry";
import { useRegionValues } from "@/lib/layout-overrides";
import {
  shownResourceMetrics,
  type ResourceMetric,
} from "@/lib/layout/layout-values";
import { useSampleScene } from "@/components/sample-workspace/sample-scene-context";
import { SAMPLE_RESOURCE_VALUES } from "@/components/sample-workspace/sample-workspace-scene";
import {
  currentViewerGeneration,
  subscribeViewerGeneration,
} from "@/stores/auth/viewer-generation";
import {
  useWsStreamClient,
  readStreamClientViewerGeneration,
} from "@/lib/host/stream-runtime-context";
import {
  type ResourceDisplayBinding,
  type ResourceDisplayCut,
  displayedResources,
  holdResourceDisplay,
  isResourceDisplayLive,
} from "./resource-display-clock";

function useDisplayScope(hostId: string | null) {
  const client = useWsStreamClient();
  const viewer = useSyncExternalStore(
    subscribeViewerGeneration,
    currentViewerGeneration,
    currentViewerGeneration,
  );
  const owner = client && readStreamClientViewerGeneration(client);
  return useMemo(
    () =>
      owner !== null && owner !== viewer ? null : { hostId, client, viewer },
    [hostId, client, viewer, owner],
  );
}

const CPU_ONLY: ReadonlyArray<ResourceMetric> = ["cpu"];

interface ResourceDisplay {
  readonly views: readonly StatusBarResourceMetricView[];
  readonly name: string;
  readonly warning: boolean;
}

export interface ResourceReadings {
  readonly metrics: readonly ResourceMetric[];
  readonly subscribe: (notify: () => void) => () => void;
  readonly read: () => ResourceDisplay;
}

export function useResourceOutput<
  T extends string | boolean | null | undefined,
>(readings: ResourceReadings, select: (display: ResourceDisplay) => T): T {
  const snapshot = () => select(readings.read());
  return useSyncExternalStore(readings.subscribe, snapshot, snapshot);
}

// The trigger owns the two subscriptions. Changing the metric list or
// mounting a tooltip must not restart the sampler or lose its last reply.
function createListeners() {
  const listeners = new Set<() => void>();
  return {
    subscribe: (notify: () => void) => {
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
    publish: () => {
      for (const notify of listeners) notify();
    },
  };
}

interface ReadingScope {
  readonly hostId: string | null;
  readonly hostLabel: string;
  readonly hasExplicitPick: boolean;
  readonly watchesThisMachine: boolean;
  readonly compact: boolean;
  readonly active: boolean;
}

export function useStatusBarResourceMetrics(
  input: ReadingScope,
): ResourceReadings {
  const { hostId, hostLabel, hasExplicitPick, watchesThisMachine, compact } =
    input;
  const settings = useRegionValues("resourceMonitor");
  const metrics = useMemo(
    () => (compact ? CPU_ONLY : shownResourceMetrics(settings)),
    [compact, settings],
  );
  const precheck = useGlobalResourcesPreCheckUnsupported();
  const sample = useSampleScene();
  const live = input.active && metrics.length > 0 && !sample;
  const local = live && watchesThisMachine;
  const listeners = useMemo(() => createListeners(), []);
  const scope = useDisplayScope(hostId);
  const binding = useMemo(
    () =>
      live && scope ? { ...scope, local, hasExplicitPick, precheck } : null,
    [live, scope, local, hasExplicitPick, precheck],
  );
  useLayoutEffect(
    () =>
      binding ? holdResourceDisplay(binding, listeners.publish) : undefined,
    [binding, listeners],
  );
  useEffect(() => {
    if (!local) return;
    const publishLive = () => {
      if (isResourceDisplayLive()) listeners.publish();
    };
    const release = subscribeDesktopAppResourceUsage(publishLive);
    publishLive();
    return release;
  }, [local, listeners]);

  return useMemo(
    () =>
      createReadings({
        metrics,
        subscribe: listeners.subscribe,
        binding,
        precheck,
        hostId,
        hostLabel,
        hasExplicitPick,
        sample,
      }),
    [
      metrics,
      listeners,
      binding,
      precheck,
      hostId,
      hostLabel,
      hasExplicitPick,
      sample,
    ],
  );
}

// All selections for a trigger share the same derivation. Keep only the
// current inputs so a rounded-away delta still counts in the next sum.
function createReadings(
  input: Pick<ReadingScope, "hostId" | "hostLabel" | "hasExplicitPick"> &
    Pick<ResourceReadings, "metrics" | "subscribe"> & {
      readonly binding: ResourceDisplayBinding | null;
      readonly precheck: boolean;
      readonly sample: boolean;
    },
): ResourceReadings {
  const {
    metrics,
    subscribe,
    binding,
    precheck,
    hostId,
    hostLabel,
    hasExplicitPick,
    sample,
  } = input;
  let previous:
    | {
        readonly header: ResourceDisplayCut["header"];
        readonly desktop: ResourceDisplayCut["desktop"];
        readonly unsupported: boolean;
        readonly display: ResourceDisplay;
      }
    | undefined;
  return {
    metrics,
    subscribe,
    read() {
      const cut = displayedResources(binding);
      const header = cut?.header ?? EMPTY_GLOBAL_RESOURCE_PROJECTION;
      const desktop = cut?.desktop ?? null;
      const unsupported = cut?.unsupported ?? precheck;
      if (
        previous?.header === header &&
        previous.desktop === desktop &&
        previous.unsupported === unsupported
      )
        return previous.display;

      const reading = statusBarResourceMetricViews({
        metrics,
        projection: header,
        watchedHostId: hostId,
        hasExplicitPick,
        desktopApp: desktop,
        globalStreamUnsupported: unsupported,
        hostLabel,
      });
      const views = sample
        ? reading.views.map((view) => ({
            ...view,
            value: SAMPLE_RESOURCE_VALUES[view.metric],
            unavailableReason: null,
            cpuCoresLabel: null,
          }))
        : reading.views;
      const display = {
        views,
        name: statusBarResourceSegmentLabel(views),
        warning:
          !sample &&
          reading.cpuPercent !== null &&
          reading.cpuPercent >= CPU_WARNING_PERCENT,
      };
      previous = { header, desktop, unsupported, display };
      return display;
    },
  };
}

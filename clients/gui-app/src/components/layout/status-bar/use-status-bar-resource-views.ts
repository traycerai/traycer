import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
} from "react";
import type { DesktopAppResourceUsage } from "@/lib/resources/desktop-app-resource-usage";
import {
  getDesktopAppResourceSnapshot,
  subscribeDesktopAppResourceUsage,
} from "@/hooks/resources/use-desktop-app-resource-usage";
import { useGlobalResourcesPreCheckUnsupported } from "@/hooks/resources/use-global-resources-unsupported";
import {
  statusBarResourceMetricViews,
  statusBarResourceSegmentLabel,
  type StatusBarResourceMetricView,
} from "@/lib/resources/status-bar-resource-reading";
import { CPU_WARNING_PERCENT } from "@/lib/layout/reading-density";
import {
  resourcesRegistry,
  type ResourceHeader,
} from "@/stores/resources/resources-registry";
import { useRegionValues } from "@/lib/layout-overrides";
import {
  shownResourceMetrics,
  type ResourceMetric,
} from "@/lib/layout/layout-values";
import { useSampleScene } from "@/components/sample-workspace/sample-scene-context";
import { SAMPLE_RESOURCE_VALUES } from "@/components/sample-workspace/sample-workspace-scene";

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
  // The stream sibling releases its lease in passive cleanup. Disconnect
  // first so that release cannot fan out to already detached readings.
  useLayoutEffect(() => {
    if (!live) return;
    const release = resourcesRegistry.subscribeGlobal(listeners.publish);
    // A delivery may have landed between render and this subscription.
    listeners.publish();
    return release;
  }, [listeners, live]);
  useEffect(() => {
    if (!local) return;
    const release = subscribeDesktopAppResourceUsage(listeners.publish);
    listeners.publish();
    return release;
  }, [listeners, local]);

  return useMemo(
    () =>
      createReadings({
        metrics,
        subscribe: listeners.subscribe,
        local,
        precheck,
        hostId,
        hostLabel,
        hasExplicitPick,
        sample,
      }),
    [
      metrics,
      listeners,
      local,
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
      readonly local: boolean;
      readonly precheck: boolean;
      readonly sample: boolean;
    },
): ResourceReadings {
  const {
    metrics,
    subscribe,
    local,
    precheck,
    hostId,
    hostLabel,
    hasExplicitPick,
    sample,
  } = input;
  let previous:
    | {
        readonly header: ResourceHeader;
        readonly desktop: DesktopAppResourceUsage | null;
        readonly unsupported: boolean;
        readonly display: ResourceDisplay;
      }
    | undefined;
  return {
    metrics,
    subscribe,
    read() {
      const header = resourcesRegistry.getResourceHeader();
      const desktop = local ? getDesktopAppResourceSnapshot() : null;
      const unsupported =
        precheck ||
        resourcesRegistry.getGlobalScopeSupport(hostId) === "unsupported";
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

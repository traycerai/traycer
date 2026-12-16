import type { DesktopAppResourceUsage } from "@/lib/resources/desktop-app-resource-usage";
import { useSyncExternalStore } from "react";
import { replaceEqualDeep } from "@tanstack/react-query";
import {
  getDesktopAppResourceSnapshot,
  subscribeDesktopAppResourceUsage,
} from "@/hooks/resources/use-desktop-app-resource-usage";
import { useGlobalResourcesUnsupported } from "@/hooks/resources/use-global-resources-unsupported";
import { attributedProjection } from "@/lib/resources/headline-resource-summary";
import {
  statusBarResourceMetricViews,
  statusBarResourceReading,
  type StatusBarResourceMetricView,
} from "@/lib/resources/status-bar-resource-reading";
import { CPU_WARNING_PERCENT } from "@/lib/layout/reading-density";
import {
  getGlobalResourceProjection,
  resourcesRegistry,
  type GlobalResourceProjection,
} from "@/stores/resources/resources-registry";
import { useRegionValues } from "@/lib/layout-overrides";
import {
  shownResourceMetrics,
  type ResourceMetric,
} from "@/lib/layout/layout-values";
import { useSampleScene } from "@/components/sample-workspace/sample-scene-context";
import { SAMPLE_RESOURCE_VALUES } from "@/components/sample-workspace/sample-workspace-scene";

const CPU_ONLY: ReadonlyArray<ResourceMetric> = ["cpu"];

interface ResourceScope {
  /** The watched host, for the "too old to stream" verdict and its copy. */
  readonly hostId: string | null;
  readonly hostLabel: string;
  /**
   * Whether that host was PICKED rather than followed - the burden of proof the
   * projection has to meet before its numbers may be printed under this host's
   * name. See `attributedProjection`.
   */
  readonly hasExplicitPick: boolean;
  /**
   * The watched host is THIS computer, so the desktop shell's own processes
   * belong in its total - the same answer the resource monitor's headline
   * gives (`readingShowsLocalDesktop`), so the strip and the panel print one
   * number for one machine.
   */
  readonly watchesThisMachine: boolean;
  readonly compact: boolean;
  readonly printsReadings: boolean;
}

interface Readout {
  readonly views: ReadonlyArray<StatusBarResourceMetricView>;
  readonly cpuWarning: boolean;
}

function subscribeHost(listener: () => void): () => void {
  return resourcesRegistry.subscribeGlobal(listener);
}

function subscribeBoth(listener: () => void): () => void {
  const stopHost = subscribeHost(listener);
  const stopDesktop = subscribeDesktopAppResourceUsage(listener);
  return () => {
    stopHost();
    stopDesktop();
  };
}

function canUseDesktop(
  input: ResourceScope,
  unsupported: boolean,
  metrics: ReadonlyArray<ResourceMetric>,
): boolean {
  const projection = attributedProjection({
    scopeHostId: input.hostId,
    hasExplicitPick: input.hasExplicitPick,
    streamed: getGlobalResourceProjection(),
  });
  const { app, hostTree } = projection;
  // Sample eagerly during negotiation. A rejected stream can still have
  // an attributed per-epic fallback, but Desktop alone is never a total.
  if (app === null && hostTree === null) return !unsupported;

  // A missing RSS value may recover on the next frame. A missing denominator
  // prevents the corresponding share regardless of what Desktop reports.
  return metrics.some((metric) => {
    switch (metric) {
      case "cpu":
        return app?.hostCpuCount !== undefined;
      case "ramShare":
        return app !== null && app.hostTotalMemoryBytes > 0;
      case "memory":
      case "processes":
        return true;
    }
  });
}

/** The strip and the resource button show the same attributed totals. */
export function useStatusBarResourceMetrics(input: ResourceScope): Readout {
  const selected = shownResourceMetrics(useRegionValues("resourceMonitor"));
  const shown = input.compact ? CPU_ONLY : selected;
  const metrics = input.printsReadings ? shown : [];
  const unsupported = useGlobalResourcesUnsupported(input.hostId);
  const sample = useSampleScene();
  // During negotiation start both sources together. An unsupported stream
  // can still supply a per-epic fallback. Watch only its presence here.
  const needsDesktop =
    input.watchesThisMachine && metrics.length > 0 && !sample;
  const canSample = () =>
    needsDesktop && canUseDesktop(input, unsupported, metrics);
  const local = useSyncExternalStore(
    needsDesktop ? subscribeHost : skipSubscription,
    canSample,
    canSample,
  );
  const read = createReadoutReader({
    input,
    metrics,
    globalStreamUnsupported: unsupported,
    sample,
    local,
  });
  const subscribe = local ? subscribeBoth : subscribeHost;
  return useSyncExternalStore(
    sample || metrics.length === 0 ? skipSubscription : subscribe,
    read,
    read,
  );
}

function skipSubscription(): () => void {
  return () => undefined;
}

// Keep only the display snapshot stable. Both stores retain full precision,
// so a sub-digit change from either side contributes to the very next sum.
function createReadoutReader(options: {
  readonly input: ResourceScope;
  readonly metrics: ReadonlyArray<ResourceMetric>;
  readonly globalStreamUnsupported: boolean;
  readonly sample: boolean;
  readonly local: boolean;
}): () => Readout {
  const { input, metrics, globalStreamUnsupported, sample, local } = options;
  let previous: Readout | undefined;
  let lastHost: GlobalResourceProjection | undefined;
  let lastDesktop: DesktopAppResourceUsage | null | undefined;
  return () => {
    const projection = getGlobalResourceProjection();
    const desktopApp = local ? getDesktopAppResourceSnapshot() : null;
    if (
      previous !== undefined &&
      projection === lastHost &&
      desktopApp === lastDesktop
    ) {
      return previous;
    }
    lastHost = projection;
    lastDesktop = desktopApp;
    const views = statusBarResourceMetricViews({
      metrics,
      projection,
      watchedHostId: input.hostId,
      hasExplicitPick: input.hasExplicitPick,
      desktopApp,
      globalStreamUnsupported,
      hostLabel: input.hostLabel,
    });
    const attributed = attributedProjection({
      scopeHostId: input.hostId,
      hasExplicitPick: input.hasExplicitPick,
      streamed: projection,
    });
    const cpu =
      !sample && metrics.includes("cpu")
        ? statusBarResourceReading(attributed, desktopApp).cpuPercent
        : null;
    const next: Readout = {
      views: sample
        ? views.map((view) => ({
            ...view,
            value: SAMPLE_RESOURCE_VALUES[view.metric],
            unavailableReason: null,
            cpuCoresLabel: null,
          }))
        : views,
      cpuWarning: cpu !== null && cpu >= CPU_WARNING_PERCENT,
    };
    previous = previous === undefined ? next : replaceEqualDeep(previous, next);
    return previous;
  };
}

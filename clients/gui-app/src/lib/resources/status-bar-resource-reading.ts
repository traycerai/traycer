import type { ResourceMetric } from "@/lib/layout/layout-values";
import type { DesktopAppResourceUsage } from "@/lib/resources/desktop-app-resource-usage";
import {
  formatCpuPercent,
  formatMemoryBytes,
  formatProcessCount,
  formatRamSharePercent,
} from "@/lib/resources/format-resource-usage";
import {
  attributedProjection,
  hostMemorySharePercent,
  hostCpuSharePercent,
  hostCpuCoresLabel,
} from "@/lib/resources/headline-resource-summary";
import type { ResourceHeader } from "@/stores/resources/resources-registry";

/**
 * To match the resource monitor, callers include the desktop shell only
 * when watching this machine. Resolve fields separately for unavailable
 * messages instead of using the panel's owner trees and PSS metric.
 */
export interface StatusBarResourceReading {
  readonly cpuPercent: number | null;
  readonly cpuCoresLabel: string | null;
  readonly memoryBytes: number | null;
  readonly processCount: number | null;
  /**
   * Share of the machine's total RAM. `null` wherever no total-memory reading
   * exists to divide by — which is EVERY desktop-app reading, since the only
   * total the app has is the watched host's, and that host is not necessarily
   * (or even usually) the machine this window runs on.
   */
  readonly ramSharePercent: number | null;
}

const EMPTY_READING: StatusBarResourceReading = {
  cpuPercent: null,
  cpuCoresLabel: null,
  memoryBytes: null,
  processCount: null,
  ramSharePercent: null,
};

/** Short column headings, sized for a 24px strip rather than the panel. */
export const METRIC_LABELS: Record<ResourceMetric, string> = {
  cpu: "cpu",
  memory: "mem",
  processes: "procs",
  ramShare: "ram",
};

export interface StatusBarResourceMetricView {
  readonly metric: ResourceMetric;
  readonly label: string;
  /** `null` renders the dash; `unavailableReason` then says why. */
  readonly value: string | null;
  readonly unavailableReason: string | null;
  readonly cpuCoresLabel: string | null;
}

export function metricTooltipLabel(
  view: StatusBarResourceMetricView,
): string | null {
  return view.unavailableReason ?? view.cpuCoresLabel;
}

/**
 * Pass the projection attributed by `statusBarResourceMetricViews`. This
 * function cannot detect a foreign host. Fall back by field presence to
 * the host process because hosts before 1.2 lack `hostTree`.
 *
 * Never show the shell alone under the host's name. Both memory readings
 * measure working sets, so their bytes can be added.
 */
export function statusBarResourceReading(
  projection: ResourceHeader,
  desktopApp: DesktopAppResourceUsage | null,
): StatusBarResourceReading {
  const base = projection.hostTree ?? projection.app;
  if (base === null) return EMPTY_READING;
  // Since 1.5 a sample can lack RSS but still report CPU and process count.
  const memoryBytes =
    base.rssBytes === null ? null : base.rssBytes + (desktopApp?.rssBytes ?? 0);
  // Only local readings include desktop share. Add it directly to the host
  // share and scale it by CPU count for the cores label.
  const desktopShare = desktopApp?.cpuSharePercent ?? 0;
  const perCore =
    base.cpuPercent + desktopShare * (projection.app?.hostCpuCount ?? 0);
  const hostShare = hostCpuSharePercent(base.cpuPercent, projection.app);
  return {
    cpuPercent: hostShare === null ? null : hostShare + desktopShare,
    cpuCoresLabel: hostCpuCoresLabel(perCore, projection.app),
    memoryBytes,
    processCount: base.processCount + (desktopApp?.processCount ?? 0),
    // `hostTotalMemoryBytes` rides on the host `app` snapshot, so the share is
    // available even where the tree total came from the pre-@1.2 fallback
    // above — numerator and denominator then describe the same (smaller) set,
    // which is the only thing a share has to be true of.
    ramSharePercent: hostMemorySharePercent(memoryBytes, projection.app),
  };
}

/**
 * The whole segment, in the order the store holds — which is the canonical
 * metric order, not the order the user switched things on in, so the strip
 * reads the same for everybody.
 *
 * A `null` value is always paired with a sentence, because a bare dash in a
 * 24px strip is indistinguishable between "no data yet", "not on this build"
 * and "this host is too old" — three states with three different remedies.
 */
export function statusBarResourceMetricViews(input: {
  readonly metrics: ReadonlyArray<ResourceMetric>;
  /** Straight from the registry — attributed here, before a number is read. */
  readonly projection: ResourceHeader;
  readonly watchedHostId: string | null;
  readonly hasExplicitPick: boolean;
  readonly desktopApp: DesktopAppResourceUsage | null;
  /** The watched host cannot serve a global `resources.subscribe` at all. */
  readonly globalStreamUnsupported: boolean;
  readonly hostLabel: string;
}): {
  readonly views: readonly StatusBarResourceMetricView[];
  readonly cpuPercent: number | null;
} {
  // Attribute before reading. Without a global stream the registry can fall
  // back to ambient per-epic totals from another host. The strip has no host
  // label and a foreign number would also hide the unsupported-host message.
  const projection = attributedProjection({
    scopeHostId: input.watchedHostId,
    hasExplicitPick: input.hasExplicitPick,
    streamed: input.projection,
  });
  const reading = statusBarResourceReading(projection, input.desktopApp);
  const views = input.metrics.map((metric) => {
    const value = formatStatusBarMetric(metric, reading);
    return {
      metric,
      label: METRIC_LABELS[metric],
      cpuCoresLabel: metric === "cpu" ? reading.cpuCoresLabel : null,
      value,
      unavailableReason:
        value === null
          ? unavailableReason({
              metric,
              globalStreamUnsupported: input.globalStreamUnsupported,
              hasSample: projection.sampledAt !== null,
              hostTotalMemoryKnown:
                projection.app !== null &&
                projection.app.hostTotalMemoryBytes > 0,
              hostCpuCountKnown: projection.app?.hostCpuCount !== undefined,
              hostLabel: input.hostLabel,
            })
          : null,
    };
  });
  return { views, cpuPercent: reading.cpuPercent };
}

function formatStatusBarMetric(
  metric: ResourceMetric,
  reading: StatusBarResourceReading,
): string | null {
  switch (metric) {
    case "cpu":
      return reading.cpuPercent === null
        ? null
        : formatCpuPercent(reading.cpuPercent);
    case "memory":
      return reading.memoryBytes === null
        ? null
        : formatMemoryBytes(reading.memoryBytes);
    case "processes":
      return reading.processCount === null
        ? null
        : formatProcessCount(reading.processCount);
    case "ramShare":
      // RAM precision stays independent of CPU's sub-1% tier.
      return reading.ramSharePercent === null
        ? null
        : formatRamSharePercent(reading.ramSharePercent);
  }
}

const METRIC_SUBJECTS: Record<ResourceMetric, string> = {
  cpu: "CPU usage",
  memory: "memory usage",
  processes: "a process count",
  // Reached only when the host DID report a total: the share is then missing
  // its numerator, which is this sample's memory reading.
  ramShare: "the memory reading a RAM share divides",
};

/**
 * Show waiting when the stream is not known to be unsupported and the
 * current projection has no sample. RSS can be missing for one sample,
 * but a zero total means the host does not report its memory capacity.
 */
function unavailableReason(input: {
  readonly metric: ResourceMetric;
  readonly globalStreamUnsupported: boolean;
  readonly hasSample: boolean;
  readonly hostTotalMemoryKnown: boolean;
  readonly hostCpuCountKnown: boolean;
  readonly hostLabel: string;
}): string {
  if (input.globalStreamUnsupported) {
    return `${input.hostLabel} is running an older Traycer host, which doesn't stream resource usage. Update it to see its processes here.`;
  }
  if (input.hasSample) {
    if (input.metric === "cpu" && !input.hostCpuCountKnown) {
      return `${input.hostLabel} doesn't report how many processors it has, so there is no total to take a CPU share of.`;
    }
    if (input.metric === "ramShare" && !input.hostTotalMemoryKnown) {
      return `${input.hostLabel} doesn't report how much memory it has, so there is no total to take a share of.`;
    }
    return `${input.hostLabel} didn't report ${METRIC_SUBJECTS[input.metric]} in this sample.`;
  }
  return "Waiting for resource data.";
}

/**
 * The button's whole accessible name: what it is, then each metric the strip is
 * showing and what it currently reads.
 *
 * `label: value` per metric, in the order they are drawn, so the name matches
 * the readout left to right. An unavailable metric says so rather than being
 * dropped - a name that silently omitted it would leave a reader who turned
 * the metric on with no way to tell it from one this build never draws.
 */
export function statusBarResourceSegmentLabel(
  views: ReadonlyArray<StatusBarResourceMetricView>,
): string {
  if (views.length === 0) return "Resources, no metrics selected";
  const readings = views
    .map(
      (view) =>
        `${view.label} ${view.value ?? "unavailable"}${view.cpuCoresLabel === null ? "" : ` (${view.cpuCoresLabel})`}`,
    )
    .join(", ");
  return `Resources: ${readings}`;
}

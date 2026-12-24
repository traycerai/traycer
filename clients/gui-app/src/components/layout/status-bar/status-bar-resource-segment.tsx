import {
  Fragment,
  useCallback,
  type ComponentProps,
  type ComponentPropsWithoutRef,
  type ReactNode,
  type Ref,
} from "react";
import { Cpu } from "lucide-react";
import { useLayoutRegion } from "@/components/layout-editor/use-layout-region";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { UNAVAILABLE_DASH } from "@/lib/resources/memory-metric";
import {
  METRIC_LABELS,
  metricTooltipLabel,
  type StatusBarResourceMetricView,
} from "@/lib/resources/status-bar-resource-reading";
import { cn } from "@/lib/utils";
import {
  useResourceOutput,
  type ResourceReadings,
  useStatusBarResourceMetrics,
} from "@/components/layout/status-bar/use-status-bar-resource-views";
import { useRegionDensity } from "@/lib/layout-overrides";
import { resolveReadingDensity } from "@/lib/layout/reading-density";
import { RUNNING_LOW_TEXT_CLASS_NAME } from "@/lib/rate-limits/window-severity";

interface StatusBarResourceSegmentProps extends ComponentPropsWithoutRef<"button"> {
  /** The watched host, for the "too old to stream" verdict and its copy. */
  readonly hostId: string | null;
  readonly hostLabel: string;
  /**
   * Whether that host was PICKED rather than followed — the burden of proof the
   * projection has to meet before its numbers may be printed under this host's
   * name. See `attributedProjection`.
   */
  readonly hasExplicitPick: boolean;
  /**
   * The watched host is this computer, so the desktop shell counts in its
   * total, as it does in the resource monitor's headline
   * (`readingShowsLocalDesktop`).
   */
  readonly watchesThisMachine: boolean;
  /**
   * Radix injects this through `PopoverTrigger asChild`. Declared for the same
   * reason `EpicsFilterTrigger` declares it: the slot hands the trigger's ref
   * and handlers to this component, and they have to reach the real `<button>`.
   */
  readonly ref?: Ref<HTMLButtonElement>;
  /** `false` for every passive mount: the Settings preview, an option picture. */
  readonly interactive: boolean;
}

/**
 * The strip's right-hand readout, and the resource monitor's trigger.
 *
 * Pinned to the strip's right edge at its natural width (`shrink-0`) and
 * printing every selected metric with its label at every window width: the
 * usage cluster to its left is the box that gives way, scrolling its readings
 * rather than pushing this readout off the strip, so nothing here has to
 * shorten itself for a narrow window.
 *
 * It renders no popover of its own: `ResourceMonitorPopover` owns the single
 * always-mounted `resources.subscribe` stream, and mounting that popover CLOSED
 * around this segment is exactly what keeps these numbers live without anybody
 * opening anything. So this is a trigger, never a second reader.
 */
export function StatusBarResourceSegment(props: StatusBarResourceSegmentProps) {
  const {
    hostId,
    hostLabel,
    hasExplicitPick,
    watchesThisMachine,
    interactive,
    className,
    ref,
    ...buttonProps
  } = props;
  const compact =
    resolveReadingDensity(useRegionDensity("resourceMonitor"), "status-bar") ===
    "compact";
  const readings = useStatusBarResourceMetrics({
    active: true,
    hostId,
    hostLabel,
    hasExplicitPick,
    watchesThisMachine,
    compact,
  });
  const { metrics } = readings;
  const { ref: regionRef } = useLayoutRegion({
    regionId: "resourceMonitor",
    instanceId: null,
  });
  const icon = <Cpu className="size-3 shrink-0" aria-hidden />;
  const setMergedRef = useCallback(
    (node: HTMLButtonElement | null) => {
      regionRef(node);
      if (typeof ref === "function") {
        ref(node);
      } else if (ref) {
        ref.current = node;
      }
    },
    [ref, regionRef],
  );

  const readout = (): ReactNode => {
    if (compact || metrics.length === 0) {
      // Both forms share the tooltip anchor. Keep it mounted when a change
      // of density reveals an empty selection behind the compact CPU icon.
      return (
        <TooltipWrapper
          label={<CompactTooltip readings={readings} />}
          side="top"
          sideOffset={6}
          align={undefined}
        >
          <CompactResourceIcon readings={readings}>{icon}</CompactResourceIcon>
        </TooltipWrapper>
      );
    }
    return (
      <>
        {icon}
        {metrics.map((metric, index) => (
          <Fragment key={metric}>
            {index === 0 ? null : (
              <span aria-hidden className="text-muted-foreground/60">
                ·
              </span>
            )}
            <LiveStatusBarMetric readings={readings} index={index} />
          </Fragment>
        ))}
      </>
    );
  };

  return (
    <ResourceButton
      readings={readings}
      ref={interactive ? setMergedRef : ref}
      type="button"
      data-testid="status-bar-resource-segment"
      {...buttonProps}
      className={cn(
        "inline-flex h-6 max-w-full shrink-0 items-center gap-1.5 px-2 text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        className,
      )}
    >
      {readout()}
    </ResourceButton>
  );
}

// The name replaces the button contents for assistive technology. Receiving
// children from the parent keeps their anchors stable when only the name moves.
export function ResourceButton({
  readings,
  ...props
}: ComponentProps<"button"> & {
  readonly readings: ResourceReadings;
}) {
  const name = useResourceOutput(readings, (display) =>
    "aria-label" in props ? props["aria-label"] : display.name,
  );
  return <button aria-label={name} {...props} />;
}

interface ReadingProps {
  readonly readings: ResourceReadings;
}

function CompactTooltip({ readings }: ReadingProps) {
  return useResourceOutput(readings, ({ views }) => {
    if (views.length === 0) return "No metrics selected";
    const { unavailableReason, value, cpuCoresLabel } = views[0];
    return (
      unavailableReason ??
      (value === null
        ? null
        : `CPU ${value}${cpuCoresLabel === null ? "" : ` (${cpuCoresLabel})`}`)
    );
  });
}

function CompactResourceIcon({
  readings,
  ...props
}: ReadingProps & ComponentProps<"span">) {
  const empty = readings.metrics.length === 0;
  const warning = useResourceOutput(
    readings,
    (display) => !empty && display.warning,
  );
  return (
    <span
      {...props}
      className={cn(
        "inline-flex items-center",
        warning && RUNNING_LOW_TEXT_CLASS_NAME,
        props.className,
      )}
      data-testid={
        empty
          ? "status-bar-resource-no-metrics"
          : "status-bar-resource-cpu-icon"
      }
    />
  );
}

interface MetricProps extends ReadingProps {
  readonly index: number;
}

function MetricTooltip({ readings, index }: MetricProps) {
  return useResourceOutput(readings, ({ views }) =>
    metricTooltipLabel(views[index]),
  );
}

function MetricValue({ readings, index }: MetricProps) {
  const value = useResourceOutput(readings, ({ views }) => views[index].value);
  const metric = readings.metrics[index];
  const warning = useResourceOutput(
    readings,
    (display) => metric === "cpu" && display.warning,
  );
  return metricValue(METRIC_LABELS[metric], value, warning);
}

export function LiveStatusBarMetric(props: MetricProps) {
  const { readings, index } = props;
  // An absent label must stay null so the wrapper uses its plain Slot.
  const hasTooltip = useResourceOutput(
    readings,
    ({ views }) => metricTooltipLabel(views[index]) !== null,
  );
  return (
    <MetricFrame
      metric={readings.metrics[index]}
      label={METRIC_LABELS[readings.metrics[index]]}
      tooltip={hasTooltip ? <MetricTooltip {...props} /> : null}
    >
      <MetricValue {...props} />
    </MetricFrame>
  );
}

/** Static pictures do not acquire a stream or a desktop sampler. */
export function StatusBarMetric(props: {
  readonly view: StatusBarResourceMetricView;
  readonly warning: boolean;
}) {
  const { view, warning } = props;
  return (
    <MetricFrame
      metric={view.metric}
      label={view.label}
      tooltip={metricTooltipLabel(view)}
    >
      {metricValue(view.label, view.value, warning)}
    </MetricFrame>
  );
}

function MetricFrame(props: {
  readonly metric: StatusBarResourceMetricView["metric"];
  readonly label: string;
  readonly tooltip: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <TooltipWrapper
      label={props.tooltip}
      side="top"
      sideOffset={6}
      align={undefined}
    >
      <span
        className="inline-flex min-w-0 items-center gap-1"
        data-testid={`status-bar-resource-metric-${props.metric}`}
      >
        <span className="text-muted-foreground">{props.label}</span>
        {props.children}
      </span>
    </TooltipWrapper>
  );
}

function metricValue(label: string, value: string | null, warning: boolean) {
  return value === null ? (
    <>
      <span aria-hidden="true">{UNAVAILABLE_DASH}</span>
      <span className="sr-only">{label}: unavailable</span>
    </>
  ) : (
    <span className={cn("truncate", warning && RUNNING_LOW_TEXT_CLASS_NAME)}>
      {value}
    </span>
  );
}

export function CpuReading({ readings }: ReadingProps) {
  const warning = useResourceOutput(readings, (display) => display.warning);
  return (
    <span
      data-testid="resource-cpu-reading"
      className={cn(
        "inline-flex items-center gap-1.5",
        warning && RUNNING_LOW_TEXT_CLASS_NAME,
      )}
    >
      <Cpu className="size-3.5" aria-hidden />
      <CpuReadingText readings={readings} />
    </span>
  );
}

function CpuReadingText({ readings }: ReadingProps) {
  const value = useResourceOutput(readings, ({ views }) => views[0].value);
  return (
    <span className="min-w-6 text-end tabular-nums">{`cpu ${value ?? UNAVAILABLE_DASH}`}</span>
  );
}

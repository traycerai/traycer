import type { ReactNode } from "react";
import { Box, Laptop, Monitor, MonitorSmartphone, Server } from "lucide-react";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { cn } from "@/lib/utils";

/**
 * A host's glyph.
 *
 * The old list drew a CLOUD on every row — including the laptop the app was
 * running on. That single wrong icon is most of why the local host read as
 * a different species from itself in the section below. The glyph now answers
 * "what kind of host is this?": the one on this computer, another computer you
 * own, or a sandbox. Another computer is reached over a relay, and is still a
 * computer: a cloud there read as a sandbox.
 */
export function HostGlyph(props: {
  readonly host: HostScopeOption;
  readonly className: string | undefined;
}): ReactNode {
  // Each branch returns a fixed element rather than picking a component and
  // rendering it as `<Icon />`. Selecting the TYPE at render time makes it a
  // component created during render, which remounts the subtree whenever the
  // host changes kind (and trips `react-hooks/static-components`).
  const className = cn("shrink-0", props.className);
  if (props.host.isLocalMachine) {
    return <Laptop className={className} aria-hidden />;
  }
  if (props.host.sandbox !== null) {
    return <Box className={className} aria-hidden />;
  }
  if (props.host.entry?.kind === "remote") {
    return <Monitor className={className} aria-hidden />;
  }
  if (props.host.entry?.kind === "mock") {
    return <Server className={className} aria-hidden />;
  }
  return <MonitorSmartphone className={className} aria-hidden />;
}

const DOT_TONE = {
  live: "bg-emerald-500",
  warn: "bg-amber-500",
  idle: "bg-muted-foreground/45",
} as const;

/**
 * The presence dot: a still dot in the host's tone. A host being reachable is
 * a state, not work in progress, so the dot never pulses.
 */
export function HostPresenceDot(props: {
  readonly tone: "live" | "warn" | "idle";
  readonly className: string | undefined;
}): ReactNode {
  return (
    <span
      className={cn("relative inline-flex size-1.5 shrink-0", props.className)}
      aria-hidden
    >
      <span
        className={cn(
          "relative inline-flex h-full w-full rounded-full",
          DOT_TONE[props.tone],
        )}
      />
    </span>
  );
}

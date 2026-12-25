import type {
  SimulatorPlatformAvailability,
  SimulatorStatusResponse,
} from "@traycer/protocol/host/simulator/schemas";

// The words of the reference's `host-overview-simulators-tab.tsx`.

interface SimulatorSwitch {
  readonly enabled: boolean;
  readonly locked: boolean;
  readonly unreadable: boolean;
  readonly writing: boolean;
  readonly write: (next: { readonly enabled: boolean }) => void;
}

export type SimulatorStatusPhase =
  | "unadvertised"
  | "checking"
  | "failed"
  | "read";

export function enabledRowDescription(input: {
  readonly rowDescription: string;
  readonly switches: SimulatorSwitch;
  readonly status: SimulatorStatusResponse | null;
  readonly statusPhase: SimulatorStatusPhase;
  readonly hostName: string;
}): string {
  const { rowDescription, status, statusPhase, hostName } = input;
  if (input.switches.unreadable) {
    return "Couldn't read this host's mobile simulators setting. Repair Traycer's config.json on that computer, or back it up before resetting it, then reopen Settings.";
  }
  if (input.switches.enabled) return rowDescription;
  if (statusPhase === "checking") {
    return `${rowDescription} Checking what ${hostName} can run.`;
  }
  if (statusPhase === "failed") {
    return `${rowDescription} Couldn't check what ${hostName} can run.`;
  }
  if (status === null) return rowDescription;
  if (
    status.packState.kind === "unsupported" &&
    status.platforms.some((platform) => platform.available)
  ) {
    return `${rowDescription} ${status.packState.reason ?? ""}`.trim();
  }
  return `${rowDescription} ${platformSummary(status.platforms)}`;
}

export const PLATFORM_LABELS = { ios: "iOS", android: "Android" } as const;

function platformSummary(
  platforms: readonly SimulatorPlatformAvailability[],
): string {
  return platforms
    .map((platform) => {
      const label = PLATFORM_LABELS[platform.platform];
      return platform.available
        ? `${label} available.`
        : `${label}: ${platform.reason ?? "not available on this host."}`;
    })
    .join(" ");
}

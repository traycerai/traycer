/**
 * `/api/sandboxes` answers as traycer-server's `toSandboxView` writes them,
 * for a caller that opted in to macOS: one Linux, one Windows and one Mac row.
 * A Mac has no hourly price.
 */
const LINUX_ROW = {
  id: "01jbz8k3m4n5p6q7r8s9t0linux",
  hostId: "8f6f2d7e-1f43-4c1e-9d63-1e3a7d2c9b10",
  kind: "agent",
  provider: "firecracker",
  wakeBudgetMs: 300_000,
  region: "us-east",
  os: "linux",
  cpus: 2,
  memoryMb: 4096,
  diskMb: 20480,
  displayName: "linux-box",
  state: "awake",
  updating: false,
  frozen: false,
  frozenAt: null,
  suspendedSessionEndsAt: null,
  failureCode: null,
  idleMinutes: null,
  burst: false,
  setupBuild: false,
  createdByHostId: null,
  createdByAgentId: null,
  createdAt: 1_791_000_000_000,
  lastTransitionAt: 1_791_000_010_000,
  lastActivityAt: null,
  destroyedAt: null,
  guestConfigured: true,
  guestConfigFailureReason: null,
  lowDiskFreeMb: null,
  phase: "ready",
  degradedHop: null,
  routes: null,
  priceMcPerHour: { awakeMc: 120, suspendedMc: 4, stoppedMc: 2 },
  environmentId: "env_personal",
  createdBy: null,
  wakePayer: null,
  payerTeamId: null,
  keptBy: null,
  keptAt: null,
  restingSince: null,
  destroyAfterRestingMinutes: null,
  destroyAt: null,
  createdByTaskId: null,
  createdByAgentName: null,
  createdByTaskTitle: null,
  operation: null,
  regionLabel: "US East",
  withdrawalEndsAt: null,
} as const;

export const SANDBOX_LINUX_ROW_WIRE = LINUX_ROW;

export const SANDBOX_WINDOWS_ROW_WIRE = {
  ...LINUX_ROW,
  id: "01jbz8k3m4n5p6q7r8s9t0winds",
  hostId: "1c0b8a52-6d0e-4b53-9a57-2f4f2d7a9c12",
  provider: "gce-windows",
  os: "windows",
  cpus: 4,
  memoryMb: 16_384,
  diskMb: 102_400,
  displayName: "windows-box",
} as const;

export const SANDBOX_MAC_ROW_WIRE = {
  ...LINUX_ROW,
  id: "01jbz8k3m4n5p6q7r8s9t0macos",
  hostId: "2d1c9b63-7e1f-4c64-8b68-3a5f3e8b0d23",
  provider: "daytona-mac",
  region: "us",
  os: "macos",
  cpus: 8,
  memoryMb: 16_384,
  diskMb: 102_400,
  displayName: "mac-box",
  priceMcPerHour: null,
  regionLabel: null,
} as const;

/** `GET /api/sandboxes`. */
export const SANDBOX_MACOS_LIST_WIRE = {
  sandboxes: [
    SANDBOX_LINUX_ROW_WIRE,
    SANDBOX_WINDOWS_ROW_WIRE,
    SANDBOX_MAC_ROW_WIRE,
  ],
} as const;

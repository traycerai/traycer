import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import {
  access,
  chmod,
  copyFile,
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { platform } from "node:os";
import { delimiter, dirname, join, parse } from "node:path";
import { traycerDataRoot } from "@traycer/protocol/config/data-root";
import { config, isDevBuild } from "../../config";
import { environmentSubdir } from "../host/host-paths";
import { devDesktopSlotForEnvironment } from "../host/dev-desktop-slot";
import { log } from "../app/logger";
import { withDesktopCliLock } from "../host/desktop-cli-lock";
import devWrapperPaths from "./dev-wrapper-paths.json";

/**
 * Stable per-user CLI install layout (Tech Plan Decision 6 / Data Model),
 * environment-scoped to match the CLI package's `store/paths.ts`, under the
 * shared data root (`~/.traycer` by default; `traycerDataRoot()`):
 *
 *   production → ~/.traycer/cli/         (no suffix)
 *   dev        → ~/.traycer/cli/dev/
 *   dev run    → ~/.traycer/cli/dev-runs/<slot>/ when DEV_DESKTOP_SLOT is set
 *   staging    → ~/.traycer/cli/staging/
 *
 *   <slot>/manifest.json   - install record written by Desktop / CLI / package manager
 *   <slot>/bin/traycer     - stable per-user CLI binary the service manifest points at
 *
 * Both Desktop and the CLI install commands resolve the SAME install paths, so
 * the Desktop's view of `~/.traycer/cli/` stays in lockstep with the CLI's own
 * and a dev Desktop never reads the prod slot's manifest. In multi-run dev,
 * the env-propagated run slot selects the per-run install surface while shared
 * CLI config/credentials remain in the normal dev home.
 */
function cliHome(): string {
  return join(traycerDataRoot(), "cli");
}

// Resolve per call because tests or Electron startup may set DEV_DESKTOP_SLOT
// after module load.
function resolveCliSlotHome(): string {
  const devDesktopSlot = devDesktopSlotForEnvironment(
    config.environment,
    process.env,
  );
  return devDesktopSlot === null
    ? environmentSubdir(cliHome(), config.environment)
    : join(cliHome(), "dev-runs", devDesktopSlot);
}

function resolveCliBinDir(): string {
  return join(resolveCliSlotHome(), "bin");
}

// The CLI upgrade temp/extract area (staged-binary swap), kept distinct from
// the slot root. Named "upgrade-staging" for clarity.
function resolveCliStagingDir(): string {
  return join(resolveCliSlotHome(), "upgrade-staging");
}

function resolveCliManifestPath(): string {
  return join(resolveCliSlotHome(), "manifest.json");
}

// The CLI's own `store/paths.ts` `cliLockPath()`, resolved from this side.
// It must stay literally the same file: the whole point is that a CLI
// mutation and this desktop-held section exclude each other through ordinary
// O_CREAT|O_EXCL contention on ONE path.
function resolveCliLockPath(): string {
  return join(resolveCliSlotHome(), ".lock");
}

// Long enough to outlast a CLI-side staging of a ~100 MB binary, which is
// what this would normally be queued behind.
const CLI_SLOT_LOCK_WAIT_MS = 15_000;
const CLI_SLOT_LOCK_POLL_MS = 100;

function resolveDesktopReconcileStatePath(): string {
  return join(resolveCliSlotHome(), "desktop-reconcile.json");
}

export function cliManifestPath(): string {
  return resolveCliManifestPath();
}

/**
 * Path to the Desktop-owned launch-time reconcile sidecar. The renderer
 * `cliManifest()` IPC merges this into the manifest snapshot so the UI can
 * surface package-manager-owned upgrade hints without Desktop writing into
 * an installer-owned manifest file.
 */
export function desktopReconcileStatePath(): string {
  return resolveDesktopReconcileStatePath();
}

export function cliBinDir(): string {
  return resolveCliBinDir();
}

export function stableCliBinaryPath(): string {
  return join(resolveCliBinDir(), cliBinaryName());
}

export function cliStagingDir(): string {
  return resolveCliStagingDir();
}

/**
 * Copy the bundled CLI binary into a writable Desktop-owned staging area
 * (`resolveCliStagingDir()`) so the launch-time
 * reconcile can record a real `pendingUpgrade.stagedBinaryPath` that does
 * not point at packaged app resources or the live (locked) binary. Throws
 * if either the copy itself or the chmod step fails - callers fall back to
 * an upgrade-blocked outcome and skip persisting `pendingUpgrade`.
 */
export async function stageBundledCliForUpgrade(opts: {
  readonly bundledCliPath: string;
  readonly version: string;
}): Promise<string> {
  await mkdir(resolveCliStagingDir(), { recursive: true, mode: 0o755 });
  const base = cliBinaryName();
  const ext = platform() === "win32" ? ".exe" : "";
  const sanitized = opts.version.replace(/[^A-Za-z0-9._-]/g, "_");
  // Embed platform/arch in the staged filename so two staged binaries for
  // different runtimes never collide in `~/.traycer/cli/staging/`. The
  // upgrade rename target (`stableCliBinaryPath`) is platform-native, so
  // the staged copy must be too - `<name>-<version>-<platform>-<arch>[.exe]`.
  const fileName = `${parse(base).name}-${sanitized}-${process.platform}-${process.arch}${ext}`;
  const stagedPath = join(resolveCliStagingDir(), fileName);
  await copyFile(opts.bundledCliPath, stagedPath);
  if (platform() !== "win32") {
    await chmod(stagedPath, 0o755);
  }
  return stagedPath;
}

export function cliBinaryName(): string {
  return platform() === "win32" ? "traycer.exe" : "traycer";
}

/**
 * Platform/arch directory name used by the bundled-CLI staging layout
 * (`resources/cli/<platform>-<arch>/`). NP-7 publishes per-arch binaries
 * (`traycer-darwin-arm64`, `traycer-win32-x64.exe`, ...) and the desktop
 * release workflows rename + stage each one into its arch directory so a
 * universal/multi-arch desktop bundle still has the right binary to run
 * for the current process.
 */
export function bundledCliArchDir(): string {
  return `${process.platform}-${process.arch}`;
}

const BUNDLED_CLI_VERSION_FILENAME = "version.json";
export const BUNDLED_CLI_LOCAL_VERSION = "0.0.0-local";

/**
 * Read the bundled CLI version metadata staged next to the CLI binary.
 * The version file lives in the same directory as the binary itself, so
 * we derive its location from {@link resolveBundledCliPath} - that is the
 * single resolver for the bundled-CLI location (release workflows stage
 * the binary under `<resources>/cli/<platform>-<arch>/`, or under the
 * legacy flat `<resources>/cli/`, and the version marker sits beside it).
 *
 * Returns `0.0.0-local` when no metadata file is present - local dev
 * builds stage the SEA binary without a version marker and we don't want
 * a missing file to break newest-wins reconciliation.
 */
export async function readBundledCliVersion(): Promise<string> {
  const bundledPath = await resolveBundledCliPath();
  if (bundledPath !== null) {
    const versionFile = join(
      dirname(bundledPath),
      BUNDLED_CLI_VERSION_FILENAME,
    );
    const parsed = await parseBundledVersionFile(versionFile);
    if (parsed !== null) return parsed;
  }
  return BUNDLED_CLI_LOCAL_VERSION;
}

async function parseBundledVersionFile(path: string): Promise<string | null> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    log.warn("[cli] bundled CLI version.json is not valid JSON");
    return null;
  }
  if (parsed === null || typeof parsed !== "object") return null;
  const obj = parsed as Record<string, unknown>;
  if (typeof obj.version !== "string" || obj.version.length === 0) return null;
  return obj.version;
}

/**
 * Desktop reads the slot manifest to locate the installed CLI and decide
 * whether it can upgrade the binary or must defer to its package manager.
 */
export interface CliInstallManifest {
  readonly version: string;
  readonly installedAt: string;
  readonly binaryPath: string;
  readonly source:
    | "desktop"
    | "homebrew"
    | "npm"
    | "winget"
    | "scoop"
    | "apt"
    | "rpm"
    | "manual";
  readonly pendingUpgrade: {
    readonly version: string;
    readonly stagedBinaryPath: string;
    readonly stagedAt: string;
    readonly reason: "binary-locked" | "awaiting-service-restart";
  } | null;
}

/**
 * Result of running CLI discovery. `kind` discriminates the source so
 * downstream callers can decide whether to surface PATH onboarding
 * (Flow 1) or kick off self-heal.
 */
export type CliDiscoveryResult =
  | {
      readonly kind: "manifest";
      readonly binaryPath: string;
      readonly version: string;
    }
  | {
      readonly kind: "path";
      readonly binaryPath: string;
      readonly version: string | null;
      readonly source?: "npm";
    }
  | {
      readonly kind: "bundled";
      readonly binaryPath: string;
    }
  | { readonly kind: "none" };

/**
 * Read the per-user CLI install manifest. Returns `null` if absent or
 * malformed. We never throw - the caller falls through to PATH / bundled
 * discovery, and self-heal writes a fresh manifest from the bundled CLI.
 */
export async function readCliManifest(): Promise<CliInstallManifest | null> {
  let raw: string;
  try {
    raw = await readFile(resolveCliManifestPath(), "utf8");
  } catch {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    log.warn("[cli] install manifest is not valid JSON");
    return null;
  }
  if (parsed === null || typeof parsed !== "object") return null;
  const obj = parsed as Record<string, unknown>;
  if (
    typeof obj.version !== "string" ||
    typeof obj.binaryPath !== "string" ||
    typeof obj.installedAt !== "string"
  ) {
    log.warn("[cli] install manifest has invalid shape");
    return null;
  }
  const source = typeof obj.source === "string" ? obj.source : "manual";
  return {
    version: obj.version,
    installedAt: obj.installedAt,
    binaryPath: obj.binaryPath,
    source: source as CliInstallManifest["source"],
    pendingUpgrade: parsePendingUpgradeField(obj.pendingUpgrade),
  };
}

function parsePendingUpgradeField(
  value: unknown,
): CliInstallManifest["pendingUpgrade"] {
  if (value === null || typeof value !== "object") return null;
  const obj = value as Record<string, unknown>;
  if (
    typeof obj.version !== "string" ||
    typeof obj.stagedBinaryPath !== "string" ||
    typeof obj.stagedAt !== "string"
  ) {
    return null;
  }
  const reason =
    obj.reason === "binary-locked" || obj.reason === "awaiting-service-restart"
      ? obj.reason
      : "binary-locked";
  return {
    version: obj.version,
    stagedBinaryPath: obj.stagedBinaryPath,
    stagedAt: obj.stagedAt,
    reason,
  };
}

/**
 * Persist a `pendingUpgrade` marker on the existing CLI install manifest.
 * Used when Desktop's POSIX reconciliation defers a Desktop-owned CLI
 * replacement. Preserves installer-written metadata. Returns the
 * updated manifest, or `null` when no caller-supplied baseline is provided
 * and no manifest exists on disk.
 *
 * The caller's snapshot is a fallback when the locked read returns null.
 * Lock contention also returns null, even with a snapshot.
 */
export async function writeCliManifestPendingUpgrade(
  pending: NonNullable<CliInstallManifest["pendingUpgrade"]>,
  existingManifest: CliInstallManifest | null,
): Promise<CliInstallManifest | null> {
  // Re-read under the CLI lock. A `cli mark-source` after reconcile began
  // may have changed the installer metadata while publication was blocked.
  await ensurePrivateDir(resolveCliSlotHome());
  const outcome = await withDesktopCliLock(
    {
      lockPath: resolveCliLockPath(),
      reason: "desktop-record-pending-upgrade",
      waitMs: CLI_SLOT_LOCK_WAIT_MS,
      pollIntervalMs: CLI_SLOT_LOCK_POLL_MS,
    },
    async (): Promise<CliInstallManifest | null> => {
      const existing = (await readCliManifest()) ?? existingManifest;
      if (existing === null) return null;
      const next: CliInstallManifest = { ...existing, pendingUpgrade: pending };
      const manifestPath = resolveCliManifestPath();
      await mkdir(dirname(manifestPath), { recursive: true });
      // Tmp-and-rename, not a bare writeFile: the CLI's `readCliManifest`
      // treats malformed JSON as a hard fault, so a reader catching a
      // half-written manifest would diagnose corruption where there is
      // only an unfinished write.
      const tmpPath = `${manifestPath}.next-${process.pid}-${randomUUID()}`;
      await writeFile(tmpPath, JSON.stringify(next, null, 2), "utf8");
      await rename(tmpPath, manifestPath);
      return next;
    },
  );
  if (outcome.kind === "acquired") return outcome.result;
  // Skip the write on contention. The next launch recomputes the version
  // gap and can retry without risking an unlocked overwrite.
  log.warn("[cli] skipping pendingUpgrade record - the cli-lock is held", {
    holderPid: outcome.holder?.pid ?? null,
  });
  return null;
}

/**
 * Desktop-owned launch reconcile sidecar. Captures the package-manager
 * upgrade hint for the most recent `reconcileCli` outcome when the
 * installed CLI is owned by a package manager and is older than the
 * bundled CLI. We deliberately do NOT write this into the manifest itself
 * - the manifest is owned by the package manager. The
 * `host-management-ipc.ts` handler merges this sidecar into the
 * snapshot returned to the renderer.
 */
export interface DesktopReconcileState {
  readonly packageManagerUpgrade: {
    readonly source: "homebrew" | "npm" | "winget" | "scoop" | "apt" | "rpm";
    readonly installedVersion: string;
    readonly bundledVersion: string;
    readonly upgradeCommand: string;
    readonly recordedAt: string;
  } | null;
}

export async function readDesktopReconcileState(): Promise<DesktopReconcileState | null> {
  let raw: string;
  try {
    raw = await readFile(resolveDesktopReconcileStatePath(), "utf8");
  } catch {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    log.warn("[cli] desktop reconcile state is not valid JSON");
    return null;
  }
  if (parsed === null || typeof parsed !== "object") return null;
  const obj = parsed as Record<string, unknown>;
  const pkg = obj.packageManagerUpgrade;
  if (pkg === null || typeof pkg !== "object") {
    return { packageManagerUpgrade: null };
  }
  const pkgObj = pkg as Record<string, unknown>;
  const source = pkgObj.source;
  if (
    source !== "homebrew" &&
    source !== "npm" &&
    source !== "winget" &&
    source !== "scoop" &&
    source !== "apt" &&
    source !== "rpm"
  ) {
    return { packageManagerUpgrade: null };
  }
  if (
    typeof pkgObj.installedVersion !== "string" ||
    typeof pkgObj.bundledVersion !== "string" ||
    typeof pkgObj.upgradeCommand !== "string" ||
    typeof pkgObj.recordedAt !== "string"
  ) {
    return { packageManagerUpgrade: null };
  }
  return {
    packageManagerUpgrade: {
      source,
      installedVersion: pkgObj.installedVersion,
      bundledVersion: pkgObj.bundledVersion,
      upgradeCommand: pkgObj.upgradeCommand,
      recordedAt: pkgObj.recordedAt,
    },
  };
}

export async function writeDesktopReconcileState(
  state: DesktopReconcileState,
): Promise<void> {
  await mkdir(dirname(resolveDesktopReconcileStatePath()), { recursive: true });
  await writeFile(
    resolveDesktopReconcileStatePath(),
    JSON.stringify(state, null, 2),
    "utf8",
  );
}

/**
 * Locate every `traycer` executable on the user's PATH, in PATH order.
 *
 * All matches, not just the first: the name can be squatted, and a
 * squatter sitting ahead of a real CLI must not hide it. The caller vets
 * candidates in order and takes the first that answers `--version`, so a
 * rejected entry costs one (cached) probe rather than the whole PATH
 * lookup. Duplicate PATH entries are collapsed so the same binary is
 * never considered twice.
 */
export async function findCliCandidatesOnPath(): Promise<string[]> {
  const pathEnv = process.env.PATH;
  if (typeof pathEnv !== "string" || pathEnv.length === 0) return [];
  const binary = cliBinaryName();
  const seen = new Set<string>();
  const candidates: string[] = [];
  for (const dir of pathEnv.split(delimiter)) {
    if (dir.length === 0) continue;
    const candidate = join(dir, binary);
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    if (await isExecutable(candidate)) {
      candidates.push(candidate);
    }
  }
  return candidates;
}

export function isNpmCliPackagePath(path: string): boolean {
  const normalized = path.replace(/\\/g, "/").toLowerCase();
  return normalized.includes("/node_modules/@traycerai/cli/");
}

async function inferNpmPathSource(
  binaryPath: string,
): Promise<"npm" | undefined> {
  if (isNpmCliPackagePath(binaryPath)) return "npm";
  try {
    const resolved = await realpath(binaryPath);
    return isNpmCliPackagePath(resolved) ? "npm" : undefined;
  } catch {
    return undefined;
  }
}

// Discovery skips both exec failures or invalid output (`not-a-cli`) and
// timeouts. A timeout can also mean a working CLI is refreshing its slot.
type CliVersionProbe =
  | { readonly kind: "version"; readonly version: string }
  | { readonly kind: "not-a-cli" }
  | { readonly kind: "timeout" };

/**
 * Status polls can pay the full deadline on every uncached timeout.
 * Launch reconciliation runs once and allows time for a packaged CLI to
 * refresh its ~100 MB slot before parsing `--version`. Killing the copy
 * forces the next probe to start over.
 *
 * If no PATH candidate answers in time, staging the bundled CLI keeps
 * first launch working but writes a Desktop manifest that takes precedence
 * over PATH on subsequent launches.
 */
export const CLI_INVOCATION_PROBE_TIMEOUT_MS = 2_000;
export const CLI_RECONCILE_PROBE_TIMEOUT_MS = 15_000;

export async function probeCliVersion(
  binaryPath: string,
  timeoutMs: number,
): Promise<CliVersionProbe> {
  return new Promise((resolve) => {
    execFile(
      binaryPath,
      ["--version"],
      { timeout: timeoutMs, windowsHide: true },
      (error, stdout) => {
        if (error) {
          resolve(error.killed ? { kind: "timeout" } : { kind: "not-a-cli" });
          return;
        }
        const text = String(stdout).trim();
        const match = /^(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/.exec(text);
        resolve(
          match?.[1] !== undefined
            ? { kind: "version", version: match[1] }
            : { kind: "not-a-cli" },
        );
      },
    );
  });
}

// Cache settled version and not-a-cli results per path for this process.
// Replacing a binary mid-session can leave a stale verdict until relaunch.
// Evict timeouts so slow CLIs can retry, even at the cost of repeated probes.
// Concurrent callers can share a running promise subject to its deadline.
type PathProbeEntry =
  | { readonly kind: "settled"; readonly probe: Promise<CliVersionProbe> }
  | {
      readonly kind: "in-flight";
      readonly deadlineMs: number;
      readonly probe: Promise<CliVersionProbe>;
    };

const pathProbeCache = new Map<string, PathProbeEntry>();

// Reuse settled results and join probes with the same deadline. A poll
// can share a longer reconcile probe but must stop waiting at its own limit.
// Reconcile must supersede a shorter poll probe so the poll's timeout
// cannot decide which CLI owns the slot.
function cachedProbeCliVersion(
  binaryPath: string,
  timeoutMs: number,
): Promise<CliVersionProbe> {
  const cached = pathProbeCache.get(binaryPath);
  if (cached !== undefined) {
    if (cached.kind === "settled") return cached.probe;
    if (cached.deadlineMs === timeoutMs) return cached.probe;
    if (cached.deadlineMs > timeoutMs) {
      return raceProbeDeadline(cached.probe, timeoutMs);
    }
  }
  const probe = probeCliVersion(binaryPath, timeoutMs);
  const entry: PathProbeEntry = {
    kind: "in-flight",
    deadlineMs: timeoutMs,
    probe,
  };
  pathProbeCache.set(binaryPath, entry);
  void probe.then((verdict) => {
    // A longer probe may have superseded this one. Neither a timeout nor
    // a verdict from the old probe may disturb the newer cache entry.
    if (pathProbeCache.get(binaryPath) !== entry) return;
    if (verdict.kind === "timeout") {
      pathProbeCache.delete(binaryPath);
      return;
    }
    pathProbeCache.set(binaryPath, { kind: "settled", probe });
  });
  return probe;
}

async function raceProbeDeadline(
  probe: Promise<CliVersionProbe>,
  timeoutMs: number,
): Promise<CliVersionProbe> {
  let timer: NodeJS.Timeout | null = null;
  const ownDeadline = new Promise<CliVersionProbe>((resolve) => {
    timer = setTimeout(() => resolve({ kind: "timeout" }), timeoutMs);
  });
  try {
    return await Promise.race([probe, ownDeadline]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

export function resetCliProbeCacheForTests(): void {
  pathProbeCache.clear();
}

/**
 * Vet a `traycer` found on PATH before discovery may return it: it must
 * answer `--version` (cached probe). Merely *existing* under the right name
 * is not enough - the name can be squatted by something that is not our
 * CLI at all (oss #872: an AppImage-manager launcher for the desktop app
 * itself), and adopting such a binary both suppresses bundled-CLI staging
 * and breaks every subsequent invocation. Returns the probed version (plus
 * the inferred npm source, when the path resolves into the npm package)
 * or `null` when the candidate must be ignored.
 */
export async function vetPathCliCandidate(
  binaryPath: string,
  probeTimeoutMs: number,
): Promise<{ readonly version: string; readonly source?: "npm" } | null> {
  const probed = await cachedProbeCliVersion(binaryPath, probeTimeoutMs);
  if (probed.kind !== "version") {
    log.warn(
      probed.kind === "timeout"
        ? "[cli] `traycer` on PATH did not answer the version probe in time - skipping it this pass"
        : "[cli] `traycer` on PATH failed the version probe - ignoring it for discovery",
    );
    return null;
  }
  const source = await inferNpmPathSource(binaryPath);
  return source !== undefined
    ? { version: probed.version, source }
    : { version: probed.version };
}

/**
 * Resolve the bundled CLI for the running process's architecture so a
 * universal bundle can ship multiple binaries.
 *
 * Resolution:
 *   - Dev (unpackaged): the `make dev-desktop` orchestrator stages a CLI
 *     wrapper under this run's computed CLI bin dir.
 *   - Packaged: `<resourcesPath>/cli/<platform>-<arch>/<cliBinaryName>`
 *     (NP-7 layout), then `<resourcesPath>/cli/<cliBinaryName>` (legacy flat).
 */
export async function resolveBundledCliPath(): Promise<string | null> {
  if (isDevBuild) {
    const wrapper = devCliWrapperPath();
    return (await isExecutable(wrapper)) ? wrapper : null;
  }
  const binary = cliBinaryName();
  const archDir = bundledCliArchDir();
  const archScoped = join(process.resourcesPath, "cli", archDir, binary);
  if (await isExecutable(archScoped)) return archScoped;
  const flat = join(process.resourcesPath, "cli", binary);
  return (await isExecutable(flat)) ? flat : null;
}

// The dev CLI wrapper path in this run's CLI bin dir.
function devCliWrapperPath(): string {
  const filename =
    process.platform === "win32"
      ? devWrapperPaths.filenameWin32
      : devWrapperPaths.filenamePosix;
  return join(resolveCliBinDir(), filename);
}

/**
 * Resolve the CLI binary Desktop should invoke for subprocess calls.
 *
 * Production checks the slot manifest, then PATH, then the
 * bundled CLI. Other builds go from the manifest directly to the bundle
 * or dev wrapper. If none is usable, the caller handles recovery.
 *
 * Skipping PATH keeps staging isolated from production. In dev, Bun's
 * hoisted package symlink could shadow the wrapper registered by the
 * orchestrator. Each dev run can have its own slot and share credentials.
 *
 * PATH candidates must answer `--version`. Reconcile decides version trust.
 * Choose `probeTimeoutMs` for the caller (see `CLI_INVOCATION_PROBE_TIMEOUT_MS`
 * and `CLI_RECONCILE_PROBE_TIMEOUT_MS`).
 */
export async function discoverCli(
  probeTimeoutMs: number,
): Promise<CliDiscoveryResult> {
  const manifest = await readCliManifest();
  if (manifest !== null && (await isExecutable(manifest.binaryPath))) {
    return {
      kind: "manifest",
      binaryPath: manifest.binaryPath,
      version: manifest.version,
    };
  }
  if (isDevBuild) {
    const bundled = await resolveBundledCliPath();
    if (bundled !== null) {
      return { kind: "bundled", binaryPath: bundled };
    }
    return { kind: "none" };
  }
  // PATH trust is production-only. A `traycer` on PATH carries its OWN baked
  // deploy slot (`config.environment`), so adopting a PATH binary for a
  // non-production build lets a released/prod CLI on the user's PATH (Homebrew,
  // `~/.traycer/cli/bin`) hijack a staging install onto the PRODUCTION host slot
  // (prod cloud, `~/.traycer/host/install`, `ai.traycer.host`). Non-production
  // non-dev slots (e.g. internal `staging`) use their bundled/slot CLI - the
  // same reason the dev slot skips PATH above.
  if (config.environment === "production") {
    // Walk PATH in order and take the first candidate that passes the
    // vet. Stopping at the first *executable* instead would let a
    // squatter earlier in PATH hide a real CLI behind it (and report
    // "no CLI anywhere" when the app ships no bundled binary).
    for (const candidate of await findCliCandidatesOnPath()) {
      const vetted = await vetPathCliCandidate(candidate, probeTimeoutMs);
      if (vetted !== null) {
        return { kind: "path", binaryPath: candidate, ...vetted };
      }
    }
  }
  const bundled = await resolveBundledCliPath();
  if (bundled !== null) {
    return { kind: "bundled", binaryPath: bundled };
  }
  return { kind: "none" };
}

/**
 * Stage the bundled CLI into the stable per-user path and write a fresh
 * manifest pointing at it. Used both during first-launch setup and as a
 * silent self-heal step when the installed CLI is missing or corrupt.
 *
 * A separate copy survives bundle replacement or removal, which can leave
 * a symlink dangling. Reconcile refreshes stale copies. Staging beside the
 * slot and renaming into place keeps a crash from publishing a partial file.
 *
 * Returns the stable path and whether THIS call published to it, or throws if
 * the bundled CLI isn't present (a packaging bug worth surfacing loudly).
 *
 * `published: false` means the CLI lock was held past the wait, so nothing
 * was written. The path is the slot's EVENTUAL stable location, not a
 * promise anything is there yet: the lock holder may still be mid-copy on a
 * first install, in which case the path is momentarily absent or incomplete.
 * Callers must check `published` before treating the path as an installed
 * CLI, must not report an install or an upgrade on a deferral, and route it
 * to a retryable outcome instead.
 */
export async function installBundledCli(opts: {
  readonly bundledCliPath: string;
  readonly version: string;
  readonly source: CliInstallManifest["source"];
}): Promise<BundledCliInstallResult> {
  if (platform() === "win32") {
    return new Promise((resolve, reject) => {
      execFile(
        opts.bundledCliPath,
        ["cli", "publish-desktop-slot", "--source", opts.source],
        { windowsHide: true, timeout: 60_000 },
        (error, _stdout, stderr) => {
          const path = stableCliBinaryPath();
          if (error === null) {
            resolve({ path, published: true });
          } else if (stderr.includes("[code=E_CLI_LOCK_BUSY]")) {
            resolve({ path, published: false });
          } else {
            reject(new Error(stderr.trim() || error.message));
          }
        },
      );
    });
  }
  // Share the CLI startup refresh lock. Otherwise a refresh can select the
  // old source before Desktop publishes and overwrite the new binary after.
  // The manifest then points at the slot itself, so the CLI skips its
  // staleness check and misses the mismatch.
  //
  // The lock file lives IN the slot home, so that directory has to exist
  // before it can be opened - `open(path, "wx")` on a missing parent is
  // ENOENT, not contention. The CLI's own `withCliLock` wrapper ensures the
  // same directory for the same reason; the shared lock module does not.
  await ensurePrivateDir(resolveCliSlotHome());
  const outcome = await withDesktopCliLock(
    {
      lockPath: resolveCliLockPath(),
      reason: "desktop-install-bundled-cli",
      waitMs: CLI_SLOT_LOCK_WAIT_MS,
      pollIntervalMs: CLI_SLOT_LOCK_POLL_MS,
    },
    () => publishBundledCli(opts),
  );
  if (outcome.kind === "acquired") {
    return { path: outcome.result, published: true };
  }
  // An upgrade download can outlast the wait. Defer even if the slot is
  // absent because a first `cli mark-source` can hold the lock and write
  // its manifest before copying the binary. Publishing here risks a mismatch.
  // Keep launch working and retry on the next reconcile. The shared lock
  // checks holder liveness so a dead writer's lock can be reclaimed.
  log.warn("[cli] deferring bundled CLI publish - the cli-lock is held", {
    holderPid: outcome.holder?.pid ?? null,
    holderReason: outcome.holder?.reason ?? null,
  });
  return { path: stableCliBinaryPath(), published: false };
}

// Match the CLI's ensurePrivateDir in clients/traycer-cli/src/store/paths.ts.
// Both packages must protect the slot, which also holds credentials in
// production and staging. mkdir sets mode only on new directories, so
// repair existing group or other access on POSIX. Repair
// is best-effort because launch must tolerate directories we don't own.
async function ensurePrivateDir(path: string): Promise<void> {
  await mkdir(path, { recursive: true, mode: 0o700 });
  if (platform() === "win32") return;
  try {
    const current = await stat(path);
    if ((current.mode & 0o077) !== 0) await chmod(path, 0o700);
  } catch {
    return;
  }
}

export interface BundledCliInstallResult {
  // Eventual slot path. Check published before relying on a usable file.
  readonly path: string;
  // True if this call published the bundled binary and manifest.
  readonly published: boolean;
}

async function publishBundledCli(opts: {
  readonly bundledCliPath: string;
  readonly version: string;
  readonly source: CliInstallManifest["source"];
}): Promise<string> {
  // 0700, matching the CLI's `ensureCliInstallHomeDir`.
  await ensurePrivateDir(resolveCliBinDir());
  const stablePath = stableCliBinaryPath();
  // Rename atomically replaces the slot, including legacy symlinks. Use a
  // unique source so a concurrent copy cannot publish a truncated binary.
  // Match the CLI's `.staging-<pid>-<uuid>` convention so sweepSlotLeftovers
  // finds abandoned copies by prefix once they pass its age threshold.
  const staging = `${stablePath}.staging-${process.pid}-${randomUUID()}`;
  try {
    await copyFile(opts.bundledCliPath, staging);
    await chmod(staging, 0o755);
    await rename(staging, stablePath);
  } catch (error) {
    // A unique name means nothing else can adopt this leftover, so it has
    // to be swept here or it accumulates beside the slot.
    await rm(staging, { force: true });
    throw error;
  }
  const manifest: CliInstallManifest = {
    version: opts.version,
    installedAt: new Date().toISOString(),
    binaryPath: stablePath,
    source: opts.source,
    pendingUpgrade: null,
  };
  await mkdir(dirname(resolveCliManifestPath()), { recursive: true });
  await writeFile(
    resolveCliManifestPath(),
    JSON.stringify(manifest, null, 2),
    "utf8",
  );
  log.info("[cli] staged bundled CLI", {
    version: opts.version,
    source: opts.source,
  });
  return stablePath;
}

// POSIX: X_OK access check is atomic - file exists and the user can
// execute it. Windows has no real X bit, so an existence check (F_OK)
// is the strongest probe available. One access call avoids a race between
// separate existence and permission checks.
export async function isExecutable(path: string): Promise<boolean> {
  const mode = platform() === "win32" ? constants.F_OK : constants.X_OK;
  try {
    await access(path, mode);
    return true;
  } catch {
    return false;
  }
}

/**
 * True for the `0.0.0*` local-dev placeholder family (see
 * {@link readBundledCliVersion}): every dogfood/local build stamps it, so
 * two different local builds are version-indistinguishable. Callers that
 * need to order two sentinel builds must compare something else (the
 * reconciler compares binary content - {@link cliBinariesDiffer}).
 */
export function isLocalSentinelVersion(version: string): boolean {
  return version.startsWith("0.0.0");
}

/**
 * Content comparison for two CLI binaries, for the one case version
 * comparison cannot settle: both sides stamped with the local-dev
 * sentinel. Size mismatch short-circuits; equal sizes fall through to a
 * streamed sha256 so two ~100MB SEA binaries never load into memory.
 */
export async function cliBinariesDiffer(
  installedPath: string,
  bundledPath: string,
): Promise<boolean> {
  const [installedStat, bundledStat] = await Promise.all([
    stat(installedPath),
    stat(bundledPath),
  ]);
  if (installedStat.size !== bundledStat.size) return true;
  const [installedDigest, bundledDigest] = await Promise.all([
    sha256File(installedPath),
    sha256File(bundledPath),
  ]);
  return installedDigest !== bundledDigest;
}

function sha256File(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(path);
    stream.once("error", reject);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.once("end", () => resolve(hash.digest("hex")));
  });
}

/**
 * CLI newest-wins comparison: full SemVer precedence, with local-dev
 * sentinels below releases. RC identifiers must participate: stripping them
 * leaves a copied rc.1 CLI installed after Desktop updates to rc.2.
 *
 * All versions starting with `0.0.0` tie with each other and sort below
 * real releases so a local build cannot suppress a release upgrade.
 */
export function compareSemver(a: string, b: string): number {
  const aLocal = isLocalSentinelVersion(a);
  const bLocal = isLocalSentinelVersion(b);
  if (aLocal && bLocal) return 0;
  if (aLocal) return -1;
  if (bLocal) return 1;
  return compareHostVersions(a, b);
}

/**
 * Full SemVer precedence comparison (spec §11), pre-release included: returns
 * 1 if `a` > `b`, -1 if `a` < `b`, 0 if equal or unparseable. Build metadata
 * (`+...`) is ignored.
 *
 * Shared by the host "update available?" decision and CLI reconciliation
 * (which adds local-dev sentinel handling in {@link compareSemver}). Both
 * need `1.0.0-rc.1 < 1.0.0-rc.2 < 1.0.0` to discover newer releases.
 * An unparseable core triplet yields 0 so we never advertise an update we
 * can't justify.
 */
export function compareHostVersions(a: string, b: string): number {
  const parse = (v: string): { core: number[]; pre: string[] } | null => {
    // Reject anything that isn't a full SemVer triplet up front: lenient
    // Number.parseInt would otherwise smuggle malformed input through (e.g.
    // "1.2.3abc" → [1,2,3]) and skew the comparison, breaking the documented
    // "unparseable => 0" contract.
    const semver =
      /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
    if (!semver.test(v)) return null;
    const withoutBuild = v.split("+")[0];
    const dash = withoutBuild.indexOf("-");
    const core = (dash === -1 ? withoutBuild : withoutBuild.slice(0, dash))
      .split(".")
      .map((p) => Number.parseInt(p, 10));
    const preRaw = dash === -1 ? "" : withoutBuild.slice(dash + 1);
    return { core, pre: preRaw === "" ? [] : preRaw.split(".") };
  };
  const ap = parse(a);
  const bp = parse(b);
  if (ap === null || bp === null) return 0;
  for (let i = 0; i < 3; i++) {
    if (ap.core[i] !== bp.core[i]) return ap.core[i] > bp.core[i] ? 1 : -1;
  }
  // Equal core triplet: a version carrying a pre-release ranks below the same
  // version without one (1.0.0-rc.1 < 1.0.0).
  if (ap.pre.length === 0 && bp.pre.length === 0) return 0;
  if (ap.pre.length === 0) return 1;
  if (bp.pre.length === 0) return -1;
  return comparePreRelease(ap.pre, bp.pre);
}

/**
 * Compares two non-empty dot-separated pre-release identifier lists per SemVer
 * §11: numeric identifiers compare numerically and rank below alphanumeric
 * ones, alphanumeric identifiers compare in ASCII order, and a longer list
 * outranks a shorter one when all preceding identifiers are equal.
 */
function comparePreRelease(a: string[], b: string[]): number {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    if (i >= a.length) return -1;
    if (i >= b.length) return 1;
    const ai = a[i];
    const bi = b[i];
    const aNumeric = /^\d+$/.test(ai);
    const bNumeric = /^\d+$/.test(bi);
    if (aNumeric && bNumeric) {
      const an = Number.parseInt(ai, 10);
      const bn = Number.parseInt(bi, 10);
      if (an !== bn) return an > bn ? 1 : -1;
    } else if (aNumeric) {
      return -1;
    } else if (bNumeric) {
      return 1;
    } else if (ai !== bi) {
      return ai > bi ? 1 : -1;
    }
  }
  return 0;
}

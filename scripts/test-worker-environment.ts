import process from "node:process";

// Run before any other setup or test import. Only these named OS/runner and
// explicit test inputs may be inherited; never carry deployment/provider keys.
// Setup runs again for each file, including files sharing an unisolated worker.
const allowed = new Set([
  "PATH", // locate Bun/Node/Git and the executable fixtures used by subprocess tests.
  "HOME", // home-use HOME read retain the launcher's POSIX home for test setup
  "USERPROFILE", // home-use USERPROFILE read retain the launcher's Windows home for test setup
  "TMPDIR", // POSIX test scratch and the host run's private temp root.
  "TMP", // Windows OS scratch directory fallback.
  "TEMP", // Windows primary OS scratch directory.
  "SYSTEMROOT", // Windows system executable/DLL resolution for real child processes.
  "WINDIR", // Windows system executable directory fallback.
  "COMSPEC", // Windows command interpreter used by shell/process tests.
  "PATHEXT", // Windows command extension resolution used by executable discovery.
  // Runner image warms this cache; PowerShell reads it during command discovery.
  // https://github.com/actions/runner-images/blob/main/images/windows/scripts/build/Configure-PowerShell.ps1
  // https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_environment_variables
  "PSMODULEANALYSISCACHEPATH", // reuse the Windows PowerShell startup cache for bounded real-child probes.
  // Node's `fetch` under the environment proxy (NODE_USE_ENV_PROXY) keeps the
  // proxy it read at startup and reads these exclusions on every request:
  // scrubbed, even loopback goes to the proxy. Host patterns, never a credential.
  "NO_PROXY", // the exclusions' upper-case spelling; on Windows `no_proxy` is checked as this name.
  "no_proxy", // the lower-case spelling, which Node reads first.
  "CI", // suite concurrency/integration timeout behavior explicitly tested/read in source.
  "CI_TOOLS_MIRROR_BASE_URL", // public pinned-tool origin used by real CI acquisition fixtures.
  "ELECTRON_MIRROR", // public Electron artifact origin consumed by real packaging fixtures.
  "ELECTRON_CUSTOM_DIR", // pinned version directory under the public Electron mirror.
  "ELECTRON_CACHE", // verified Electron archive cache path supplied by CI bootstrap.
  "electron_config_cache", // official installer's verified Electron archive cache path.
  "ELECTRON_CONFIG_CACHE", // Windows canonical form of electron_config_cache.
  "NODE_ENV", // Vitest/React test behavior; overwrite to literal `test`, never preserve production mode.
  "VITEST", // production's test-only gating and Vitest worker identity.
  "VITEST_MODE", // installed runner's run/watch behavior.
  "VITEST_POOL_ID", // installed runner's per-pool worker identity.
  "VITEST_WORKER_ID", // installed runner's per-task worker identity.
  "HOST_MEASUREMENT_FULL", // nightly measurement workflow's explicit full-scale switch.
  "TRAYCER_RUN_REAL_SUPERVISOR_MACOS", // real-supervisor workflow's explicit launchd integration switch.
  "TRAYCER_SEND_TIMING_REPRO", // opt in to the GUI send-timing reproduction.
  "TRAYCER_SEND_TIMING_EVIDENCE_DIR", // where that reproduction writes its timings.
  "MEM_FIXTURE", // opt in to one fixture of the GUI chat store memory calibration.
  "DCO_WORKFLOW_PATH", // another copy of the sign-off workflow for its test to read.
  "MACHINE_SLOT_SCRIPT", // another copy of the machine slot script for its orphan test to run.
  "TRAYCER_REQUIRE_WINDOWS_SEA_TESTS", // Windows CI's requirement for a built CLI in the finalize helper test.
  "TRAYCER_REQUIRE_LAYER0", // explicit internal runner's requirement for a packaged host fixture.
  "TRAYCER_REACT_COMPILER_CACHE_DIR", // compiled renderer module cache directory for the desktop packaging test.
  "PROTOCOL_BASELINE_SURFACES_DIR", // protocol-compat's released surfaces for the released-baseline handshake suite.
  "PROTOCOL_BASELINE_EPOCHS_PATH", // protocol-compat's client epoch per released surface, for the same suite.
]);

// Vitest supplies SSR for the current node/jsdom environment before setup.
const serverRendering = process.env.SSR === "1";

for (const name of Object.keys(process.env)) {
  const canonical = process.platform === "win32" ? name.toUpperCase() : name;
  if (!allowed.has(canonical)) delete process.env[name];
}
// A developer's production mode must never enable deployed-only behavior.
process.env.NODE_ENV = "test";
// Both Vitest versions implement import.meta.env through process.env. Rebuild
// test mode from literals rather than retaining values from the login shell.
process.env.MODE = "test";
process.env.DEV = "1";
process.env.PROD = "";
process.env.BASE_URL = "/";
process.env.SSR = serverRendering ? "1" : "";

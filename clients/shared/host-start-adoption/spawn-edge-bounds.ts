import {
  HARD_EXIT_DEADLINE_MS,
  SHUTDOWN_FORCE_EXIT_MS,
  STOP_EXIT_GRACE_MARGIN_MS,
  WINDOWS_PROCESS_SCAN_TIMEOUT_MS,
  WINDOWS_SCHTASKS_QUERY_TIMEOUT_MS,
  WINDOWS_SCHTASKS_RUN_TIMEOUT_MS,
  WINDOWS_START_SPAWN_POLL_MS,
  WINDOWS_START_SPAWN_VERIFY_MS,
} from "@traycer/protocol/host/lifecycle-constants";

/**
 * The spawn-edge bounds, every CLI-local timing they are derived from, and the
 * host-start grant window derived from them (`service/spawn-edge.ts` says
 * what an edge is).
 *
 * A LEAF, on purpose and pinned (`__tests__/spawn-edge-bounds-leaf.test.ts`):
 * its one import is protocol's `host/lifecycle-constants`, which imports
 * nothing, so this module can never sit on an import cycle. The window needs
 * exactly that. It is computed at module load, and the released CLI is an
 * esbuild CJS bundle, where a cycle does not throw - the early reader of a
 * top-level `const` gets `undefined` - so a window derived from a module still
 * mid-evaluation would ship as `NaN`, and a `NaN` window never expires a grant.
 * The platform controllers, `host/host-start-adoption.ts` and the supervisor's
 * post-mortem (`commands/host-start.ts`) import from here; nothing here
 * imports them.
 */

// --- launchd -----------------------------------------------------------------

/**
 * The runner timeout for a `launchctl` call that waits on no job's process -
 * `print`, a bare `bootout`, `bootstrap`, a plain `kickstart`, `kill`: long
 * enough for `launchctl` to spawn, reach launchd over XPC and return.
 */
export const LAUNCHCTL_CALL_TIMEOUT_MS = 10_000;

/**
 * `installService`'s kickstart. 30s, not 10s: the dev wrapper at
 * ~/.traycer/cli/dev/bin/traycer exec's `bun src/index.ts` - bun cold-start
 * across ~2500 TS files plus the host's first-boot work can comfortably
 * exceed 10s on a loaded laptop.
 */
export const LAUNCHCTL_INSTALL_KICKSTART_TIMEOUT_MS = 30_000;

/**
 * The plist's `ThrottleInterval`, in SECONDS, and the reason it is a named
 * export rather than an inline literal in the template (`buildPlist` in
 * `platforms/macos.ts`).
 *
 * launchd will not respawn this agent more often than this, so it is the
 * earliest a `KeepAlive` relaunch can possibly reappear - which every caller
 * that avoids `kickstart -k` already reasons about (see `registerService` and
 * the eviction repair), and which the host-update verify leg must wait out
 * before it may conclude that a failed service start means the host is never
 * coming back. Two places deriving that bound from one number cannot drift;
 * two places writing `10` can, and silently.
 */
export const LAUNCHD_THROTTLE_INTERVAL_SECONDS = 10;

// --- systemd -----------------------------------------------------------------

/**
 * Budget for the crash-report scan that runs BEFORE the synchronous terminal
 * marker write. The marker is readiness authority and must not be lost to a
 * slow disk - past the budget the marker is written without a `report=`.
 *
 * Here, not beside the crash diagnostics it budgets, because it is a term of
 * the systemd stop bound below.
 */
export const CRASH_REPORT_SCAN_TIMEOUT_MS = 2_000;

/**
 * Budget for draining queued stderr tee writes before the terminal marker.
 * Here for the same reason as `CRASH_REPORT_SCAN_TIMEOUT_MS`.
 */
export const STDERR_FLUSH_TIMEOUT_MS = 1_000;

/**
 * Budget for waiting on the child's stderr stream to END before the terminal
 * marker is written. `exit` fires when the process dies, NOT when its pipes
 * have drained, so finalizing on `exit` can write the marker while the fatal
 * text is still unread in the pipe - the capture is then empty in exactly the
 * abnormal-death case it exists for. Bounded because a grandchild holding the
 * inherited stderr fd can delay `close` indefinitely, and a diagnostics path
 * must never be able to hang the supervisor's exit: wait, then write whatever
 * has arrived. Here for the same reason as `CRASH_REPORT_SCAN_TIMEOUT_MS`.
 */
export const STDERR_END_WAIT_TIMEOUT_MS = 2_000;

/**
 * The unit's `TimeoutStopSec`, in SECONDS: how long systemd lets a stop job
 * run between the SIGTERM it sends the unit's cgroup and the SIGKILL it
 * escalates to. Pinned in `buildUnit` (`platforms/linux.ts`) rather than left
 * to systemd's default (90s, or whatever `DefaultTimeoutStopSec` a distro or
 * user.conf sets) so the bound every blocking `systemctl` job waits on is one
 * this file names.
 *
 * Derived from what a deliberate stop legitimately takes, so it never cuts one
 * short - the host's shutdown, then the supervisor's post-mortem once its
 * child is gone, then headroom:
 *
 *     SHUTDOWN_FORCE_EXIT_MS       30s  host force-exit watchdog (protocol
 *                                       host/lifecycle-constants.ts)
 *   + HARD_EXIT_DEADLINE_MS        10s  the detached watchdog's SIGKILL of a host
 *                                       still alive after that watchdog's
 *                                       `process.exit` (same file)
 *   + STDERR_END_WAIT_TIMEOUT_MS    2s  above
 *   + STDERR_FLUSH_TIMEOUT_MS       1s  above
 *   + CRASH_REPORT_SCAN_TIMEOUT_MS  2s  above
 *   + STOP_EXIT_GRACE_MARGIN_MS     2s  protocol host/lifecycle-constants.ts
 *   = 47s
 *
 * The three post-mortem terms are the ones `runHostStart` awaits after its
 * child dies (host-start.ts names them where it stamps the child's death);
 * crash telemetry is fire-and-forget and not waited for.
 *
 * The margin is counted once. On a stop job the signaller owns the
 * escalation - systemd SIGTERMs the cgroup and the supervisor only forwards,
 * arming no SIGKILL of its own (host-start.ts) - so the host's watchdog is the
 * bound and `STOP_EXIT_GRACE_MARGIN_MS` is pure slack. The supervisor spends
 * that same margin as its own kill grace (`RACED_STOP_KILL_GRACE_MS`) only on
 * the raced path, which runs no stop job.
 *
 * Existing units adopt it when `installService` next re-registers them -
 * `host service install`, and the post-swap re-register of an existing
 * registration that `host update` / `host install` / ensure / apply run - and
 * keep systemd's default until then.
 *
 * The emitted value is part of `SYSTEMD_UNIT_SERVICE_DIRECTIVES`
 * (`systemd-unit-directives.ts`), and so part of what the host's unit reader
 * must admit (see there).
 */
export const SYSTEMD_TIMEOUT_STOP_SECONDS = Math.ceil(
  (SHUTDOWN_FORCE_EXIT_MS +
    HARD_EXIT_DEADLINE_MS +
    STDERR_END_WAIT_TIMEOUT_MS +
    STDERR_FLUSH_TIMEOUT_MS +
    CRASH_REPORT_SCAN_TIMEOUT_MS +
    STOP_EXIT_GRACE_MARGIN_MS) /
    1_000,
);

// --- launchd stop bounds -----------------------------------------------------
// After the systemd stop bound they derive from, so the shared terms are
// defined before they are read at module load.

/**
 * The plist's `ExitTimeOut`, in SECONDS: how long launchd lets the job run
 * between the SIGTERM a `bootout` or a `kickstart -k` sends it and the SIGKILL
 * it escalates to.
 *
 * Without the key the job runs on launchd's default, which current launchd
 * prints as `exit timeout = 5` for these jobs. The job's process is the
 * `host start` supervisor, and the host's own graceful shutdown routinely
 * takes 5 to 7 s, so the SIGKILL landed on the supervisor mid-shutdown: the
 * host child lived on as an orphan, `bootout --wait` returned while it was
 * still exiting, and the teardown that asked for the stop could not tell.
 *
 * The same bound as `TimeoutStopSec` on the systemd unit, for the same
 * reason: what a deliberate stop legitimately takes, the host's shutdown
 * (through its hard-exit watchdog) and then the supervisor's post-mortem. Both plist writers emit it - `buildPlist`
 * (`platforms/macos.ts`) from this constant, and Desktop's
 * `inject-host-launch-agent.cjs`, which cannot import it, as a literal that
 * its test pins to this value.
 */
export const LAUNCHD_EXIT_TIMEOUT_SECONDS = SYSTEMD_TIMEOUT_STOP_SECONDS;

/**
 * Headroom above launchd's own bounds for `launchctl` itself to spawn, reach
 * launchd over XPC and return - the same bound every other launchctl call is
 * given in full.
 */
const LAUNCHCTL_RECYCLE_MARGIN_MS = LAUNCHCTL_CALL_TIMEOUT_MS;

/**
 * One budget for `launchctl bootout` and the `print` polls until the job has
 * exited: at worst the whole `ExitTimeOut`, then `launchctl` itself.
 */
export const LAUNCHCTL_BOOTOUT_WAIT_TIMEOUT_MS =
  LAUNCHD_EXIT_TIMEOUT_SECONDS * 1_000 + LAUNCHCTL_RECYCLE_MARGIN_MS;

/**
 * The runner timeout for a recycle (`launchctl kickstart -k`), derived from
 * what launchd itself may make that call wait for.
 *
 * `kickstart -k` does the whole recycle before it returns: it SIGTERMs the
 * running job, waits for it to exit - SIGKILL at `ExitTimeOut` - and then
 * starts it again, a start launchd may hold back by up to `ThrottleInterval`
 * (why `installService` avoids `-k` on a healthy host). The job's process is
 * the `host start` supervisor, so on a restart there is always an exit to
 * wait for: the stop leaves the supervisor either mid post-mortem, or already
 * relaunched by `KeepAlive` - a `restart` stop intent makes it exit non-zero
 * (`RESTART_OWED_EXIT_CODE` in host-start.ts) so the manager owes the
 * comeback - and a relaunched job is inside its throttle window when the
 * recycle's start comes due.
 *
 * (47s ExitTimeOut + 10s ThrottleInterval) + 10s margin = 67s. The
 * recycle is a spawn edge - the grant is published immediately before it - so
 * this is one of the bounds the host-start adoption window is derived from,
 * and the supervisor it starts finds its grant by construction.
 *
 * It was 10s - shorter than launchd's own bound. When that fired, the CLI
 * killed `launchctl`, which withdraws nothing launchd had accepted, and
 * reported a failed restart that launchd then finished (field, 2026-09-22:
 * `kickstart -k` timed out at 10s and the new host was up 3s later). A
 * timeout past THIS budget is not launchd being slow within its rules, so it
 * stays a failure - but one reported as unconfirmed, never as a restart that
 * failed (`recycleFailure` in `platforms/macos.ts`).
 */
export const LAUNCHCTL_RECYCLE_TIMEOUT_MS =
  (LAUNCHD_EXIT_TIMEOUT_SECONDS + LAUNCHD_THROTTLE_INTERVAL_SECONDS) * 1_000 +
  LAUNCHCTL_RECYCLE_MARGIN_MS;

/**
 * The longest macOS `installService` can run from its install edge to the
 * return of its last spawn edge - the longest path of any platform, so the one
 * the window is sized by.
 *
 * The install edge sits in front of the install's first write, so a refused
 * publication touches nothing (`atServiceInstallEdge`). After it: the
 * launcher and plist writes (local files, no subprocess), the bootout and drain
 * of a loaded registration, then `bootstrap` (`RunAtLoad` launches the
 * supervisor from it). The bootout waits for the old job to exit - a bootstrap
 * over a job still draining its shutdown fails - so it can run to the job's
 * whole `ExitTimeOut`. When the bootstrap loses the reload race,
 * `reloadRegisteredService` re-probes, boots out (waiting again) and
 * bootstraps again, and on a second benign failure probes once more; the
 * kickstart comes last. Every step runs to its own timeout in the worst case,
 * so a launch can come as late as the kickstart's return:
 *
 *     bootout + drain (loaded registration) 57s
 *   + bootstrap                             10s  (spawn edge 1)
 *   + print (race re-probe)                 10s
 *   + bootout + drain                       57s
 *   + bootstrap                             10s  (spawn edge 2)
 *   + print (post-race)                     10s
 *   + kickstart                             30s  (spawn edge 3)
 *   = 184s
 *
 * The two ownership probes in front of the install edge are not counted.
 */
export const LAUNCHCTL_INSTALL_SPAWN_EDGE_BOUND_MS =
  LAUNCHCTL_BOOTOUT_WAIT_TIMEOUT_MS +
  LAUNCHCTL_CALL_TIMEOUT_MS +
  LAUNCHCTL_CALL_TIMEOUT_MS +
  LAUNCHCTL_BOOTOUT_WAIT_TIMEOUT_MS +
  LAUNCHCTL_CALL_TIMEOUT_MS +
  LAUNCHCTL_CALL_TIMEOUT_MS +
  LAUNCHCTL_INSTALL_KICKSTART_TIMEOUT_MS;

/**
 * The runner timeout for a `systemctl` verb that queues no job - `daemon-reload`,
 * `show-environment`, `is-active`, `disable`: long enough for `systemctl` to
 * reach the user manager over D-Bus and return.
 *
 * One caller spends it on a verb that DOES queue a job: the failed install's
 * rollback runs `disable --now`, whose stop can take the unit's whole
 * `TimeoutStopSec`. Deliberately - that call tolerates any exit, so a stop
 * outliving it only means the rollback removes the unit file while systemd is
 * still stopping the host; nothing is reported from it, and the error the
 * operator sees is the install's own.
 */
export const SYSTEMCTL_CALL_TIMEOUT_MS = 10_000;

/**
 * The runner timeout for every `systemctl` verb that queues a start or restart
 * job, derived from the stop bound above.
 *
 * `systemctl` waits for the job it queues. A `restart` job is a stop followed
 * by a start, and a `start` - `enable --now` included - queues behind a stop
 * already in flight: after a restart's stop the unit can sit deactivating
 * while systemd SIGTERMs whatever is left in the cgroup. So any of these can
 * block for the whole stop bound before its start begins.
 *
 * 47s TimeoutStopSec + 15s = 62s, the 15s being what these calls had for the
 * start alone. Each of these calls is a spawn edge - the grant is published
 * immediately before it - and the stop is SIGKILL-bounded at 47s while a
 * `Type=simple` start is immediate, so this is also the longest a Linux start
 * or restart can take to launch its supervisor after publishing.
 *
 * It was 15s - shorter than systemd's own bound. A slow but healthy stop then
 * killed `systemctl`, which withdraws nothing systemd has queued, and reported
 * a failure systemd went on to complete. A timeout past THIS budget is still a
 * failure, but reported as unconfirmed (`systemctlJobFailure`) - and so is a
 * stop in the 62-90s gap on a unit not yet re-registered with the pin, which
 * still runs on systemd's default.
 */
export const SYSTEMCTL_JOB_TIMEOUT_MS =
  SYSTEMD_TIMEOUT_STOP_SECONDS * 1_000 + 15_000;

/**
 * The longest Linux `installService` can run from its install edge, in front
 * of the unit write, to the launch: the unit write (a local file),
 * `daemon-reload`, then the `enable --now` job - 10s + 62s = 72s.
 */
export const SYSTEMCTL_INSTALL_SPAWN_EDGE_BOUND_MS =
  SYSTEMCTL_CALL_TIMEOUT_MS + SYSTEMCTL_JOB_TIMEOUT_MS;

// --- Task Scheduler ----------------------------------------------------------

/** The runner timeout for the install's `schtasks /Create`. */
export const WINDOWS_SCHTASKS_CREATE_TIMEOUT_MS = 30_000;

/**
 * The runner timeout for the OS name lookup that resolves a task principal
 * written as an account NAME to its SID (`NTAccount.Translate` through
 * PowerShell, `service/platforms/windows.ts`).
 */
export const WINDOWS_ACCOUNT_SID_LOOKUP_TIMEOUT_MS = 15_000;

/**
 * The longest one ownership read of the host's task takes
 * (`readWindowsTaskOwnership`): the `/Query /XML`, then the name lookup for a
 * principal that reads back as a name - 10s + 15s = 25s.
 *
 * The caller's own SID is not a term: an install reads it once, in front of
 * its install edge, and every ownership read it makes after the edge uses
 * that answer rather than asking `whoami` again (10s). A failed read stays
 * failed for the install, so a present task refuses as unconfirmed.
 */
export const WINDOWS_TASK_OWNERSHIP_READ_BOUND_MS =
  WINDOWS_SCHTASKS_QUERY_TIMEOUT_MS + WINDOWS_ACCOUNT_SID_LOOKUP_TIMEOUT_MS;

/**
 * B, the step budget of a gated `/Create` (`createGatedTask`), from the first
 * staging to the create's return: one confirm-read and one create at their
 * ceilings, 25s + 30s = 55s.
 *
 * A step starts only when it can finish at its own ceiling inside B. One that
 * cannot fails the create closed before it writes (`E_SERVICE_INSTALL_FAILED`),
 * so a pass after a restaging runs only on time a fast earlier pass left, and
 * the create holds the grant's clock for at most B however often the task
 * changes under it.
 */
export const WINDOWS_TASK_CREATE_BUDGET_MS =
  WINDOWS_TASK_OWNERSHIP_READ_BOUND_MS + WINDOWS_SCHTASKS_CREATE_TIMEOUT_MS;

/**
 * The longest a Windows start can take to launch its supervisor after its
 * spawn edge at `/Run`.
 *
 * `/Run` returns once the scheduler ACCEPTS the request; the launch itself is
 * asynchronous. A start that succeeds has seen post-baseline spawn evidence
 * inside the verify window, so its supervisor launched by then: `/Run`'s 30s
 * + the 15s verify = 45s. A launch later than that has already failed the
 * start, and its child can only be adopted inside the parent's ack wait.
 *
 * On a restart, `/End` and the whole scan-then-kill loop run before the edge,
 * off the grant's clock.
 */
export const WINDOWS_RUN_SPAWN_EDGE_BOUND_MS =
  WINDOWS_SCHTASKS_RUN_TIMEOUT_MS + WINDOWS_START_SPAWN_VERIFY_MS;

/**
 * The longest Windows `installService` can run from its install edge, in front
 * of the launcher write and `/Create`, to the launch - 55s + 25s + 45s = 125s:
 *   - the gated `/Create` inside its budget (staging, confirm-reads, the
 *     create);
 *   - the `/Run` gate's ownership read, which an install makes after its
 *     install edge, where a plain start makes it in front of its `/Run` edge;
 *   - the verified `/Run`.
 *
 * The task's `<UserId>` SID read (a synchronous `whoami`, 10s) and the gate's
 * first ownership read run in front of the edge.
 */
export const WINDOWS_INSTALL_SPAWN_EDGE_BOUND_MS =
  WINDOWS_TASK_CREATE_BUDGET_MS +
  WINDOWS_TASK_OWNERSHIP_READ_BOUND_MS +
  WINDOWS_RUN_SPAWN_EDGE_BOUND_MS;

/**
 * The latest Windows `installService` RETURNS after its install edge: a verify
 * that fails returns one poll late, looks for a launcher stuck in `cmd.exe`
 * and reads the task's Last Run Result, for a total of
 * 125s + 0.25s + 30s + 10s = 165.25s. One that finds such a launcher goes on
 * (`HOST_START_ADOPTION_MAX_AGE_MS`).
 */
export const WINDOWS_INSTALL_CONTROLLER_RETURN_BOUND_MS =
  WINDOWS_INSTALL_SPAWN_EDGE_BOUND_MS +
  WINDOWS_START_SPAWN_POLL_MS +
  WINDOWS_PROCESS_SCAN_TIMEOUT_MS +
  WINDOWS_SCHTASKS_QUERY_TIMEOUT_MS;

// --- The host-start grant window ---------------------------------------------

/**
 * What one CLI cold start of the service launcher may cost. The dev wrapper
 * exec's `bun src/index.ts`, and a bun cold start across ~2500 TS files "can
 * comfortably exceed 10s on a loaded laptop" (the reason `installService`'s
 * kickstart gets 30s); a packaged SEA takes about a second. The bound is the
 * dev one, so a slow machine is not a false refusal.
 */
const LAUNCHER_CLI_COLD_START_MS = 10_000;

/**
 * CLI cold starts between the OS manager launching the service launcher and
 * the supervisor consuming its grant. Desktop's `inject-host-launch-agent.cjs`
 * and the Windows VBS of CLI 2.0.0 take four:
 * `host capabilities --has service-label`,
 * `host capabilities --has host-start-adoption-v2`, `host adoption-nonce`, and
 * `host start` itself. The Windows VBS takes two with a current CLI, three
 * with an older one. `buildHostStartLauncherScript` takes two with a current
 * CLI, and five when its definition meets an older one: its first question
 * gets a no before those four. The bound stays at four, because a cold start
 * already counts for far more than a packaged CLI needs.
 */
const LAUNCHER_CLI_COLD_STARTS = 4;

/**
 * From the supervisor's launch to its consume: 4 x 10s = 40s. The ONE source
 * for the launch cost, used by both the grant window and the parent's ack
 * wait below.
 */
export const SUPERVISOR_LAUNCH_MARGIN_MS =
  LAUNCHER_CLI_COLD_STARTS * LAUNCHER_CLI_COLD_START_MS;

/**
 * What one check of whether the grant's publisher still exists may cost. The
 * bound is the Windows one, every probe at its timeout: `tasklist` 3s, the
 * start-identity read 5s, the denied-read fallback 5s
 * (`host-lock/process-identity.ts`). macOS runs one `ps`, Linux reads `/proc`.
 */
const PUBLISHER_CHECK_MS = 13_000;

/**
 * From the consume to the acknowledgement: two checks of the publisher, one
 * when the grant is claimed and one after the spawn, and 10s for the local
 * work around them - the wait for a supervisor that is leaving
 * (`SUPERVISOR_LEAVING_WAIT_MS`), the target resolution, the synchronous
 * `spawn()` of the host and the acknowledgement write.
 */
export const SUPERVISOR_SPAWN_ACK_MARGIN_MS = 10_000 + 2 * PUBLISHER_CHECK_MS;

/**
 * The longest any controller call holds its grant's clock after its first
 * edge (where the grant is published, `service/spawn-edge.ts`): the max over
 * the supervisor launch and controller return bounds across all paths.
 *
 *   macOS install (install edge, bootout + drain,      184s  the max
 *     reload race)
 *   Windows install's return (the launch below,      165.25s
 *     then the failed verify's late poll, its
 *     look for a stuck launcher and its Last
 *     Run Result `/Query`)
 *   Windows install (budgeted `/Create`, the `/Run`  125s
 *     gate's read, verified `/Run`)
 *   Linux install (`daemon-reload` + `enable --now`)    72s
 *   Linux start / restart job                           62s
 *   Windows start / restart (verified `/Run`)           45s
 *   macOS recycle (`kickstart -k`)                      67s
 *   macOS plain kickstart                               10s
 *
 * The return belongs here because the parent's ack wait starts at the return,
 * and the lease-end invariant below needs every return inside this bound.
 *
 * Everything a call does BEFORE its first edge - ownership probes, a Desktop
 * host's cooperative stand-down, the Windows stop ladder, the Linux install's
 * `loginctl enable-linger`, the Windows install's `<UserId>` SID read and its
 * gate's first ownership read - is off the grant's clock, which is what makes
 * this bound finite at all.
 */
export const HOST_START_ADOPTION_SPAWN_EDGE_BOUND_MS = Math.max(
  WINDOWS_INSTALL_CONTROLLER_RETURN_BOUND_MS,
  LAUNCHCTL_INSTALL_SPAWN_EDGE_BOUND_MS,
  WINDOWS_INSTALL_SPAWN_EDGE_BOUND_MS,
  SYSTEMCTL_INSTALL_SPAWN_EDGE_BOUND_MS,
  SYSTEMCTL_JOB_TIMEOUT_MS,
  WINDOWS_RUN_SPAWN_EDGE_BOUND_MS,
  LAUNCHCTL_RECYCLE_TIMEOUT_MS,
  LAUNCHCTL_CALL_TIMEOUT_MS,
);

/**
 * `value`, once it is proven a finite duration; throws otherwise. The window
 * and the ack wait pass through it at module load, so a term that is ever
 * `undefined` or `NaN` fails the CLI at startup - and the development lane's
 * packaged smoke with it - instead of shipping a window no grant expires in.
 */
export function finiteDurationMs(name: string, value: number): number {
  if (!Number.isFinite(value)) {
    throw new Error(
      `${name} is not a finite duration (${String(value)}): a term it is derived from was read before it was defined, or is not a number`,
    );
  }
  return value;
}

/**
 * How long a published grant stays usable: 184s + 40s = 224s. Derived,
 * not chosen - the longest a controller call holds the grant's clock after
 * publishing it, plus what a launcher takes to consume it.
 *
 * The macOS reload race can wait twice for `bootout` up to `ExitTimeOut`.
 * That exceeds even the Windows install return, which includes ownership
 * reads at the `/Create` and `/Run` gates after the install edge.
 *
 * A longer window used to cost something: a proof whose publisher died refused
 * every nonce-less launch until it expired, so widening the window widened
 * that wedge. The consumer now reads a proof whose parent capability is not
 * live as absent on exactly those paths (see `consumeHostStartAdoption`). So
 * the window no longer bounds any refusal. It bounds how long a LIVE
 * publisher's grant can wait for its child, and how long a proof whose cancel
 * failed can outlive its lease.
 *
 * A lease can outlive the window, by at most `SUPERVISOR_SPAWN_ACK_MARGIN_MS`.
 * The ack wait starts when the controller call returns - no earlier than the
 * launch it requested, and at most the bound above after the edge - so it
 * ends by bound + launch margin + ack margin = this window + the ack margin.
 * That holds only while every call's return stays inside the bound, so every
 * published call's end is named here (edge to return, then the 76s ack wait;
 * `host-start-adoption-window.test.ts` pins each row):
 *
 *   macOS install, kickstart times out              184s    -> 260s     the cap
 *   Windows install, verify fails, then `/Query`    165.25s -> 241.25s
 *     (the budgeted `/Create` 55s, the `/Run`
 *     gate's ownership read 25s, the verified
 *     `/Run` 45s, one late poll, the look for a
 *     stuck launcher 30s, the `/Query` 10s)
 *   Windows restart, same, then the stop-intent     99.75s  -> 175.75s
 *     retirement probe (`withStopIntent`: 1.5s
 *     activity probe + 13s process identity -
 *     `tasklist` 3s, the start-identity read 5s,
 *     the denied-read fallback 5s)
 *   Linux install, `enable --now` runs its whole    72s     -> 148s
 *     job timeout and returns (one that TIMES OUT
 *     rolls the unit back - `disable --now` and
 *     `daemon-reload`, 10s each - and throws at
 *     92s, cancelling the lease at the throw)
 *   Windows start / relaunch, verify fails          85.25s  -> 161.25s
 *   Linux start / restart / relaunch job            62s     -> 138s
 *   macOS restart / relaunch (`kickstart -k`)       67s     -> 143s
 *   macOS start (plain kickstart)                   10s     ->  86s
 *
 * The quarter seconds are the Windows verify loop's last poll
 * (`WINDOWS_START_SPAWN_POLL_MS`): the launch bound is exact, because evidence
 * is only ever collected inside the window, but a verify that FAILS returns
 * one poll late. A throw the service manager may still act on is marked
 * registration-committed and waited on like a return (every Windows throw
 * after `/Run`, the macOS install's kickstart); the others cancel the lease
 * at the throw, so their tails end no lease late. That includes a Windows
 * install whose `/Create` ran out of its budget, which throws before `/Run`
 * and by 55s. An install that registered the task still disabled withdraws
 * its grant (`withdrawServiceSpawnEdge`) and waits for no acknowledgement;
 * it also returns by 55s.
 *
 * These are TIMER-MODEL bounds - every awaited timeout at its ceiling - for a
 * call holding its own capability. Three things sit outside them, and all can
 * only make a call end LATER - the safe direction the next paragraph
 * describes:
 *   - Untimed local work: file writes, authority re-checks against a held
 *     lock, each child's exit after its timeout fires (one that ignores the
 *     timeout's SIGTERM is SIGKILLed `PROCESS_TIMEOUT_KILL_GRACE_MS`, 2s,
 *     later - `service/process-runner.ts`). So the Windows install
 *     ends at <= 241.25s plus that fs/exit latency, and a supervisor its
 *     `/Run` launched at the very end of the verify can miss the window by it.
 *   - An ADOPTED capability (a child run with `--attempt-adoption`). Its
 *     authority re-check re-probes the parent's process identity on every
 *     call, uncached by design, so each post-edge check adds one probe:
 *     macOS 13 checks x 3s (`ps`), Windows 7 x 8s (`tasklist` + `powershell`)
 *     at their timeouts. Realistic cost is milliseconds; the timer model
 *     deliberately does not widen the window for every caller to cover it.
 *   - A Windows start that finds its launcher stuck in `cmd.exe`
 *     (`replaceStuckWindowsLauncher`, `service/platforms/windows.ts`). It
 *     rewrites the launcher, ends the task instance and runs the task a second
 *     time on the same grant, which can pass the window when those steps run to
 *     their timeouts. It happens once: the launcher it leaves has no `cmd.exe`.
 *
 * Outliving the window is the safe direction. Every supervisor the window
 * admits consumes inside it and acknowledges inside the lease. A claim
 * arriving after the window reads as expired and takes ordinary admission,
 * exactly as a launch with no proof does - including one whose proof expires
 * between its pending read and its claim, which the claim removes (CLIs up to
 * cli-v1.4.0-rc.2 refused that one start). The parent waits at most the ack
 * margin longer for an ack that cannot come, then cancels. The unsafe
 * direction - a valid proof that no parent honours any more - arises only
 * through a failed cancel, and this window is what bounds it.
 */
export const HOST_START_ADOPTION_MAX_AGE_MS = finiteDurationMs(
  "HOST_START_ADOPTION_MAX_AGE_MS",
  HOST_START_ADOPTION_SPAWN_EDGE_BOUND_MS + SUPERVISOR_LAUNCH_MARGIN_MS,
);

/**
 * How long the parent waits, after its controller call returns, for the
 * supervisor to acknowledge its spawn: 40s + 36s = 76s. The call returns at or
 * after the launch, so this has to cover the whole launcher and the
 * supervisor's own spawn - and never be shorter than the launch margin the
 * window above already grants, or the parent may cancel a valid launch.
 */
export const HOST_START_ADOPTION_ACK_WAIT_MS = finiteDurationMs(
  "HOST_START_ADOPTION_ACK_WAIT_MS",
  SUPERVISOR_LAUNCH_MARGIN_MS + SUPERVISOR_SPAWN_ACK_MARGIN_MS,
);

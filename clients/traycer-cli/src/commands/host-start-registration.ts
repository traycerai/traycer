import { Option, type Command } from "commander";
import { config } from "../config";
import {
  openForegroundConsole,
  resolveForegroundStartMode,
} from "../host/foreground-console";
import { findHostStartAdoptionNonce } from "../host/host-start-adoption";
import { startsOutsideSandboxService } from "../host/sandbox-service-cgroup";
import { addRunnerFlags, extractRunnerFlags } from "../runner/commander-flags";
import { CLI_ERROR_CODES, cliError } from "../runner/errors";
import { createOutput } from "../runner/output";
import { readonlyEnv, resolveRuntimeContext } from "../runner/runtime";
import type { RunHostStartOptions } from "./host-start";
import { runHostStartCommand } from "./host-start-command";

// `host start` is the long-running supervisor invoked by service
// manifests (launchd / systemd-user / Windows Scheduled Task) as
// `traycer host start`. The deploy slot is baked into the build via
// `config.environment` - there is no flag to pass. It does NOT go through
// `withRunner`/`runCommand` - it owns its own spawn lifecycle and must
// not switch to the shared NDJSON runner. We still call `addRunnerFlags(...)`
// so commander accepts the shared globals (`--json`, `--quiet`, …) when
// they appear AFTER `host start`.
//
// It stays a FOREGROUND supervisor, and the description says so rather than
// hiding the command. Every service definition already on a machine
// executes this exact command path, and the CLI slot it points at is
// replaced independently of the definition - so "start in the background
// and return" cannot become the meaning of bare `host start` without a
// migration invariant that does not exist yet. `host service start` is the
// background action; this is the supervisor, and the foreground console
// below is what stops an interactive invocation from looking hung.
//
// `program` is the text this runs from: the supervisor's own parts, or the
// whole CLI, which holds several times the memory for the host's whole life.
export function registerHostStartCommand(
  host: Command,
  program: "supervisor" | "cli",
): void {
  addRunnerFlags(
    host
      .command("start")
      .description(
        "Run the host in the foreground and supervise it until it exits (this is also the entrypoint launchd / systemd / Scheduled Tasks invoke). Blocks; press Ctrl-C to stop. To start the background service and return, use 'traycer host service start'. On a Linux sandbox, a start typed in a terminal does that too.",
      )
      .option(
        "--cwd <path>",
        "Working directory for the host (defaults to the host home directory; no effect where this starts the service)",
      )
      // Identity binding for journal-authorised reclaim probes. Existing
      // registrations remain valid without these options; a probe requires
      // all three and otherwise produces no correlated marker.
      //
      // Hidden per the house convention for `"Internal:"` options - and
      // deliberately so: the emitted service definitions gate on
      // `host capabilities --has service-label`, never on help text, so
      // hiding these cannot silently disable the identity binding. Adding
      // `.hideHelp()` here IS the regression this decoupling exists to
      // survive; see host/capabilities.ts.
      .addOption(
        new Option(
          "--service-label <label>",
          "Internal: owning service label",
        ).hideHelp(),
      )
      .addOption(
        new Option(
          "--adoption-nonce <nonce>",
          "Internal: service-launch adoption nonce",
        ).hideHelp(),
      )
      .addOption(
        new Option(
          "--find-adoption-nonce",
          "Internal: read the service-launch adoption nonce here",
        ).hideHelp(),
      )
      .addOption(
        new Option(
          "--launcher-retry",
          "Internal: launcher will retry",
        ).hideHelp(),
      )
      .addOption(
        new Option(
          "--transition-id <id>",
          "Internal: lifecycle transition id",
        ).hideHelp(),
      )
      .addOption(
        new Option(
          "--probe-nonce <nonce>",
          "Internal: lifecycle probe nonce",
        ).hideHelp(),
      )
      .addHelpText(
        "after",
        [
          "",
          "Foreground behaviour:",
          "  Interactive runs print a banner naming the host log and how to stop, then",
          "  stay quiet. They do NOT mirror the log: writing it from this process would",
          "  block the supervisor's own event loop on a slow or flow-stopped terminal and",
          "  could stop Ctrl-C reaching the host. Use 'traycer host logs --follow' in",
          "  another terminal to watch it.",
          "  Ordinary service-manager starts, non-TTY runs and --quiet print nothing",
          "  human-readable, exactly as before (--quiet suppresses human output, not the",
          "  --json event - that is what --no-progress is for, matching the runner).",
          "  One exception, by design: a Windows Scheduled Task registered before the",
          "  launcher was hidden holds a console and carries no identity flag, so it is",
          "  indistinguishable from a person and gets the banner. That is one short",
          "  write, not a stream.",
          "  --json emits one structured lifecycle progress event and never raw log lines,",
          "  and --no-progress suppresses that event too.",
          "  The host writes to one log either way - see 'traycer host logs'.",
          "",
        ].join("\n"),
      ),
  ).action(async (...actionArgs: unknown[]) => {
    // `optsWithGlobals()` rather than the local opts bag, for the same reason
    // `host capabilities` uses it: `--json` / `--quiet` are also declared
    // globally by `addRunnerFlags(program)`, and commander binds a token that
    // appears BEFORE the command path to the root option, leaving the
    // subcommand's copy unset. This command owns its own lifecycle instead of
    // going through the runner, so nothing else resolves them for it.
    const command = actionArgs[actionArgs.length - 1] as Command;
    const opts = command.optsWithGlobals() as Record<string, unknown>;
    const runtime = resolveRuntimeContext(
      extractRunnerFlags(opts),
      readonlyEnv(),
    );
    const logger = runtime.logger;
    const output = createOutput(runtime);
    const serviceLabel =
      typeof opts.serviceLabel === "string" ? opts.serviceLabel : null;
    const transitionId =
      typeof opts.transitionId === "string" ? opts.transitionId : null;
    const probeNonce =
      typeof opts.probeNonce === "string" ? opts.probeNonce : null;
    if (
      serviceLabel === null &&
      transitionId === null &&
      probeNonce === null &&
      typeof opts.adoptionNonce !== "string" &&
      startsOutsideSandboxService()
    ) {
      // Late: only a start by hand on a sandbox comes here, and the supervisor
      // would otherwise hold this program text for the host's whole life.
      const { buildServiceStartCommand } = await import("./service-start");
      const { runCommand } = await import("../runner/runner");
      await runCommand(
        buildServiceStartCommand({ lifecycleOrigin: "terminal" }),
        extractRunnerFlags(opts),
      );
      return;
    }
    const adoptionNonce =
      typeof opts.adoptionNonce === "string"
        ? opts.adoptionNonce
        : opts.findAdoptionNonce === true && serviceLabel !== null
          ? await findHostStartAdoptionNonce(
              config.environment,
              serviceLabel,
              logger,
            )
          : null;
    const mode = resolveForegroundStartMode({
      // Any identity flag means a registered service definition produced this
      // invocation. Positive evidence, checked before any inference about the
      // terminal - a service manager must never have the host log duplicated
      // into its own stdout.
      serviceManaged:
        serviceLabel !== null ||
        transitionId !== null ||
        probeNonce !== null ||
        adoptionNonce !== null,
      json: opts.json === true,
      quiet: opts.quiet === true,
      // Commander materialises `--no-progress` as `progress: false`, matching
      // `extractRunnerFlags`' own reading of the same option.
      noProgress: opts.progress === false,
      interactive: process.stdout.isTTY === true,
    });
    logger.info("Host supervisor command invoked", {
      environment: config.environment,
      program,
      hasCwdOverride: typeof opts.cwd === "string",
      foregroundMode: mode,
    });
    // Opened BEFORE `runHostStart`, which is the point: the first thing that
    // command does is a chain of awaits (probe authority, incumbent check,
    // target resolution, download-free but not instant) and then a spawn it
    // waits on forever. The banner has to precede all of it.
    const foreground = openForegroundConsole(
      { environment: config.environment, mode },
      {},
    );
    try {
      await runHostStartCommand(
        { runtime, output, progress: (info) => output.progress(info) },
        hostStartOptionsFromCommand({
          environment: config.environment,
          cwd: typeof opts.cwd === "string" ? opts.cwd : null,
          serviceLabel,
          adoptionNonce,
          launcherRetry: opts.launcherRetry === true,
          transitionId,
          probeNonce,
        }),
        {
          // The supervisor's exit is deliberately a bare synchronous
          // `process.exit` (see runner/exit.ts on why it does not route
          // through `finishAndExit`). Closing here keeps that property while
          // making sure the last log lines before shutdown - the ones a person
          // watching a Ctrl-C most wants - are drained synchronously rather
          // than lost with the pending poll.
          exit: (code) => {
            foreground.close();
            process.exit(code);
          },
        },
      );
    } finally {
      // Unreached on the ordinary path (the `exit` above ends the process),
      // and that is exactly why it is here: `runHostStart` can also leave by
      // THROWING, and a mirror left polling would hold the event loop open
      // while the entry's own terminator tries to end the process.
      foreground.close();
    }
  });
}

export function hostStartOptionsFromCommand(input: {
  readonly environment: typeof config.environment;
  readonly cwd: string | null;
  readonly serviceLabel: string | null;
  readonly adoptionNonce: string | null;
  readonly launcherRetry?: boolean;
  readonly transitionId: string | null;
  readonly probeNonce: string | null;
}): RunHostStartOptions {
  if (
    input.adoptionNonce !== null &&
    (input.serviceLabel === null ||
      input.transitionId !== null ||
      input.probeNonce !== null)
  ) {
    throw cliError({
      code: CLI_ERROR_CODES.INVALID_ARGUMENT,
      message:
        "host start adoption nonce requires a service label and cannot be combined with a probe",
      details: {
        serviceLabelProvided: input.serviceLabel !== null,
        transitionIdProvided: input.transitionId !== null,
        probeNonceProvided: input.probeNonce !== null,
      },
      exitCode: 1,
    });
  }
  const probeValues = [
    input.serviceLabel,
    input.transitionId,
    input.probeNonce,
  ];
  const probeValueCount = probeValues.filter((value) => value !== null).length;
  if (probeValueCount === 0) {
    return { environment: input.environment, cwd: input.cwd };
  }
  if (
    input.serviceLabel !== null &&
    input.transitionId === null &&
    input.probeNonce === null
  ) {
    return {
      environment: input.environment,
      cwd: input.cwd,
      serviceLabel: input.serviceLabel,
      adoptionNonce: input.adoptionNonce,
      ...(input.launcherRetry === true ? { launcherRetry: true } : {}),
    };
  }
  if (
    input.serviceLabel === null ||
    input.transitionId === null ||
    input.probeNonce === null
  ) {
    throw cliError({
      code: CLI_ERROR_CODES.INVALID_ARGUMENT,
      message:
        "host start probe requires --service-label, --transition-id, and --probe-nonce together",
      details: {
        serviceLabelProvided: input.serviceLabel !== null,
        transitionIdProvided: input.transitionId !== null,
        probeNonceProvided: input.probeNonce !== null,
      },
      exitCode: 1,
    });
  }
  return {
    environment: input.environment,
    cwd: input.cwd,
    probe: {
      serviceLabel: input.serviceLabel,
      transitionId: input.transitionId,
      probeNonce: input.probeNonce,
    },
  };
}

import { Command, Option } from "commander";
import type { RawRunnerFlags } from "./runtime";

// Commander sets a default-true foo to false for --no-foo.
export function addRunnerFlags(cmd: Command): Command {
  return cmd
    .option(
      "--json",
      "Emit NDJSON events on stdout instead of human-readable text",
    )
    .option("--quiet", "Suppress non-essential human output")
    .option("--no-progress", "Suppress progress events / progress lines")
    .addOption(
      // Keep this hidden option until older Desktop callers retire. They can
      // discover a newer CLI and still pass --no-bootstrap to host status.
      // The runner logs the flag, but host status ignores it.
      // Rejecting it would cost the host failure card its bootstrap.log tail.
      new Option(
        "--no-bootstrap",
        "Compatibility option for older callers: skips the implicit provisioning 'host status' performs. No effect on any other command; becomes a no-op everywhere once that provisioning is removed.",
      ).hideHelp(),
    );
}

// Use null for unset or unrecognized options.
export function extractRunnerFlags(
  raw: Readonly<Record<string, unknown>>,
): RawRunnerFlags {
  return {
    json: raw.json === true ? true : null,
    quiet: raw.quiet === true ? true : null,
    noProgress: raw.progress === false ? true : null,
    noBootstrap: raw.bootstrap === false ? true : null,
  };
}

import { z } from "zod";
import type { CliError } from "../runner/errors";

export const hostStopCommandSchema = z.enum([
  "host restart",
  "host update",
  "host stop",
  "host uninstall",
  "host service uninstall",
  "host free-port-and-restart",
  "host install",
  "host ensure",
  "host apply",
]);

const ancestryRefusal = z.object({
  reason: z.literal("windows-host-ancestry"),
  command: hostStopCommandSchema,
  ancestryCause: z.enum([
    "scan-timeout",
    "scan-failed",
    "scan-empty",
    "scan-invalid",
    "caller-missing",
    "no-slot-row",
    "identity-unconfirmed",
    "slot-parent",
    "slot-ancestor",
    "missing-parent",
    "invalid-edge",
  ]),
  job: z.enum(["in-job", "probe-failed"]),
});

export type WindowsAncestryRefusal = z.infer<typeof ancestryRefusal>;

// Only these closed sets can cross the reporting boundary. In particular,
// never forward the request (args and cwd) or a PowerShell error.
export function windowsHandoffSentryTags(
  error: CliError,
): Record<string, string> | null {
  if (error.details?.reason !== "windows-host-ancestry") return null;
  const parsed = ancestryRefusal.safeParse(error.details);
  if (!parsed.success) return null;
  return {
    windows_handoff_command: parsed.data.command,
    windows_handoff_cause: parsed.data.ancestryCause,
    windows_handoff_job: parsed.data.job,
  };
}

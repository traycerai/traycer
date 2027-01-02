import { THIRD_PARTY_HAS_LWCR_PRINT } from "../host-lifecycle/__tests__/fixtures/launchctl";

// This capture has no pid, zero active count and nested resource states.
// Substitute the target and only the two top-level state lines.
export function submittedJob(
  target: string,
  first: string,
  second: string,
): string {
  return THIRD_PARTY_HAS_LWCR_PRINT.replace(
    /^gui\/501\/com\.docker\.helper = \{/,
    target + " = {",
  )
    .replace(/^\tstate = not running$/m, "\t" + first)
    .replace(/^\tjob state = exited$/m, "\t" + second);
}

export const submittedJobCases = [
  ["state = spawn failed", "job state = spawn failed", true],
  ["job state = exited", "state = spawn failed", true],
  ["state = spawn failed", "job state = not running", true],
  ["state = not running", "job state = spawn failed", true],
  ["job state = spawn failed", "state = exited", true],
  ["state = not running", "job state = exited", true],
  ["state = spawn failed", "job state = running", false],
  ["job state = spawn scheduled", "state = spawn failed", false],
  ["state = not running", "job state = spawn scheduled", false],
  ["state = spawn scheduled", "job state = exited", false],
  ["state = not running", "job state = unknown", false],
  ["state = spawn failed", "state = spawn failed", false],
  ["job state = exited", "job state = exited", false],
] as const;

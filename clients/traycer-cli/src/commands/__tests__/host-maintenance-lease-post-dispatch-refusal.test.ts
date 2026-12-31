import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Check the private `serveMaintenanceLease` handler through its source.
// After dispatch the actuator may have changed the install. Reporting a
// refusal could lead the caller to tell the user nothing ran.
const LEASE_SOURCE = readFileSync(
  new URL("../host-maintenance-lease.ts", import.meta.url),
  "utf8",
);

describe("serveMaintenanceLease distinguishes a post-dispatch actuator failure from a pre-dispatch refusal", () => {
  it('the execute-root dispatch catch does not answer every error with the same bare kind: "refused"', () => {
    const serveFn = LEASE_SOURCE.slice(
      LEASE_SOURCE.indexOf("async function serveMaintenanceLease("),
      LEASE_SOURCE.indexOf("async function superviseRootMaintenanceExecutor("),
    );
    expect(serveFn.length).toBeGreaterThan(200);

    const catchIdx = serveFn.indexOf("} catch (err) {");
    expect(catchIdx).toBeGreaterThan(-1);
    const catchBody = serveFn.slice(catchIdx, catchIdx + 300);

    expect(catchBody).not.toMatch(/kind:\s*"refused"/);
  });
});

/// <reference types="node" />

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const APP_ROOT = path.resolve(SRC_DIR, "..");
const PRODUCTION_SOURCE_PATHS = Object.keys(
  import.meta.glob([
    "/src/**/*.{ts,tsx}",
    "!/src/**/__tests__/**",
    "!/src/**/*.test.{ts,tsx}",
    "!/src/**/*.spec.{ts,tsx}",
  ]),
);

const AUTHN_READS = [
  "fetchAuthenticatedUser",
  "fetchRegisteredHosts",
  "fetchUserSessions",
  "mintLinkLoginCode",
  "readHostOwnership",
  "listTeamComputers",
  "listClaimedComputers",
  "listEnvironmentInvitations",
  "readEnvironmentPerson",
  "getSandboxGrants",
  "getTeamEnvironment",
  "getEnvironmentProviders",
  "readProfileRecords",
  "fetchLinkLoginStatus",
  "listCreditOffers",
  "getTeamChatAutoArchive",
] as const;

const AUTH_BOUNDARY_IMPLEMENTATION = "lib/auth/auth-service.ts";

const ALLOWLIST: Readonly<Record<string, string>> = {
  "hooks/host/use-host-claim.ts":
    "The disabled claim observers are read by each door state, whose query function repeats a failed answer after its own sign-in-era check.",
  "components/settings/panels/team-give-dialog.tsx":
    "The disabled readback repeats a failed ownership answer inside useGiveOwnership after its own sign-in-era check.",
  "lib/sandboxes/staged-sandbox-run.ts":
    "The staged run's account read is retried by the staged-run state machine after sign-in recovery.",
  "hooks/teams/use-claimed-computer-notice.ts":
    "The notice read is polled and refreshed when the registered-host list changes; it does not hold a failed answer.",
  "lib/host/auth-bound-host-directory.ts":
    "The host directory has its own auth-driven registry refresh and is not a TanStack query.",
};

function withoutComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//gu, "")
    .replace(/(^|\s)\/\/.*$/gmu, "$1");
}

function isSignInReadSource(source: string): boolean {
  const code = withoutComments(source);
  const directRead = AUTHN_READS.some((method) =>
    new RegExp(`\\.\\s*${method}\\s*\\(`, "u").test(code),
  );
  const environmentCloudQuery =
    /\bqueryFn\s*:/u.test(code) &&
    /\b(?:useEnvironmentCloud|environmentCloud)\s*\(/u.test(code);
  return directRead || environmentCloudQuery;
}

function unmarkedReaders(files: ReadonlyArray<string>): string[] {
  return files.flatMap((file) => {
    const source = readFileSync(file, "utf8");
    if (!isSignInReadSource(source)) return [];
    const relative = path.relative(SRC_DIR, file).split(path.sep).join("/");
    if (source.includes("signInReadMeta") || relative in ALLOWLIST) return [];
    return [relative];
  });
}

describe("sign-in reads in production queries", () => {
  const files = PRODUCTION_SOURCE_PATHS.map((key) => path.join(APP_ROOT, key));

  it("scans the sign-in query hooks, details drawer, and both special read paths", () => {
    const scanned = files.map((file) =>
      path.relative(SRC_DIR, file).split(path.sep).join("/"),
    );
    expect(scanned).toContain("hooks/auth/use-auth-user-query.ts");
    expect(scanned).toContain(
      "components/settings/details/settings-details-button.tsx",
    );
    expect(scanned).toContain("hooks/host/use-host-claim.ts");
    expect(scanned).toContain(AUTH_BOUNDARY_IMPLEMENTATION);
  });

  it("has a reason for each reader the query re-asker does not own", () => {
    for (const [relative, reason] of Object.entries(ALLOWLIST)) {
      const source = readFileSync(path.join(SRC_DIR, relative), "utf8");
      expect(reason.trim().length, relative).toBeGreaterThan(0);
      expect(source.length, relative).toBeGreaterThan(0);
      if (relative !== "lib/sandboxes/staged-sandbox-run.ts") {
        expect(isSignInReadSource(source), relative).toBe(true);
      }
    }
  });

  it("does not leave a sign-in reader outside the marked queries and explicit recovery paths", () => {
    const included = files.filter((file) => {
      const relative = path.relative(SRC_DIR, file).split(path.sep).join("/");
      return relative !== AUTH_BOUNDARY_IMPLEMENTATION;
    });
    expect(unmarkedReaders(included)).toEqual([]);
  });
});

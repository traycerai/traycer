import { describe, expect, it } from "vitest";
import type { HostOs } from "@traycer/protocol/host/environment/host-os";
import {
  canonicalEnvOverrideKey,
  chooseEnvOverrideRow,
  envOverrideKeyAliases,
  envOverrideVarNameForHarness,
  parseEnvOverrideKey,
} from "@traycer/protocol/host/environment/env-override-key";

const CANONICAL = "claude:API_BASE";
const LEGACY = "claude-code:API_BASE";

interface ChoiceCandidate {
  readonly key: string;
  readonly os: HostOs | "any" | null;
  readonly revision: bigint | number | string | null;
}

function row(
  key: string,
  os: ChoiceCandidate["os"],
  revision: ChoiceCandidate["revision"],
): ChoiceCandidate {
  return { key, os, revision };
}

describe("env override keys", () => {
  it("splits a key at the first colon and rejects keys without a prefix or a name", () => {
    expect(parseEnvOverrideKey("claude:HEADERS:X")).toEqual({
      prefix: "claude",
      name: "HEADERS:X",
    });
    expect(parseEnvOverrideKey("API_BASE")).toBeNull();
    expect(parseEnvOverrideKey(":API_BASE")).toBeNull();
    expect(parseEnvOverrideKey("claude:")).toBeNull();
  });

  it("canonicalizes only the claude-code prefix", () => {
    expect(canonicalEnvOverrideKey(LEGACY)).toBe(CANONICAL);
    expect(canonicalEnvOverrideKey(CANONICAL)).toBe(CANONICAL);
    expect(canonicalEnvOverrideKey("codex:API_BASE")).toBe("codex:API_BASE");
    expect(canonicalEnvOverrideKey("claude-code:")).toBe("claude-code:");
  });

  it("reads a variable name for either Claude Code form and no other harness", () => {
    expect(envOverrideVarNameForHarness(LEGACY, "claude")).toBe("API_BASE");
    expect(envOverrideVarNameForHarness(CANONICAL, "claude-code")).toBe(
      "API_BASE",
    );
    expect(envOverrideVarNameForHarness("codex:API_BASE", "claude")).toBeNull();
    expect(envOverrideVarNameForHarness("API_BASE", "claude")).toBeNull();
  });

  it("lists the canonical key first, then its legacy alias", () => {
    expect(envOverrideKeyAliases(LEGACY)).toEqual([CANONICAL, LEGACY]);
    expect(envOverrideKeyAliases(CANONICAL)).toEqual([CANONICAL, LEGACY]);
    expect(envOverrideKeyAliases("codex:API_BASE")).toEqual(["codex:API_BASE"]);
    expect(envOverrideKeyAliases("API_BASE")).toEqual(["API_BASE"]);
  });
});

describe("chooseEnvOverrideRow", () => {
  it("returns null when no candidate applies", () => {
    expect(chooseEnvOverrideRow([], "linux")).toBeNull();
    expect(chooseEnvOverrideRow([row(CANONICAL, "macos", "1")], "linux")).toBe(
      null,
    );
  });

  it("lets the host's own OS beat any and null whatever the key form or revision", () => {
    const own = row(LEGACY, "linux", "1");
    const any = row(CANONICAL, "any", "9");
    const unscoped = row(CANONICAL, null, "9");
    expect(chooseEnvOverrideRow([any, unscoped, own], "linux")).toBe(own);
    expect(chooseEnvOverrideRow([own, any, unscoped], "linux")).toBe(own);
  });

  it("admits only any and null rows when the host OS is unknown", () => {
    const any = row(LEGACY, "any", "1");
    expect(
      chooseEnvOverrideRow([row(CANONICAL, "linux", "9"), any], null),
    ).toBe(any);
    expect(chooseEnvOverrideRow([row(CANONICAL, "linux", "9")], null)).toBe(
      null,
    );
  });

  it("prefers any concrete OS over any in a projected scope", () => {
    const concrete = row(LEGACY, "macos", "1");
    expect(
      chooseEnvOverrideRow([row(CANONICAL, "any", "9"), concrete], "projected"),
    ).toBe(concrete);
  });

  it("compares revisions as numbers across string, number and bigint forms, with a missing revision last", () => {
    const tenth = row(LEGACY, "any", "10");
    expect(
      chooseEnvOverrideRow([row(CANONICAL, "any", "2"), tenth], "linux"),
    ).toBe(tenth);
    expect(
      chooseEnvOverrideRow(
        [row(CANONICAL, "any", 9), row(LEGACY, "any", 12n)],
        "linux",
      ),
    ).toMatchObject({ key: LEGACY });
    expect(
      chooseEnvOverrideRow(
        [row(CANONICAL, "any", null), row(LEGACY, "any", "0")],
        "linux",
      ),
    ).toMatchObject({ key: LEGACY });
  });

  it("breaks an OS and revision tie in favour of the canonical key, in either order", () => {
    const legacy = row(LEGACY, "any", "3");
    const canonical = row(CANONICAL, "any", "3");
    expect(chooseEnvOverrideRow([legacy, canonical], "linux")).toBe(canonical);
    expect(chooseEnvOverrideRow([canonical, legacy], "linux")).toBe(canonical);
  });

  it("keeps the first of two candidates that tie in every rule", () => {
    const first = row(LEGACY, "any", null);
    expect(
      chooseEnvOverrideRow([first, row(LEGACY, "any", null)], "linux"),
    ).toBe(first);
  });
});

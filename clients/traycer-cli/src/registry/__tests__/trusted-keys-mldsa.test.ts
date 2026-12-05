import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ root: "" }));

vi.mock("../../store/paths", async (importActual) => {
  const actual = await importActual<typeof import("../../store/paths")>();
  return { ...actual, cliSharedHomeDir: () => state.root };
});

import { config } from "../../config";
import { loadTrustedKeys } from "../trusted-keys";
import { makeKey } from "./minisign-test-helpers";
import { makeMldsaKey } from "./mldsa-test-helpers";

let originalPubkeys: readonly string[];
let originalMldsaPubkeys: readonly string[];

beforeEach(() => {
  state.root = mkdtempSync(join(tmpdir(), "traycer-trusted-keys-mldsa-"));
  originalPubkeys = config.hostTrustedPubkeys;
  originalMldsaPubkeys = config.hostTrustedMldsaPubkeys;
  config.hostTrustedPubkeys = [makeKey().trustedPublicKey.raw];
});

afterEach(() => {
  config.hostTrustedPubkeys = originalPubkeys;
  config.hostTrustedMldsaPubkeys = originalMldsaPubkeys;
  rmSync(state.root, { recursive: true, force: true });
  vi.restoreAllMocks();
});

function overlay(...lines: string[]): void {
  writeFileSync(
    join(state.root, "host-trusted-mldsa-pubkeys"),
    `${lines.join("\n")}\n`,
    "utf8",
  );
}

describe("ML-DSA trusted keys", () => {
  it("has no ML-DSA key set in a build that bakes none", async () => {
    config.hostTrustedMldsaPubkeys = [];

    expect((await loadTrustedKeys()).mldsaKeys).toBeNull();
  });

  it("ignores an overlay in a build that bakes no key", async () => {
    config.hostTrustedMldsaPubkeys = [];
    overlay(makeMldsaKey().publicKeyText);

    expect((await loadTrustedKeys()).mldsaKeys).toBeNull();
  });

  it("returns the baked keys with their key ids", async () => {
    const baked = makeMldsaKey();
    config.hostTrustedMldsaPubkeys = [baked.publicKeyText];

    const keys = (await loadTrustedKeys()).mldsaKeys;

    expect(keys?.map((key) => key.keyId)).toEqual([baked.keyId]);
  });

  it("adds overlay keys after the baked ones and never removes a baked key", async () => {
    const baked = makeMldsaKey();
    const extra = makeMldsaKey();
    config.hostTrustedMldsaPubkeys = [baked.publicKeyText];
    overlay("# operator key", extra.publicKeyText, "");

    const keys = (await loadTrustedKeys()).mldsaKeys;

    expect(keys?.map((key) => key.keyId)).toEqual([baked.keyId, extra.keyId]);
  });

  it("skips a malformed overlay line and keeps the baked key and the good lines", async () => {
    const baked = makeMldsaKey();
    const extra = makeMldsaKey();
    config.hostTrustedMldsaPubkeys = [baked.publicKeyText];
    overlay("not-a-key", extra.publicKeyText);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const keys = (await loadTrustedKeys()).mldsaKeys;

    expect(keys?.map((key) => key.keyId)).toEqual([baked.keyId, extra.keyId]);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("refuses a baked key that does not parse", async () => {
    config.hostTrustedMldsaPubkeys = ["not-a-key"];

    await expect(loadTrustedKeys()).rejects.toMatchObject({
      code: "E_CONFIG_INVALID",
    });
  });
});

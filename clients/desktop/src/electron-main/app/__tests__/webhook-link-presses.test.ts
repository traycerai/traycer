import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { webhookLinkPressStorage } from "../webhook-link-presses";

const fake = vi.hoisted(() => ({ userData: "" }));

vi.mock("electron", () => ({
  app: { getPath: () => fake.userData },
}));

const fileName = "webhook-link-presses.json";

describe("webhookLinkPressStorage", () => {
  beforeEach(() => {
    fake.userData = mkdtempSync(join(tmpdir(), "traycer-webhook-presses-"));
  });

  afterEach(() => {
    rmSync(fake.userData, { recursive: true, force: true });
  });

  it("reads in one instance what another wrote", async () => {
    webhookLinkPressStorage().write("one\ntwo");

    // `write` hands back nothing to wait on.
    await vi.waitFor(() =>
      expect(readFileSync(join(fake.userData, fileName), "utf8")).toContain(
        "two",
      ),
    );

    expect(webhookLinkPressStorage().read()).toBe("one\ntwo");
  });

  it("reads a missing file as none", () => {
    expect(webhookLinkPressStorage().read()).toBeNull();
  });

  it("reads a broken file as none", () => {
    writeFileSync(join(fake.userData, fileName), '"one');

    expect(webhookLinkPressStorage().read()).toBeNull();
  });
});

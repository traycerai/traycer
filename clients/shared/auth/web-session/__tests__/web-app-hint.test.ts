// The hint the website reads, taken away through the real slot.
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { withWebSessionRecord } from "../slot";
import type { WebSessionRecord } from "../record";
import { installWebPage } from "./web-page";

const ATTRIBUTES = "Path=/; Secure; SameSite=Lax; Max-Age=0";
const SIGNED_OUT: WebSessionRecord = { v: 1, session: null };

/** Puts the page at `hostname`; answers the cookies it writes. */
function pageAt(hostname: string): string[] {
  const written: string[] = [];
  vi.stubGlobal("window", { location: { hostname } });
  vi.stubGlobal("document", {
    set cookie(value: string) {
      written.push(value);
    },
  });
  return written;
}

function publishRecord(record: WebSessionRecord): Promise<void> {
  return withWebSessionRecord(async (_held, publish) => publish(record));
}

beforeEach(() => {
  installWebPage();
});

afterAll(() => {
  vi.unstubAllGlobals();
});

describe("the web app hint at sign-out", () => {
  it.each([
    ["app.traycer.ai", `traycer_web_app=; Domain=traycer.ai; ${ATTRIBUTES}`],
    [
      "app.dev.traycer.ai",
      `traycer_web_app_dev=; Domain=dev.traycer.ai; ${ATTRIBUTES}`,
    ],
  ])("is removed on %s", async (hostname, removal) => {
    const written = pageAt(hostname);

    await publishRecord(SIGNED_OUT);

    expect(written).toEqual([removal]);
  });

  it.each(["traycer.ai", "dev.traycer.ai", "localhost"])(
    "writes nothing on %s",
    async (hostname) => {
      const written = pageAt(hostname);

      await publishRecord(SIGNED_OUT);

      expect(written).toEqual([]);
    },
  );

  it("stays when a sign-in is published", async () => {
    const written = pageAt("app.traycer.ai");

    await publishRecord({
      v: 1,
      session: {
        token: "test-token",
        refreshToken: "test-refresh",
        savedAt: "2026-01-01T00:00:00.000Z",
        user: { id: "user-1", email: "", name: "" },
        rotationCode: null,
      },
    });

    expect(written).toEqual([]);
  });
});

// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { captureException, flush, init } from "@sentry/browser";
import { pageSentryInitOptions } from "@traycer-clients/shared/crash-reports/page-crash-reports";
import {
  arrayOf,
  eventsFrom,
  fieldOf,
  memoryTransport,
  resetSentry,
  wireOf,
} from "./report-test-support";

const FILE = "index-BE1HAKFl.js";

afterEach(async () => {
  await resetSentry();
});

async function send(bundleFolder: string, error: Error): Promise<unknown[]> {
  const sent: unknown[] = [];
  const options = pageSentryInitOptions(
    {
      sentryDsn: "https://public@sentry.invalid/1",
      sentryRelease: "",
      environment: "production",
    },
    memoryTransport(sent),
    true,
    { bundleFolder, ownTags: {} },
  );
  if (options === null) throw new Error("expected options");
  init({ ...options, defaultIntegrations: false, integrations: [] });
  captureException(error);
  await flush(2_000);
  return sent;
}

function errorFrom(files: readonly string[]): Error {
  const error = new Error("synthetic web crash");
  error.stack = [
    "Error: synthetic web crash",
    ...files.map((file, index) => `    at fn${index} (${file}:1:10)`),
  ].join("\n");
  return error;
}

function filesOf(sent: unknown[]): unknown[] {
  const values = arrayOf(
    fieldOf(fieldOf(eventsFrom(sent)[0], "exception"), "values"),
  );
  return arrayOf(fieldOf(fieldOf(values[0], "stacktrace"), "frames")).map(
    (frame) => fieldOf(frame, "filename"),
  );
}

describe("pageSentryInitOptions: the shell's bundle folder", () => {
  it.each([
    ["/app-assets/", "/assets/"],
    ["/assets/", "/app-assets/"],
  ])(
    "keeps a line from %s on the page's address, not from %s or elsewhere",
    async (own, other) => {
      const sent = await send(
        own,
        errorFrom([
          `${location.origin}${own}${FILE}`,
          `${location.origin}${other}${FILE}`,
          `https://evil.example${own}${FILE}`,
          "chrome-extension://abcdefgh/content.js",
        ]),
      );

      expect(filesOf(sent)).toHaveLength(1);
      expect(filesOf(sent)[0]).toContain(`${own}${FILE}`);
      const wire = wireOf(sent[0]);
      expect(wire).not.toContain("evil.example");
      expect(wire).not.toContain("chrome-extension");
      expect(wire).not.toContain(`${location.origin}${other}`);
    },
  );

  it("still sends an error that has no stack", async () => {
    const error = new Error("no stack here");
    error.stack = "";

    const sent = await send("/app-assets/", error);

    expect(wireOf(sent[0])).toContain("no stack here");
  });
});

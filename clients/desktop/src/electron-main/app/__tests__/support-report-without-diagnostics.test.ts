import { describe, expect, it, vi } from "vitest";
import { BrowserClient } from "@sentry/browser";
import {
  captureFeedback,
  createTransport,
  Scope,
  serializeEnvelope,
  type Envelope,
} from "@sentry/core";
import { initCrashReporter } from "../crash-reporter";
import { REPORT_WITHOUT_DIAGNOSTICS } from "../support-report-without-diagnostics";

vi.mock("electron", () => ({
  app: {
    getVersion: (): string => "0.0.0",
    getPath: (): string => "user-data",
  },
  crashReporter: {
    start: (): void => undefined,
  },
}));

vi.mock("../logger", () => ({
  log: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock("../../../config", () => ({
  config: {
    environment: "test",
    sentryDsn: "https://public@example.invalid/1",
  },
  isDevBuild: false,
}));

vi.mock("@sentry/electron/main", async () => {
  const { getGlobalScope } = await import("@sentry/core");
  return {
    getGlobalScope,
    init: (): void => undefined,
    getClient: (): undefined => undefined,
    makeElectronOfflineTransport: (): undefined => undefined,
  };
});

const RELEASE = "traycer-desktop@9.8.7";
const REPORT_ID = "rpt_8b8bcd4306ab4aa78fb60f3096ded3ae";

/**
 * The envelope a real client puts on the wire for one report, header included,
 * with the processor the crash reporter installs on the global scope.
 */
async function sentReport(data: string | undefined): Promise<string> {
  const sent: Envelope[] = [];
  const client = new BrowserClient({
    dsn: "https://public@example.invalid/1",
    release: RELEASE,
    environment: "production",
    tracesSampleRate: 1,
    integrations: [],
    stackParser: () => [],
    transport: (options) => {
      const transport = createTransport(options, () =>
        Promise.resolve({ statusCode: 200 }),
      );
      return {
        ...transport,
        send: (envelope) => {
          sent.push(envelope);
          return transport.send(envelope);
        },
      };
    },
  });
  const scope = new Scope();
  scope.setClient(client);
  client.init();
  scope.setTag("foreignTag", "foreign-tag-value");
  scope.addBreadcrumb({ message: "breadcrumb-trail-value" });
  for (const name of ["device", "os", "app", "runtime"]) {
    scope.setContext(name, { name: `${name}-context-value` });
  }
  captureFeedback(
    { message: "the written idea", email: "person@example.invalid" },
    {
      data,
      captureContext: { tags: { reportId: REPORT_ID } },
      attachments: [{ filename: "shot.txt", data: "attached-file-value" }],
    },
    scope,
  );
  await client.flush(1_000);
  expect(sent).toHaveLength(1);
  return sent
    .map((envelope) => {
      const wire = serializeEnvelope(envelope);
      return typeof wire === "string" ? wire : new TextDecoder().decode(wire);
    })
    .join("");
}

initCrashReporter();

const KEPT = [
  "the written idea",
  "person@example.invalid",
  REPORT_ID,
  '"filename":"shot.txt"',
];
const DIAGNOSTICS = [
  "breadcrumb-trail-value",
  "9.8.7",
  "device-context-value",
  "os-context-value",
  "app-context-value",
  "runtime-context-value",
  "foreign-tag-value",
];

describe("withoutDiagnostics", () => {
  it("sends a marked report with the person's words, files and report id, and none of the SDK's diagnostics", async () => {
    const wire = await sentReport(REPORT_WITHOUT_DIAGNOSTICS);

    for (const value of KEPT) expect(wire).toContain(value);
    for (const value of DIAGNOSTICS) expect(wire).not.toContain(value);
  });

  it("leaves an unmarked report as the SDK made it", async () => {
    const wire = await sentReport(undefined);

    for (const value of [...KEPT, ...DIAGNOSTICS])
      expect(wire).toContain(value);
  });
});

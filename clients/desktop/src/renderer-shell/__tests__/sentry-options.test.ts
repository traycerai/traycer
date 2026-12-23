import { beforeAll, describe, expect, it, vi } from "vitest";
import { serializeEnvelope, type Envelope } from "@sentry/core";
import { flush } from "@sentry/browser";
import { captureException, init } from "@sentry/electron/renderer";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { createAppQueryClient } from "@/lib/query-client";
import { captureReportIssueError } from "@/lib/report-issue-error-capture";
import { rendererSentryOptions } from "../sentry-options";

// The log itself masks a path and what follows it, so the words that must stay
// there come before this one.
const HOST_WORDS = "could not open the secret plan for the launch in";
const HOST_TEXT = `${HOST_WORDS} /Users/ann/notes`;
const PROSE = "the second launch plan";
const CREDENTIAL = "csrftoken=made-up-value";

const envelopes: Envelope[] = [];
const scopes: string[] = [];
const warned: unknown[][] = [];

function hostFailure(): HostRpcError {
  return new HostRpcError({
    code: "RPC_ERROR",
    message: HOST_TEXT,
    requestId: "req-77",
    method: "epic.get",
    fatalDetails: null,
  });
}

/** Reports one error, and returns the event it left with, as text. */
async function sentEvent(report: () => void): Promise<string> {
  envelopes.length = 0;
  report();
  expect(await flush(2_000)).toBe(true);
  const events = envelopes.filter((envelope) =>
    envelope[1].some(([header]) => header.type === "event"),
  );
  expect(events).toHaveLength(1);
  return events
    .map((envelope) => serializeEnvelope(envelope).toString())
    .join("\n");
}

describe("the app window's crash reports", () => {
  beforeAll(() => {
    // Under the SDK's console integration, so this sees what the log gets.
    vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
      warned.push(args);
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const ignore = (): void => undefined;
    Object.defineProperty(window, "__SENTRY_IPC__", {
      configurable: true,
      value: {
        "sentry-ipc": {
          sendRendererStart: ignore,
          sendScope: (body: string) => {
            scopes.push(body);
          },
          sendEnvelope: ignore,
          sendStatus: ignore,
          sendStructuredLog: ignore,
          sendMetric: ignore,
        },
      },
    });
    init(
      rendererSentryOptions({
        dsn: "https://public@sentry.invalid/1",
        environment: "dev",
        transport: () => ({
          send: (envelope) => {
            envelopes.push(envelope);
            return Promise.resolve({ statusCode: 200 });
          },
          flush: () => Promise.resolve(true),
        }),
      }),
    );
  });

  it("keeps a computer's error text in the log and out of the report and the main process", async () => {
    const client = createAppQueryClient();
    await expect(
      client.fetchQuery({
        queryKey: ["host", "failing"],
        queryFn: () => Promise.reject(hostFailure()),
        retry: false,
      }),
    ).rejects.toThrow(HOST_TEXT);
    console.error("label for a bare error", hostFailure());
    console.warn(
      `[traycer-gui] ${JSON.stringify({
        source: "gui-app",
        level: "warn",
        message: "a record with prose",
        fields: { error: PROSE, epicId: "epic-42" },
      })}`,
    );

    expect(warned.join("\n")).toContain("[query] request failed");
    expect(warned.join("\n")).toContain(HOST_WORDS);

    const event = await sentEvent(() => {
      captureException(new Error("an unrelated failure"));
    });
    // The SDK moves each breadcrumb to the main process, whose next report
    // carries it, and keeps none for the window's own events.
    const mainProcess = scopes.join("\n");
    for (const left of [event, mainProcess]) {
      expect(left).not.toContain("secret plan");
      expect(left).not.toContain("/Users/ann");
      expect(left).not.toContain(PROSE);
    }
    expect(mainProcess).toContain("[query] request failed");
    expect(mainProcess).toContain('\\"code\\":\\"RPC_ERROR\\"');
    expect(mainProcess).toContain('\\"method\\":\\"epic.get\\"');
    expect(mainProcess).toContain('\\"requestId\\":\\"req-77\\"');
    expect(mainProcess).toContain('\\"name\\":\\"HostRpcError\\"');
    expect(mainProcess).toContain("label for a bare error");
    expect(mainProcess).toContain(
      `HostRpcError code=RPC_ERROR method=epic.get requestId=req-77 <${HOST_TEXT.length} chars>`,
    );
    expect(mainProcess).toContain("a record with prose");
    expect(mainProcess).toContain("epic-42");
    expect(mainProcess).toContain(`<${PROSE.length} chars>`);
  });

  it.each([
    {
      name: "an unhandled rejection",
      report: (): void => {
        const rejection = new Event("unhandledrejection");
        Object.defineProperty(rejection, "reason", { value: hostFailure() });
        window.dispatchEvent(rejection);
      },
      appWords: [],
    },
    {
      name: "an error screen's capture",
      report: (): void => {
        captureReportIssueError({
          error: hostFailure(),
          componentStack: null,
          errorCode: null,
          sourceAction: null,
        });
      },
      appWords: [],
    },
    {
      name: "an app error that has it as its cause",
      report: (): void => {
        captureException(new Error("app words", { cause: hostFailure() }));
      },
      appWords: ["app words"],
    },
  ])(
    "reports $name without the computer's text",
    async ({ report, appWords }) => {
      scopes.length = 0;
      const summary = `code=RPC_ERROR method=epic.get requestId=req-77 <${HOST_TEXT.length} chars>`;

      const event = await sentEvent(report);

      const mainProcess = scopes.join("\n");
      for (const left of [event, mainProcess]) {
        expect(left).not.toContain("secret plan");
        expect(left).not.toContain("/Users/ann");
        expect(left).toContain(summary);
      }
      // The SDK's own breadcrumb for the report did reach the main process.
      expect(mainProcess).toContain('"category":"sentry.event"');
      for (const words of appWords) {
        expect(event).toContain(words);
      }
    },
  );

  it("scrubs a credential out of the error it reports", async () => {
    const event = await sentEvent(() => {
      captureException(new Error(`sync failed for ${CREDENTIAL}`));
    });

    expect(event).toContain("sync failed for csrftoken=<redacted>");
    expect(event).not.toContain("made-up-value");
  });
});

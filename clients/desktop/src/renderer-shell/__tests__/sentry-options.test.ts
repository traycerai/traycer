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
// A line of a message that the SDK's stack parser reads as a frame.
const STACK_LINE = "    at secretPlan (/srv/secret/launch.ts:3:7)";
const TWO_LINE_TEXT = `could not load\n${STACK_LINE}`;
// A stack parser that reads the first line takes what follows "at " for a file.
const PLACE_TEXT = "no space left at /srv/hidden/plan";
// The first begins the second.
const SHORT_TEXT = "the plan";
const LONG_TEXT = `${SHORT_TEXT} for the hidden launch`;

const envelopes: Envelope[] = [];
const scopes: string[] = [];
const warned: unknown[][] = [];

function summaryOf(message: string): string {
  return `code=RPC_ERROR method=epic.get requestId=req-77 <${message.length} chars>`;
}

function hostFailure(message: string): HostRpcError {
  return new HostRpcError({
    code: "RPC_ERROR",
    message,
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
        queryFn: () => Promise.reject(hostFailure(HOST_TEXT)),
        retry: false,
      }),
    ).rejects.toThrow(HOST_TEXT);
    console.error("label for a bare error", hostFailure(HOST_TEXT));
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
        Object.defineProperty(rejection, "reason", {
          value: hostFailure(HOST_TEXT),
        });
        window.dispatchEvent(rejection);
      },
      hidden: ["secret plan", "/Users/ann"],
      messages: [HOST_TEXT],
      appWords: [],
    },
    {
      name: "an error screen's capture",
      report: (): void => {
        captureReportIssueError({
          error: hostFailure(HOST_TEXT),
          componentStack: null,
          errorCode: null,
          sourceAction: null,
        });
      },
      hidden: ["secret plan", "/Users/ann"],
      messages: [HOST_TEXT],
      appWords: [],
    },
    {
      name: "an app error that has it as its cause",
      report: (): void => {
        captureException(
          new Error("app words", { cause: hostFailure(HOST_TEXT) }),
        );
      },
      hidden: ["secret plan", "/Users/ann"],
      messages: [HOST_TEXT],
      appWords: ["app words"],
    },
    {
      name: "a message whose later line reads as a stack line",
      report: (): void => {
        captureException(hostFailure(TWO_LINE_TEXT));
      },
      hidden: ["secretPlan", "launch.ts"],
      messages: [TWO_LINE_TEXT],
      appWords: [],
    },
    {
      name: "an app error that quotes a message reading as a stack line",
      report: (): void => {
        const cause = hostFailure(STACK_LINE);
        captureException(
          new Error(`load failed:\n${cause.message}`, { cause }),
        );
      },
      hidden: ["secretPlan", "launch.ts"],
      messages: [STACK_LINE],
      appWords: ["load failed:"],
    },
    {
      name: "a one-line message with a place in it",
      report: (): void => {
        captureException(hostFailure(PLACE_TEXT));
      },
      hidden: ["hidden/plan"],
      messages: [PLACE_TEXT],
      appWords: [],
    },
    {
      name: "grouped errors where one message begins another",
      report: (): void => {
        // The longer one first: the walk takes the last of a group first.
        captureException(
          new AggregateError(
            [hostFailure(LONG_TEXT), hostFailure(SHORT_TEXT)],
            "two calls failed",
          ),
        );
      },
      hidden: ["for the hidden launch"],
      messages: [LONG_TEXT, SHORT_TEXT],
      appWords: ["two calls failed"],
    },
  ])(
    "reports $name without the computer's text",
    async ({ report, hidden, messages, appWords }) => {
      scopes.length = 0;
      const event = await sentEvent(report);

      const mainProcess = scopes.join("\n");
      for (const left of [event, mainProcess]) {
        for (const words of hidden) {
          expect(left).not.toContain(words);
        }
        expect(left).toContain("code=RPC_ERROR method=epic.get");
      }
      for (const message of messages) {
        expect(event).toContain(summaryOf(message));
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

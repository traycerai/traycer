import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import { captureException, flush, getClient } from "@sentry/browser";
import {
  arrayOf,
  eventsFrom,
  fieldOf,
  resetSentry,
  wireOf,
} from "@traycer-clients/shared/crash-reports/__tests__/report-test-support";
import { reportRuntimeWorkerFatal } from "@traycer-clients/gui-app/src/stores/epics/open-epic/runtime/worker/worker-error-reports";
import { startCrashReports } from "../src/crash-reports";
import { WebRunnerHost } from "../src/web-runner-host";

const network = vi.hoisted(() => {
  const sent: unknown[] = [];
  /** Settles when a run is sent. */
  const ran = Promise.withResolvers<void>();
  return { sent, ran };
});

vi.mock("@sentry/browser", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sentry/browser")>()),
  makeFetchTransport: () => ({
    send: (envelope: unknown) => {
      network.sent.push(envelope);
      if (JSON.stringify(envelope).includes('"type":"session"'))
        network.ran.resolve();
      return Promise.resolve({ statusCode: 200 });
    },
    flush: () => Promise.resolve(true),
  }),
}));

const OURS = `${location.origin}/app-assets/index-BE1HAKFl.js`;

afterEach(async () => {
  await resetSentry();
  network.sent.length = 0;
  Reflect.deleteProperty(navigator, "userAgent");
  window.history.replaceState({}, "", "/");
});

function start(sentryDsn: string): void {
  startCrashReports(
    {
      sentryDsn,
      sentryRelease: "traycer-web@1.2.3",
      environment: "production",
      buildCommit: "abc1234",
    },
    "ios",
  );
}

function errorAt(message: string, file: string): Error {
  const error = new Error(message);
  error.stack = `Error: ${message}\n    at fn (${file}:1:10)\n    at run (${OURS}:2:20)`;
  return error;
}

async function eventFor(error: Error): Promise<unknown> {
  captureException(error);
  await flush(2_000);
  return eventsFrom(network.sent)[0];
}

function wire(): string {
  return network.sent.map(wireOf).join("\n");
}

/** The runs sent, by id: an error sends an update of the same run. */
function runIds(): Set<unknown> {
  return new Set(
    network.sent
      .flatMap((envelope) => arrayOf(arrayOf(envelope)[1]))
      .filter((item) => fieldOf(arrayOf(item)[0], "type") === "session")
      .map((item) => fieldOf(arrayOf(item)[1], "sid")),
  );
}

describe("startCrashReports", () => {
  it("starts nothing without a baked address", () => {
    start("");
    expect(getClient()).toBeUndefined();
  });

  // Keep this the first start of the file: the SDK sets its session
  // integration up once per page, so only the first start counts a run.
  it("leaves no page address after page changes, and counts one run", async () => {
    start("https://public@sentry.invalid/1");

    window.history.pushState({}, "", "/task/SECRET-TASK-ID?q=SECRET-QUERY");
    window.history.pushState({}, "", "/task/SECRET-OTHER-ID");
    await eventFor(errorAt("after navigating", OURS));

    expect(wire()).toContain("after navigating");
    expect(wire()).not.toContain("SECRET");
    // The run is sent when the page goes idle.
    await network.ran.promise;
    expect(runIds().size).toBe(1);
  });

  it("does not send an error that came from a browser extension", async () => {
    start("https://public@sentry.invalid/1");

    captureException(
      errorAt("from an extension", "chrome-extension://abcdefgh/content.js"),
    );
    const event = await eventFor(errorAt("from the app", OURS));

    expect(eventsFrom(network.sent)).toHaveLength(1);
    expect(JSON.stringify(event)).toContain("from the app");
  });

  it.each([
    [
      "Edge",
      "124.0",
      "Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36 Edg/124.0.0.0",
    ],
    [
      "Firefox",
      "125.0",
      "Mozilla/5.0 (X11; Linux x86_64; rv:125.0) Gecko/20100101 Firefox/125.0",
    ],
    [
      "Chrome",
      "124.0",
      "Mozilla/5.0 (Macintosh) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    ],
    [
      "Safari",
      "17.4",
      "Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15",
    ],
    [
      "Chrome",
      "124.0",
      "Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/124.0.0.0 Mobile/15E148 Safari/604.1",
    ],
  ])(
    "names %s %s, the system and the commit, and sends no user agent",
    async (name, version, userAgent) => {
      Object.defineProperty(navigator, "userAgent", {
        configurable: true,
        value: userAgent,
      });
      start("https://public@sentry.invalid/1");

      const event = await eventFor(errorAt("which browser", OURS));

      const contexts = fieldOf(event, "contexts");
      expect(fieldOf(contexts, "browser")).toEqual({ name, version });
      expect(fieldOf(contexts, "os")).toEqual({ name: "iOS" });
      expect(fieldOf(fieldOf(event, "tags"), "commit")).toBe("abc1234");
      expect(wire()).not.toContain("Mozilla");
    },
  );

  it("reports the background worker's failure", async () => {
    start("https://public@sentry.invalid/1");

    reportRuntimeWorkerFatal(
      "worker fell over",
      `Error: worker fell over\n    at run (${OURS}:2:20)`,
    );
    await flush(2_000);

    expect(wire()).toContain("EpicRuntimeWorkerFatal");
  });

  it("tags the screen the runner host was told about", async () => {
    start("https://public@sentry.invalid/1");
    // The method uses no instance state; constructing a host reads storage.
    const host = Object.create(WebRunnerHost.prototype) as WebRunnerHost;

    host.reportVisibleScreen({ kind: "settings" });
    const event = await eventFor(errorAt("on settings", OURS));

    expect(fieldOf(fieldOf(event, "tags"), "screen")).toBe("settings");
  });
});

const WEB_SRC = resolve(import.meta.dirname, "../src");
const SHARED = resolve(import.meta.dirname, "../../shared");
const PROTOCOL = resolve(import.meta.dirname, "../../../protocol/src");

function sourceFile(from: string, specifier: string): string {
  const path = specifier.startsWith(".")
    ? resolve(dirname(from), specifier)
    : resolve(
        specifier
          .replace("@traycer-clients/shared", SHARED)
          .replace("@traycer/protocol", PROTOCOL),
      );
  const found = [".ts", ".tsx"]
    .map((ending) => path + ending)
    .find((file) => existsSync(file));
  if (found === undefined) {
    throw new Error(`${from} imports ${specifier}, which has no source file`);
  }
  return found;
}

/**
 * Every file that `entry` pulls in through static imports, and every package
 * those files name. A package is named, not followed, unless it is our own.
 */
function staticImportsOf(entry: string): {
  readonly files: ReadonlyArray<string>;
  readonly packages: ReadonlyArray<string>;
} {
  const files = new Set([entry]);
  const packages: string[] = [];
  for (const file of files) {
    const source = ts.createSourceFile(
      file,
      readFileSync(file, "utf8"),
      ts.ScriptTarget.Latest,
      false,
    );
    for (const statement of source.statements) {
      if (
        !ts.isImportDeclaration(statement) &&
        !ts.isExportDeclaration(statement)
      ) {
        continue;
      }
      const from = statement.moduleSpecifier;
      if (from === undefined || !ts.isStringLiteral(from)) continue;
      // A type alone brings no code.
      const typeOnly = ts.isExportDeclaration(statement)
        ? statement.isTypeOnly
        : statement.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword;
      if (typeOnly) continue;
      if (
        /^(\.|@traycer-clients\/shared\/|@traycer\/protocol\/)/.test(from.text)
      ) {
        files.add(sourceFile(file, from.text));
      } else {
        packages.push(from.text);
      }
    }
  }
  return { files: [...files], packages };
}

describe("the first file a signed-out person gets", () => {
  it("brings neither the app nor the crash library", () => {
    const { files, packages } = staticImportsOf(resolve(WEB_SRC, "main.tsx"));

    expect(files).toContain(resolve(SHARED, "auth/web-session/record.ts"));
    expect(
      files.filter((file) =>
        /\/gui-app\/|\/crash-reports|\/web\/src\/app\.tsx$/.test(file),
      ),
    ).toEqual([]);
    // Any package at all would be new weight: today there is none.
    expect(packages).toEqual([]);
  });
});

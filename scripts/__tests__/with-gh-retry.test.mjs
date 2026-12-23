// scripts/with-gh-retry.cjs: which failed `gh` attempts it repeats, and what it
// prints. It runs with a fake `gh` as the only command on PATH, and its waits
// are recorded instead of slept.

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, onTestFinished } from "vitest";
import { recordWaits, writeFakeCommand } from "./fixtures/fake-command.mjs";

const HELPER = fileURLToPath(new URL("../with-gh-retry.cjs", import.meta.url));
const ARGS = ["api", "repos/o/r"];
const OK = { exit: 0, stdout: "answer\n" };
const failed = (stderr) => ({ exit: 1, stderr: `${stderr}\n` });

/** Runs the helper; each `gh` call takes the next answer, the last repeats. */
function withRetry(answers, argv) {
  const directory = mkdtempSync(join(tmpdir(), "with-gh-retry-"));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  const calls = writeFakeCommand(
    directory,
    "gh",
    answers,
    `process.stdout.write(answer.stdout ?? "");
process.stderr.write(answer.stderr ?? "");`,
  );
  const waits = recordWaits(directory);
  const run = spawnSync(
    process.execPath,
    ["--require", waits.preload, HELPER, ...argv],
    { env: { PATH: directory }, encoding: "utf8", timeout: 30_000 },
  );
  return {
    status: run.status,
    stdout: run.stdout,
    stderr: run.stderr,
    calls: calls(),
    waits: waits.seconds(),
  };
}

// The fake gh is a shebang script, which Windows does not execute.
describe.skipIf(process.platform === "win32")("with-gh-retry", () => {
  it.each([
    ["a 502", "gh: Bad Gateway (HTTP 502)"],
    ["a GraphQL 502", "GraphQL: non-200 OK status code: 502 Bad Gateway"],
    [
      "a DNS failure",
      "error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com",
    ],
    ["a dropped request", 'Get "https://api.github.com/repos/o/r": EOF'],
    ["a body that ends early", "unexpected end of JSON input"],
    [
      "a reset connection",
      "read tcp 10.0.0.2:50432->140.82.112.6:443: read: connection reset by peer",
    ],
    [
      "an HTTP/2 GOAWAY",
      'http2: server sent GOAWAY and closed the connection; LastStreamID=1, ErrCode=NO_ERROR, debug=""',
    ],
  ])("sends the same call again after %s", (_name, stderr) => {
    const result = withRetry([failed(stderr), OK], ["gh", ...ARGS]);

    expect(result.status).toBe(0);
    expect(result.stdout).toBe(OK.stdout);
    expect(result.calls).toEqual([ARGS, ARGS]);
    expect(result.waits).toEqual([2]);
  });

  it("gives up on a persistent 5xx after four attempts, with gh's exit status", () => {
    const result = withRetry(
      [{ exit: 4, stderr: "gh: Service Unavailable (HTTP 503)\n" }],
      ["gh", ...ARGS],
    );

    expect(result.status).toBe(4);
    expect(result.calls).toHaveLength(4);
    expect(result.waits).toEqual([2, 5, 10]);
  });

  it.each([
    ["a 404", "gh: Not Found (HTTP 404)"],
    ["a 403", "gh: Forbidden (HTTP 403)"],
    ["a 429", "gh: Too Many Requests (HTTP 429)"],
    [
      "a 5xx beside a 4xx",
      "gh: Bad Gateway (HTTP 502)\ngh: Not Found (HTTP 404)",
    ],
  ])("makes one attempt on %s", (_name, stderr) => {
    const result = withRetry([failed(stderr), OK], ["gh", ...ARGS]);

    expect(result.status).toBe(1);
    expect(result.calls).toEqual([ARGS]);
    expect(result.waits).toEqual([]);
  });

  it.each([
    ["takes `release not found` as the answer", [], 1, []],
    [
      "sends the call again on `release not found` under --release-must-exist",
      ["--release-must-exist"],
      2,
      [2],
    ],
  ])("%s", (_name, flags, attempts, waits) => {
    const result = withRetry(
      [failed("release not found"), OK],
      [...flags, "gh", "release", "view", "v1"],
    );

    expect(result.calls).toEqual(
      Array(attempts).fill(["release", "view", "v1"]),
    );
    expect(result.waits).toEqual(waits);
  });

  it("prints the last attempt's stdout alone", () => {
    const result = withRetry(
      [
        { exit: 1, stdout: '["cut off', stderr: "unexpected EOF\n" },
        { exit: 0, stdout: '["whole"]\n' },
      ],
      ["gh", ...ARGS],
    );

    expect(result.stdout).toBe('["whole"]\n');
  });

  it("keeps a signed URL out of the repeat lines and the forwarded error", () => {
    const result = withRetry(
      [
        failed(
          'Get "https://objects.example.test/a?X-Amz-Signature=signed-secret": EOF',
        ),
      ],
      ["gh", "release", "download", "v1"],
    );

    const repeat = (attempt, wait) =>
      `gh release failed: connection failure (attempt ${attempt} of 4); next attempt in ${wait} s\n`;
    expect(result.stderr).toBe(
      `${repeat(1, 2)}${repeat(2, 5)}${repeat(3, 10)}Get "<url>": EOF\n`,
    );
  });

  it("refuses a command other than gh without running it", () => {
    const result = withRetry([OK], ["curl", "https://example.test/x"]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Usage: with-gh-retry.cjs");
    expect(result.calls).toEqual([]);
  });
});

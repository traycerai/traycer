#!/usr/bin/env node
"use strict";

// Runs one `gh` command, repeating an attempt that failed with a 5xx or a
// broken connection: four attempts, 2, 5 and 10 seconds apart. Only for a read
// or a write that is safe to send again, so never for `gh release create`,
// `gh pr create` or a workflow dispatch.
//
//   node scripts/with-gh-retry.cjs [--release-must-exist] gh ARGUMENT...
//
// `--release-must-exist` also repeats `release not found`, for a caller whose
// release is already published: GitHub can answer that right after publishing.
//
// stdout is the last attempt's alone. A download needs `--clobber`, or a
// partial file from one attempt fails the next. gh can name a signed download
// URL in its errors, so no URL reaches the log.

const { spawnSync } = require("node:child_process");

const WAITS_SECONDS = [2, 5, 10];
const ATTEMPTS = WAITS_SECONDS.length + 1;

// What gh prints when a request got no response, or lost it part-way: its own
// message for a DNS failure, Go's `<Method> "<url>": <cause>`, or a body cut
// off while it was read.
const BROKEN_CONNECTION =
  /^(?:error connecting to |[A-Z][a-z]+ "https?:\/\/[^"]*": |unexpected EOF$|unexpected end of JSON input$|read tcp \S+: read: connection reset by peer$|http2: server sent GOAWAY and closed the connection)/mu;

/** Every HTTP status gh reported: `HTTP 502`, or GraphQL's `non-200 OK status code: 502`. */
function reportedStatuses(stderr) {
  return [
    ...stderr.matchAll(/\bHTTP (\d{3})\b|non-200 OK status code: (\d{3})\b/gu),
  ].map((match) => match[1] ?? match[2]);
}

/** Why a failed attempt is worth repeating, or null when it is gh's answer. */
function transientReason(stderr, releaseMustExist) {
  const statuses = reportedStatuses(stderr);
  if (statuses.length > 0) {
    // A 4xx is the answer even beside a 5xx.
    return statuses.every((status) => status.startsWith("5"))
      ? `HTTP ${statuses.join(", ")}`
      : null;
  }
  if (BROKEN_CONNECTION.test(stderr)) return "connection failure";
  if (releaseMustExist && /^release not found$/mu.test(stderr)) {
    return "release not found";
  }
  return null;
}

function main(argv) {
  const releaseMustExist = argv[0] === "--release-must-exist";
  const [command, ...args] = releaseMustExist ? argv.slice(1) : argv;
  if (command !== "gh" || args.length === 0) {
    throw new Error(
      "Usage: with-gh-retry.cjs [--release-must-exist] gh ARGUMENT...",
    );
  }
  for (let attempt = 1; ; attempt += 1) {
    const result = spawnSync("gh", args, {
      stdio: ["inherit", "pipe", "pipe"],
      maxBuffer: Infinity,
    });
    if (result.error) throw result.error;
    const stderr = result.stderr.toString();
    const reason =
      result.status === 0 ? null : transientReason(stderr, releaseMustExist);
    if (reason === null || attempt === ATTEMPTS) {
      process.stdout.write(result.stdout);
      process.stderr.write(stderr.replace(/https?:\/\/[^\s"]+/giu, "<url>"));
      // A signal leaves no exit status.
      return result.status ?? 1;
    }
    const wait = WAITS_SECONDS[attempt - 1];
    console.error(
      `gh ${args[0]} failed: ${reason} (attempt ${attempt} of ${ATTEMPTS}); next attempt in ${wait} s`,
    );
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait * 1000);
  }
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}

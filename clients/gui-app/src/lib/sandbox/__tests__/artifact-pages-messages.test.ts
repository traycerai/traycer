// @vitest-environment node
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

import {
  ARTIFACT_OBJECT_SPAN_BYTES,
  SANDBOX_CONTENT_SECURITY_POLICY,
} from "@traycer-clients/shared/platform/sandbox-artifacts";
import { readArtifactPagesMessage } from "@/lib/sandbox/artifact-pages/messages";
import { artifactContentPolicy } from "@/lib/sandbox/mcp-csp";
import { buildArtifactPages } from "../../../../vite/artifact-pages";

const READ = {
  kind: "read",
  id: "1",
  path: "a.js",
  offset: 0,
  length: ARTIFACT_OBJECT_SPAN_BYTES,
};
const BYTES = {
  kind: "bytes",
  id: "1",
  bytes: new Uint8Array(1),
  offset: 0,
  totalBytes: 1,
  mediaType: "text/plain",
  representationId: "a".repeat(64),
};

describe("readArtifactPagesMessage", () => {
  it.each([READ, BYTES, { kind: "need-port", mountId: "m1" }])(
    "reads a $kind that fits",
    (message) => {
      expect(readArtifactPagesMessage(message)).toBe(message);
    },
  );

  it.each([
    ["not an object", "read"],
    ["an unknown kind", { ...READ, kind: "write" }],
    ["a missing field", { kind: "read", id: "1", offset: 0, length: 1 }],
    ["a wrong type", { ...READ, path: 4 }],
    ["an empty id", { ...READ, id: "" }],
    ["an id that is too long", { ...READ, id: "1".repeat(65) }],
    ["a negative offset", { ...READ, offset: -1 }],
    ["a broken offset", { ...READ, offset: 1.5 }],
    ["a length of 0", { ...READ, length: 0 }],
    [
      "a length over the limit",
      { ...READ, length: ARTIFACT_OBJECT_SPAN_BYTES + 1 },
    ],
    ["a bad representation id", { ...BYTES, representationId: "nope" }],
    ["a mount id outside a-z0-9", { kind: "port", mountId: "M/1" }],
  ])("drops %s", (_name, message) => {
    expect(readArtifactPagesMessage(message)).toBeNull();
  });
});

interface FetchProbe {
  readonly request: Request;
  respondWith(answer: Promise<Response>): void;
}

/** The policy on an answer of the built worker, run as a browser would. */
async function workerAnswerPolicy(protocol: string): Promise<string | null> {
  const files = await buildArtifactPages({ appOrigin: "https://app.test" });
  const worker = files.find((file) => file.path.endsWith("/worker.js"));
  const origin = `${protocol}//artifact-one.test`;
  const listeners = new Map<string, (event: FetchProbe) => void>();
  runInNewContext(worker?.body ?? "", {
    self: {
      location: { origin, protocol, href: `${origin}/.traycer/v1/worker.js` },
      addEventListener: (type: string, listener: (event: FetchProbe) => void) =>
        listeners.set(type, listener),
    },
    URL,
    Headers,
    Response,
    TextEncoder,
  });
  const answers: Promise<Response>[] = [];
  // Outside every mount, so the worker answers with no app to ask.
  listeners.get("fetch")?.({
    request: new Request(`${origin}/w.js`),
    respondWith: (answer) => answers.push(answer),
  });
  const [response] = await Promise.all(answers);
  return response.headers.get("Content-Security-Policy");
}

describe("buildArtifactPages", () => {
  // A browser settles this per address, at the first page it loads there.
  it("asks for its own process on the starter page, which loads first", async () => {
    const files = await buildArtifactPages({ appOrigin: "https://app.test" });
    const starter = files.find((file) => file.path.endsWith("/starter.html"));

    expect(starter?.headers["Origin-Agent-Cluster"]).toBe("?1");
  });

  // A page's own worker follows the header of its script, not the page's meta.
  it.each([
    ["https:", null],
    ["http:", "http:"],
  ])(
    "puts the page policy on every answer over %s",
    async (protocol, source) => {
      expect(await workerAnswerPolicy(protocol)).toBe(
        `${SANDBOX_CONTENT_SECURITY_POLICY}; frame-ancestors https://app.test, ${artifactContentPolicy(source)}`,
      );
    },
  );

  it.each(["https://app.test/path", "https://app.test; script-src *"])(
    "refuses %s as the app's origin",
    async (appOrigin) => {
      await expect(buildArtifactPages({ appOrigin })).rejects.toThrow();
    },
  );
});

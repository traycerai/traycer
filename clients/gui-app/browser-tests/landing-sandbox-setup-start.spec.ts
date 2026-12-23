import { createHash } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { fixture } from "./support/fixtures.ts";

const HOST_A = "landing-start-host-a";
const HOST_B = "landing-start-host-b";
const VERSION_ID = "approved-version-17";
const BUILD_ID = "failed-build-23";
const FIX_NODE_ID = "setup-fix-log-node";
const TRAYCER_MODEL_SLUG = "traycer:landing-start-model";
const LOG_TEXT = "install step failed 🐙\nexpected toolchain version 4\n";
const MESSAGE = "The build of this environment's setup failed. Fix it.";

interface RpcCall {
  readonly hostId: string;
  readonly method: string;
  readonly params: unknown;
}

interface FixtureProbe {
  readonly sandboxCreates: readonly unknown[];
  readonly calls: readonly RpcCall[];
  readonly restoredDraft: {
    readonly id: string;
    readonly settings: unknown;
    readonly sandboxSetupFixFile:
      | {
          readonly environmentId: string;
          readonly versionId: string;
          readonly buildId: string;
          readonly nodeId: string;
        }
      | undefined;
  } | null;
  readonly currentHostId: string | null;
}

declare global {
  interface Window {
    __landingSandboxSetupStart?: {
      readonly snapshot: () => FixtureProbe;
    };
  }
}

async function probe(page: Page): Promise<FixtureProbe> {
  return page.evaluate(() => {
    const current = window.__landingSandboxSetupStart;
    if (current === undefined) throw new Error("Start fixture is not ready");
    return current.snapshot();
  });
}

function assertExactUpload(
  calls: readonly RpcCall[],
  beforeMethod: "epic.create" | "epic.createChat",
): void {
  const bytes = Buffer.from(
    `${JSON.stringify({ versionId: VERSION_ID, buildId: BUILD_ID, log: "end" })}\n\n${LOG_TEXT}`,
    "utf8",
  );
  const hash = createHash("sha256").update(bytes).digest("hex");
  const putIndex = calls.findIndex(
    (call) => call.hostId === HOST_B && call.method === "drafts.putBlob",
  );
  const firstTurnIndex = calls.findIndex(
    (call) => call.hostId === HOST_B && call.method === beforeMethod,
  );
  expect(putIndex).toBeGreaterThanOrEqual(0);
  expect(firstTurnIndex).toBeGreaterThan(putIndex);
  expect(calls[putIndex]?.params).toEqual({
    kind: "file",
    fileName: "build-log.txt",
    mediaType: "text/plain",
    sha256: hash,
    bytesBase64: bytes.toString("base64"),
  });
  const content = {
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: MESSAGE }] },
      {
        type: "paragraph",
        content: [
          {
            type: "fileAttachment",
            attrs: {
              id: FIX_NODE_ID,
              hash,
              fileName: "build-log.txt",
              mediaType: "text/plain",
              size: bytes.byteLength,
            },
          },
        ],
      },
    ],
  };
  const chat = { initialMessage: { content } };
  expect(calls[firstTurnIndex]?.params).toMatchObject(
    beforeMethod === "epic.create" ? { chat } : chat,
  );
}

test("a restored Start on host A uploads the exact setup log to receiving host B before its first turn", async ({
  page,
}) => {
  await page.goto(`${fixture("landing-sandbox-setup-start")}?mode=handoff`);
  await page.waitForFunction(
    () => window.__landingSandboxSetupStart !== undefined,
  );
  const restored = await probe(page);
  expect(restored.restoredDraft).toMatchObject({
    id: "restored-sandbox-setup-start",
    sandboxSetupFixFile: {
      environmentId: "setup-environment",
      versionId: VERSION_ID,
      buildId: BUILD_ID,
      nodeId: FIX_NODE_ID,
    },
  });
  const send = page.getByRole("button", { name: "Send" });
  await expect(send).toBeEnabled();
  await send.click();
  await page.waitForFunction(
    () =>
      window.__landingSandboxSetupStart
        ?.snapshot()
        .calls.some(
          (call) =>
            call.hostId === "landing-start-host-b" &&
            call.method === "epic.createChat",
        ) === true,
  );

  const current = await probe(page);
  expect(current.sandboxCreates).toHaveLength(1);
  const taskCreate = current.calls.find(
    (call) => call.hostId === HOST_A && call.method === "epic.create",
  );
  expect(taskCreate?.params).toMatchObject({ chat: null });
  expect(
    current.calls.some(
      (call) => call.hostId === HOST_A && call.method === "epic.createChat",
    ),
  ).toBe(false);
  assertExactUpload(current.calls, "epic.createChat");
});

test("a restored Start with no current host intercepts then resubmits on B after the exact setup log upload", async ({
  page,
}) => {
  await page.goto(`${fixture("landing-sandbox-setup-start")}?mode=resubmit`);
  await page.waitForFunction(
    () => window.__landingSandboxSetupStart !== undefined,
  );
  const send = page.getByRole("button", { name: "Send" });
  await expect(
    page.getByRole("button", { name: /Landing fixture model/ }),
  ).toBeVisible();
  const restored = await probe(page);
  expect(restored.restoredDraft).toMatchObject({
    id: "restored-sandbox-setup-start",
    settings: {
      harnessId: "traycer",
      model: TRAYCER_MODEL_SLUG,
    },
    sandboxSetupFixFile: {
      environmentId: "setup-environment",
      versionId: VERSION_ID,
      buildId: BUILD_ID,
      nodeId: FIX_NODE_ID,
    },
  });
  expect(restored.currentHostId).toBeNull();
  await expect(send).toBeEnabled();
  await send.click();
  await expect
    .poll(
      async () => {
        const { calls } = await probe(page);
        return calls
          .filter(({ hostId }) => hostId === HOST_B)
          .map(({ method }) => method);
      },
      { timeout: 30_000 },
    )
    .toContain("epic.create");

  const current = await probe(page);
  expect(current.sandboxCreates).toHaveLength(1);
  expect(
    current.calls.some(
      (call) => call.hostId === HOST_A && call.method === "epic.create",
    ),
  ).toBe(false);
  assertExactUpload(current.calls, "epic.create");
});

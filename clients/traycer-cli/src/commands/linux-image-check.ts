import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as wait } from "node:timers/promises";
import { z } from "zod";
import {
  createStagingLinuxCandidateViaHttp,
  destroySandboxViaHttp,
  fetchSandboxCatalogueViaHttp,
  fetchSandboxCostViaHttp,
  fetchSandboxViaHttp,
  listSandboxesViaHttp,
} from "@traycer-clients/shared/host-client/sandbox-control";
import {
  SANDBOX_REFUSAL_CODE_PROVIDER_FAILED,
  type SandboxCreateRequest,
  type SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import { config } from "../config";
import { resolveHostAuth } from "../internal/host-auth";
import { cliIapProxyToken } from "../internal/iap-proxy-token";
import {
  checkedTaskBearer,
  readTaskCloud,
  readTaskHosts,
  type TaskCloud,
} from "../internal/task-placement";
import { CLI_ERROR_CODES, CliError } from "../runner/errors";
import type { CommandFn } from "../runner/runner";
import { writeStderr } from "../runner/std-write";
import { readHiddenLine } from "./host-join-token";

const MINUTE = 60_000;
const SHAPE = {
  os: "linux",
  cpus: 2,
  memoryMb: 4096,
  diskMb: 51200,
  region: "us-west1",
} as const;
const FILES = ["manifest.json", "metafile", "rootfs", "rootfs.header"] as const;
const purpose = "sandbox-candidate-create-v1";
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const options = z.object({
  task: z.string().uuid(),
  receipt: z.string().min(1),
  receiptSha256: digest,
});
const receiptSchema = z.object({
  hostVersion: z.string().regex(/^\d+\.\d+\.\d+-staging\.\d+\.g[0-9a-f]{7}$/),
  server: z.string().regex(/^[a-f0-9]{40}$/),
  buildId: z.string().uuid(),
  files: z.record(z.string(), z.object({ sha256: digest })),
});
const approvalSchema = z.object({
  purpose: z.literal(purpose),
  provider: z.literal("firecracker"),
  buildId: z.string().uuid(),
  requestId: z.string().uuid(),
  binding: digest,
  objects: z.record(
    z.string(),
    z.object({
      digest,
      generation: z.string().regex(/^[1-9][0-9]{0,19}$/),
    }),
  ),
  issuedAt: z.number().int().positive(),
  sourceCreatedAt: z.number().int().positive(),
  expiresAt: z.number().int().positive(),
  destroyAt: z.number().int().positive(),
});

class CheckFailed extends Error {}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new CheckFailed(message);
}

// Only compare the selection here. The staging server authenticates both
// signatures and checks its own database clock before it admits this create.
function checkSelection(
  proof: string,
  receipt: z.infer<typeof receiptSchema>,
  binding: string,
  requestId: string,
) {
  const parts = proof.split(".");
  const invalid =
    "Approval does not match this check or has expired. No create sent.";
  check(
    parts.length === 3 &&
      parts.every(
        (part) => Buffer.from(part, "base64url").toString("base64url") === part,
      ) &&
      parts[0].length <= 1960 &&
      parts[1].length === 86 &&
      parts[2].length === 4412,
    invalid,
  );
  const claim = approvalSchema.parse(
    JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8")),
  );
  const now = Date.now();
  check(
    claim.buildId === receipt.buildId &&
      claim.requestId === requestId &&
      claim.binding === binding &&
      Object.keys(claim.objects).length === FILES.length &&
      FILES.every(
        (file) => claim.objects[file]?.digest === receipt.files[file].sha256,
      ) &&
      claim.sourceCreatedAt <= claim.issuedAt &&
      claim.issuedAt <= now &&
      claim.expiresAt > now + MINUTE &&
      claim.expiresAt <= claim.issuedAt + 30 * MINUTE &&
      claim.destroyAt >= now + 30 * MINUTE &&
      claim.destroyAt <= claim.issuedAt + 360 * MINUTE &&
      claim.destroyAt <= claim.sourceCreatedAt + 6 * 24 * 60 * MINUTE,
    invalid,
  );
}

async function access(cloud: TaskCloud): Promise<[string, string, string]> {
  const proxy = await cliIapProxyToken();
  check(proxy, "A signed staging CLI with staging access is required.");
  return [config.serverBaseUrl, await checkedTaskBearer(cloud), proxy];
}

async function list(cloud: TaskCloud) {
  const result = await listSandboxesViaHttp(
    ...(await access(cloud)),
    "cli-image:user-action",
  );
  check(result.kind === "ok", "Could not verify the staging sandbox list.");
  return result.response.sandboxes;
}

async function preflight(cloud: TaskCloud, request: SandboxCreateRequest) {
  const result = await fetchSandboxCatalogueViaHttp(...(await access(cloud)), {
    ...SHAPE,
    environmentId: request.environmentId,
  });
  check(result.kind === "ok", "Staging catalogue unavailable.");
  const linux = result.catalogue.providers.find(
    (p) => p.provider === "firecracker",
  );
  const price = linux?.regions
    .find((r) => r.id === SHAPE.region)
    ?.shapePrices?.find(
      (p) =>
        p.cpus === SHAPE.cpus &&
        p.memoryMb === SHAPE.memoryMb &&
        p.diskMb === SHAPE.diskMb,
    )?.priceMcPerHour.offer;
  check(
    linux?.creatable &&
      linux.os.includes("linux") &&
      price?.startAwakeMc === 135 &&
      price.ceilingAwakeMc === 1444,
    "Staging Linux availability or price changed.",
  );
  const before = await list(cloud);
  check(
    !before.some(
      (row) =>
        row.createdByTaskId === request.createdByTaskId ||
        row.displayName === request.displayName,
    ),
    "Use a dedicated staging task with no sandbox.",
  );
  return new Set(before.map((row) => row.id));
}

function belongs(
  row: SandboxSummary,
  request: SandboxCreateRequest,
  prior: Set<string>,
) {
  return (
    !prior.has(row.id) &&
    row.displayName === request.displayName &&
    row.environmentId === request.environmentId &&
    row.createdByTaskId === request.createdByTaskId &&
    row.kind === "agent" &&
    row.provider === "firecracker" &&
    row.os === SHAPE.os &&
    row.region === SHAPE.region &&
    row.hostId.length > 0
  );
}

interface Allocation {
  readonly sandboxId: string;
  readonly hostId: string;
  readonly createdAt: number | null;
}

// Only retry reads. In particular, losing a response never authorizes
// resending Create or looking up a deletion target by its display name.
async function observe<T extends { kind: string; status?: number }>(
  read: () => Promise<T>,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await read();
      if (
        attempt >= 2 ||
        (response.kind !== "network-error" &&
          !(response.kind === "refused" && (response.status ?? 0) >= 500))
      )
        return response;
    } catch (error) {
      if (
        attempt >= 2 ||
        !(error instanceof CliError) ||
        error.code !== CLI_ERROR_CODES.AUTH_NETWORK
      )
        throw error;
    }
    await wait(2000);
  }
}

async function exercise(
  cloud: TaskCloud,
  request: SandboxCreateRequest,
  version: string,
  proof: string,
  prior: Set<string>,
  validate: () => void,
) {
  const start = performance.now();
  const elapsed = () => performance.now() - start;
  const cancellation = new AbortController();
  const stop = () => {
    if (!cancellation.signal.aborted) {
      cancellation.abort();
      writeStderr(
        "Stopping. Keep this terminal open for cleanup. An outstanding create can take up to 370 seconds.\n",
      );
    }
  };
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  const read = async (allocation: Allocation) => {
    const current = await observe(async () =>
      fetchSandboxViaHttp(...(await access(cloud)), allocation.sandboxId),
    );
    check(
      current.kind === "ok" &&
        current.sandbox.id === allocation.sandboxId &&
        current.sandbox.hostId === allocation.hostId &&
        (allocation.createdAt === null ||
          current.sandbox.createdAt === allocation.createdAt) &&
        belongs(current.sandbox, request, prior),
      "Guest identity not confirmed.",
    );
    return current.sandbox;
  };
  const cleanup = async (allocation: Allocation) => {
    const row = await read(allocation);
    if (row.state !== "destroyed" && row.state !== "destroying") {
      writeStderr("Removing this test guest only.\n");
      const removal = await destroySandboxViaHttp(
        ...(await access(cloud)),
        row.id,
        false,
      );
      check(
        removal.kind === "ok" || removal.kind === "network-error",
        "Removal refused.",
      );
      if (removal.kind === "network-error")
        writeStderr(
          "Removal unconfirmed. Check the guest immediately. Reading back without a second delete.\n",
        );
    }
    const identity = { ...allocation, createdAt: row.createdAt };
    while (elapsed() < 22 * MINUTE) {
      if ((await read(identity)).state === "destroyed") {
        const active = await observe(async () =>
          listSandboxesViaHttp(
            ...(await access(cloud)),
            "cli-image:user-action",
          ),
        );
        check(
          active.kind === "ok" &&
            !active.response.sandboxes.some(
              (item) => item.id === row.id || belongs(item, request, prior),
            ),
          "Guest still listed.",
        );
        writeStderr("Destruction confirmed. Checking recorded charges.\n");
        while (elapsed() < 26 * MINUTE) {
          const bill = await observe(async () =>
            fetchSandboxCostViaHttp(...(await access(cloud)), row.id, null),
          );
          check(
            bill.kind === "ok" &&
              bill.cost.sandboxId === row.id &&
              bill.cost.charged.sinceCreatedAt === row.createdAt,
            "Billing record missing.",
          );
          if (
            bill.cost.state === "destroyed" &&
            bill.cost.pendingMillicredits === 0 &&
            bill.cost.charged.computeMillicredits > 0
          ) {
            const amount =
              bill.cost.charged.computeMillicredits +
              bill.cost.charged.storageMillicredits;
            writeStderr(
              "Recorded charge " +
                amount +
                " millicredits. Confirm final settlement separately in Usage.\n",
            );
            return;
          }
          await wait(10_000);
        }
        break;
      }
      await wait(5000);
    }
    throw new CheckFailed("Incomplete readback.");
  };
  let allocation: Allocation | null = null;
  for (const signal of signals) process.on(signal, stop);
  try {
    const auth = await access(cloud);
    validate();
    check(!cancellation.signal.aborted, "Cancelled before creation.");
    writeStderr(
      "Sending one request for " +
        request.displayName +
        ". If interrupted check staging immediately. Keep the session under 30 minutes.\n",
    );
    const answer = await createStagingLinuxCandidateViaHttp(
      ...auth,
      request,
      proof,
    );
    if (answer.kind === "replayed")
      throw new CheckFailed(
        "Existing request. No new boot confirmed or guest removed.",
      );
    if (answer.kind !== "ok") {
      if (
        answer.kind === "refused" &&
        answer.code === SANDBOX_REFUSAL_CODE_PROVIDER_FAILED &&
        answer.status === 502 &&
        answer.createdSandbox
      ) {
        allocation = { ...answer.createdSandbox, createdAt: null };
      }
      // A failed response view can give both a newly created guest and
      // a replay the same 409. An ID identifies a row, not ownership.
      if (
        answer.kind === "network-error" ||
        (answer.kind === "refused" &&
          (answer.status === 409 || (answer.status >= 500 && !allocation)))
      ) {
        const id = answer.createdSandbox?.sandboxId;
        const reference =
          id && /^[A-Za-z0-9_-]{1,36}$/.test(id) ? " (guest " + id + ")" : "";
        throw new CheckFailed(
          "Create response uncertain. Check " +
            request.displayName +
            reference +
            " in staging and Usage immediately. No automatic deletion without confirmed ownership. Do not retry.",
        );
      }
      throw new CheckFailed("Staging refused the create. Do not retry.");
    }
    const { sandbox: row, sandboxId, hostId } = answer.accepted;
    check(
      row.id === sandboxId &&
        row.hostId === hostId &&
        belongs(row, request, prior),
      "Unexpected create response. Reconcile " +
        request.displayName +
        " immediately. Do not retry.",
    );
    allocation = { sandboxId, hostId, createdAt: row.createdAt };
    // An ordinary personal create clears burst. Clean up the authoritative
    // new allocation even if the candidate header was lost on the way.
    check(row.burst, "Candidate selection not confirmed.");
    writeStderr("Checking first boot. Ctrl-C requests early cleanup.\n");
    while (!cancellation.signal.aborted && elapsed() < 12 * MINUTE) {
      const fresh = await read(allocation);
      check(
        fresh.burst &&
          ![
            "failed",
            "destroyed",
            "destroying",
            "stopped",
            "suspended",
          ].includes(fresh.state),
        "Boot failed.",
      );
      if (
        fresh.state === "awake" &&
        fresh.phase === "ready" &&
        fresh.guestConfigured
      ) {
        const matches = (await list(cloud)).filter((item) =>
          belongs(item, request, prior),
        );
        check(
          matches.length === 1 &&
            matches[0].id === row.id &&
            matches[0].hostId === row.hostId,
          "Active guest list changed.",
        );
        const match = (await readTaskHosts(cloud)).lookup(row.hostId);
        check(
          match.kind !== "withheld" || match.reason !== "duplicate",
          "Ambiguous running host.",
        );
        const host = match.kind === "present" ? match.row : null;
        if (host && host.status.appVersion !== null) {
          check(
            host.kind === "sandbox" && host.status.appVersion === version,
            "Wrong running host version.",
          );
          if (
            host.status.connectivity === "connectable" &&
            !cancellation.signal.aborted &&
            elapsed() < 12 * MINUTE
          ) {
            const signal = AbortSignal.any([
              cancellation.signal,
              AbortSignal.timeout(3 * MINUTE),
            ]);
            const answer = await readHiddenLine(
              process.stdin,
              process.stderr,
              "check-linux-image",
              "Host " +
                version +
                " is listed. Verify access now and type OPEN within three minutes (hidden): ",
              4,
              signal,
            ).catch(() => "");
            check(
              answer === "OPEN" && !signal.aborted,
              "Access confirmation missing.",
            );
            return;
          }
        }
      }
      await wait(4000);
    }
    throw new CheckFailed("First boot interrupted or timed out.");
  } finally {
    try {
      if (allocation) {
        const { sandboxId } = allocation;
        check(
          /^[A-Za-z0-9_-]{1,36}$/.test(sandboxId) && !prior.has(sandboxId),
          "Unconfirmed allocation. Check " +
            request.displayName +
            " immediately.",
        );
        writeStderr(
          "Check guest " +
            sandboxId +
            " in staging if cleanup is interrupted.\n",
        );
        await cleanup(allocation).catch(() => {
          throw new CheckFailed(
            "Removal or billing unconfirmed. Check guest " +
              sandboxId +
              " in staging and Usage immediately. Do not create again.",
          );
        });
      }
    } finally {
      for (const signal of signals) process.off(signal, stop);
    }
  }
}
export function buildLinuxImageCheck(input: unknown): CommandFn {
  return async ({ runtime }) => {
    try {
      check(
        config.environment === "staging" &&
          config.serverBaseUrl === "https://server.dev.traycer.ai" &&
          config.authnBaseUrl === "https://authn.dev.traycer.ai" &&
          !runtime.nonInteractive &&
          !runtime.quiet &&
          !runtime.json &&
          process.stdin.isTTY &&
          process.stderr.isTTY,
        "Use the staging CLI in an interactive terminal.",
      );
      const { task, receipt: path, receiptSha256 } = options.parse(input);
      const data = await readFile(path);
      check(
        createHash("sha256").update(data).digest("hex") === receiptSha256,
        "Receipt changed. Use the approved digest.",
      );
      const receipt = receiptSchema.parse(JSON.parse(data.toString("utf8")));
      const version = receipt.hostVersion;
      check(
        version.endsWith(".g" + receipt.server.slice(0, 7)) &&
          FILES.every((file) => receipt.files[file]),
        "The upload receipt does not match the requested host version.",
      );
      const auth = await resolveHostAuth("required");
      check(
        auth && auth.authnBaseUrl === config.authnBaseUrl,
        "Sign in to staging first.",
      );
      const cloud = await readTaskCloud(auth);
      const environmentId = cloud.user.environments.personal;
      check(
        cloud.user.actingAs === null &&
          environmentId &&
          cloud.authnBaseUrl === config.authnBaseUrl,
        "A personal staging sign-in is required.",
      );
      const requestId = randomUUID();
      const request: SandboxCreateRequest = {
        ...SHAPE,
        displayName: "Linux check " + requestId,
        environmentId,
        clientRequestId: requestId,
        burst: true,
        createdByTaskId: task,
        idleMinutes: null,
        destroyAfterRestingMinutes: null,
        createdByAgentId: null,
        createdByHostId: null,
      };
      await preflight(cloud, request);
      const binding = createHash("sha256")
        .update(
          JSON.stringify([
            purpose,
            requestId,
            cloud.user.user.id,
            environmentId,
            task,
          ]),
        )
        .digest("hex");
      writeStderr(
        "Personal staging. Build " +
          receipt.buildId +
          " for " +
          version +
          "\nTask " +
          task +
          "\nReceipt SHA-256 " +
          receiptSha256 +
          "\nRequest ID " +
          requestId +
          "\n",
      );
      const proof = await readHiddenLine(
        process.stdin,
        process.stderr,
        "check-linux-image",
        "Paste the protected workflow approval for this request (hidden): ",
        6460,
        null,
      );
      const validate = () => checkSelection(proof, receipt, binding, requestId);
      validate();
      const confirm = await readHiddenLine(
        process.stdin,
        process.stderr,
        "check-linux-image",
        "One paid guest, 135 to 1,444 millicredits/hour, automatic removal. Confirm this empty task by typing CREATE " +
          task.slice(-6) +
          " (hidden): ",
        13,
        null,
      );
      check(
        confirm === "CREATE " + task.slice(-6),
        "Cancelled before creation.",
      );
      const prior = await preflight(cloud, request);
      await exercise(cloud, request, version, proof, prior, validate);
      return {
        data: null,
        human:
          "Staging Linux boot and removal verified. Final billing needs independent confirmation.",
        exitCode: 0,
      };
    } catch (error) {
      // Never let a parser, transport or server error reflect the approval.
      return {
        data: null,
        human:
          error instanceof CheckFailed
            ? error.message
            : "Staging check stopped. Check the receipt, approval and sign-in. Do not repeat a submitted create.",
        exitCode: 1,
      };
    }
  };
}

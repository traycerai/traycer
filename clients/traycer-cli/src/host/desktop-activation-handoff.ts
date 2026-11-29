import { hostStatusSupportsIdleActivation } from "@traycer/protocol/framework/host-update-idle-capability";
import { resolveHostAuth } from "../internal/host-auth";
import {
  callHostRpcAtResolvedEndpoint,
  PLAIN_DISPATCH,
  resolveEndpoint,
} from "../internal/host-rpc";
import { DesktopActivationHostChangedError, runHostUpdate } from "./update-run";
import { readHostPidMetadata } from "./pid-metadata";
import type { Environment } from "../runner/environment";
import { CLI_ERROR_CODES, CliError } from "../runner/errors";
import type { CommandContext } from "../runner/runner";
import { assertHostNotBusy } from "./busy-check";

async function localHostTakesActivation(
  environment: Environment,
): Promise<(() => Promise<boolean>) | null> {
  try {
    const auth = await resolveHostAuth("optional");
    if (auth === null) return null;
    const initial = await readHostPidMetadata(environment);
    if (initial === null) return null;
    const endpoint = await resolveEndpoint();
    if (
      initial.hostId !== endpoint.hostId ||
      initial.websocketUrl !== endpoint.websocketUrl
    )
      return null;
    const status = await callHostRpcAtResolvedEndpoint(
      "host.status",
      {},
      endpoint,
      auth,
      { ...PLAIN_DISPATCH, failFast: true, responseTimeoutMs: 5_000 },
    );
    if (
      !hostStatusSupportsIdleActivation(status) ||
      status.updatesExternallyManaged === true
    )
      return null;
    const stillCurrent = async (): Promise<boolean> => {
      const current = await readHostPidMetadata(environment);
      return (
        current !== null &&
        current.pid === initial.pid &&
        current.startedAt === initial.startedAt &&
        current.hostId === initial.hostId &&
        current.websocketUrl === initial.websocketUrl
      );
    };
    return (await stillCurrent()) ? stillCurrent : null;
  } catch {
    return null;
  }
}

export type DesktopActivationHandoffOutcome =
  | "unsupported"
  | "armed"
  | "nothing-to-do"
  | "activated";

export async function submitDesktopActivationHandoff(
  ctx: CommandContext,
  version: string,
  installGeneration: string,
  onlyWhenBusy: boolean,
): Promise<DesktopActivationHandoffOutcome> {
  if (onlyWhenBusy) {
    try {
      await assertHostNotBusy(ctx.runtime.environment);
      return "nothing-to-do";
    } catch (err) {
      if (!(err instanceof CliError) || err.code !== CLI_ERROR_CODES.HOST_BUSY)
        throw err;
    }
  }
  const stillCurrent =
    process.platform === "darwin"
      ? await localHostTakesActivation(ctx.runtime.environment)
      : null;
  if (stillCurrent === null) {
    return "unsupported";
  }
  try {
    const result = await runHostUpdate(
      {
        environment: ctx.runtime.environment,
        logger: ctx.runtime.logger,
        onProgress: (info) => ctx.progress(info),
        onUpdateLockWait: (notice) => ctx.output.humanRequired(notice),
        lockWaitMs: null,
        versionRequest: version,
        desktopActivation: { installGeneration, hostCurrent: stillCurrent },
        allowDowngrade: false,
        force: false,
        acceptStoreFormatLoss: false,
        ackNonce: null,
        intent: null,
        expectAttempt: null,
        expectGeneration: null,
        expectSequence: null,
        registryClient: null,
        verifyBudgetMs: null,
        verifyPollIntervalMs: null,
      },
      {},
    );
    if (result.releasedReason === "activation-already-parked") return "armed";
    return result.legacy.serviceLifecycle.postSwapAction === "none"
      ? "nothing-to-do"
      : "activated";
  } catch (err) {
    if (err instanceof DesktopActivationHostChangedError) {
      return "unsupported";
    }
    if (err instanceof CliError && err.code === CLI_ERROR_CODES.HOST_BUSY) {
      return "armed";
    }
    throw err;
  }
}

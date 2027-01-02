import type { AccountContext } from "@traycer/protocol/common/schemas";
import type { SandboxCreateRequest } from "@traycer/protocol/host/sandbox-control";
import type { StageShape } from "./sandbox-stage-shape";

/** `account` pays for a sandbox of the caller's own; `undefined` names nobody. */
export function stagedSandboxCreateRequest(
  shape: StageShape,
  displayName: string,
  environmentId: string | null,
  taskId: string | null,
  clientRequestId: string,
  account: AccountContext | undefined,
): SandboxCreateRequest {
  return {
    os: shape.os,
    cpus: shape.cpus,
    memoryMb: shape.memoryMb,
    diskMb: shape.diskMb,
    region: shape.region,
    displayName,
    idleMinutes: shape.idleMinutes,
    ...(shape.os === "linux" && shape.keepProgramsMinutes !== undefined
      ? { keepProgramsMinutes: shape.keepProgramsMinutes }
      : {}),
    burst: false,
    createdByHostId: null,
    createdByAgentId: null,
    environmentId,
    // Zero is never; null would ask for the account default.
    destroyAfterRestingMinutes: shape.destroyAfterRestingMinutes ?? 0,
    createdByTaskId: taskId,
    clientRequestId,
    ...(account === undefined ? {} : { accountContext: account }),
  };
}

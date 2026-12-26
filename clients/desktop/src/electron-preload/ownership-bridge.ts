import { invokeRunnerHost } from "./runner-host-invoke";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
} from "../ipc-contracts/ipc-channels";
import type {
  OwnershipClaimResult,
  OwnershipEntry,
  OwnershipReleaseResult,
} from "../ipc-contracts/window-types";
import { subscribe, type Disposable, type Listener } from "./subscribe";

export interface OwnershipBridgeSurface {
  snapshot(
    admission: number | undefined,
  ): Promise<readonly OwnershipEntry[] | null>;
  claim(
    tabId: string,
    epicId: string,
    admission: number | undefined,
  ): Promise<OwnershipClaimResult>;
  release(
    tabId: string,
    admission: number | undefined,
  ): Promise<OwnershipReleaseResult>;
  onChange(handler: Listener<readonly OwnershipEntry[]>): Disposable;
}

export function buildOwnershipBridge(): OwnershipBridgeSurface {
  return {
    snapshot: (...args: unknown[]): Promise<readonly OwnershipEntry[] | null> =>
      invokeRunnerHost(RunnerHostInvoke.ownershipSnapshot, ...args),
    claim: (...args: unknown[]): Promise<OwnershipClaimResult> =>
      invokeRunnerHost(RunnerHostInvoke.ownershipClaim, ...args),
    release: (...args: unknown[]): Promise<OwnershipReleaseResult> =>
      invokeRunnerHost(RunnerHostInvoke.ownershipRelease, ...args),
    onChange: (handler) =>
      subscribe<readonly OwnershipEntry[]>(
        RunnerHostEvent.ownershipChange,
        handler,
      ),
  };
}

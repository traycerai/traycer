import { invokeRunnerHost } from "./runner-host-invoke";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
} from "../ipc-contracts/ipc-channels";
import type {
  OwnershipClaimResult,
  OwnershipEntry,
} from "../ipc-contracts/window-types";
import { subscribe, type Disposable, type Listener } from "./subscribe";

export interface OwnershipBridgeSurface {
  snapshot(): Promise<readonly OwnershipEntry[]>;
  claim(tabId: string, epicId: string): Promise<OwnershipClaimResult>;
  claim(
    tabId: string,
    epicId: string,
    admission: number | undefined,
  ): Promise<OwnershipClaimResult>;
  release(tabId: string): Promise<void>;
  release(tabId: string, admission: number | undefined): Promise<void>;
  onChange(handler: Listener<readonly OwnershipEntry[]>): Disposable;
}

export function buildOwnershipBridge(): OwnershipBridgeSurface {
  return {
    snapshot: () =>
      invokeRunnerHost(RunnerHostInvoke.ownershipSnapshot) as Promise<
        readonly OwnershipEntry[]
      >,
    claim: (...args: unknown[]): Promise<OwnershipClaimResult> =>
      invokeRunnerHost(RunnerHostInvoke.ownershipClaim, ...args),
    release: (...args: unknown[]): Promise<void> =>
      invokeRunnerHost(RunnerHostInvoke.ownershipRelease, ...args),
    onChange: (handler) =>
      subscribe<readonly OwnershipEntry[]>(
        RunnerHostEvent.ownershipChange,
        handler,
      ),
  };
}

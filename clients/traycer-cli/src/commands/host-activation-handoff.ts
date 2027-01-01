import type { HostUpdateAttemptIdentity } from "@traycer-clients/shared/host-update";
import { deferDesktopActivation } from "../host/update-run";
import { submitDesktopActivationHandoff } from "../host/desktop-activation-handoff";
import type { CommandFn } from "../runner/runner";

export function buildHostActivationHandoffCommand(
  version: string,
  installGeneration: string,
  requireCooperativeStop: boolean,
): CommandFn {
  return async (ctx) => {
    const result = await submitDesktopActivationHandoff(
      ctx,
      version,
      installGeneration,
      requireCooperativeStop,
    );
    return {
      data:
        result.outcome === "nothing-to-do"
          ? { outcome: result.outcome }
          : result,
      human: null,
      exitCode: 0,
    };
  };
}

export function buildHostActivationDeferCommand(
  expected: HostUpdateAttemptIdentity,
  installGeneration: string,
  mode: "activate" | "automatic-apply",
): CommandFn {
  return async (ctx) => {
    const outcome = await deferDesktopActivation(
      ctx.runtime.environment,
      expected,
      installGeneration,
      mode,
    );
    return { data: { outcome }, human: null, exitCode: 0 };
  };
}

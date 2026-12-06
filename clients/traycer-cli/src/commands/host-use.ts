import { TeamGivePending, useInstalledHostTeam } from "../host/install-auth";
import type { EnvironmentHostBinding } from "@traycer/protocol/host/environment/contracts";
import type { CommandFn } from "../runner/runner";

export function buildHostUseCommand(team: string): CommandFn {
  return async (ctx) => {
    let binding: EnvironmentHostBinding;
    try {
      binding = await useInstalledHostTeam(team, ctx.progress);
    } catch (error) {
      if (!(error instanceof TeamGivePending)) throw error;
      return {
        data: { binding: null, recoveryPending: true },
        human: `This computer belongs to ${error.label}.\n${error.message}`,
        exitCode: 0,
      };
    }
    return {
      data: { binding },
      human: `This computer belongs to ${binding.environment.label}.`,
      exitCode: 0,
    };
  };
}

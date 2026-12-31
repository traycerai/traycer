// The supervisor's own entry: what `traycer host start` loads when a service
// definition or Traycer Desktop starts it (`scripts/cli-sea-main.cjs` decides).
// It runs for as long as the host does and holds its program text the whole
// time, so it registers this one command and nothing else.
//
// The first two imports are the ones `index.ts` starts with, for the reasons
// given there.
import "@traycer-clients/shared/platform/install-socket-tos-guard";
import "./net/install-env-proxy";
import "./store/windows-cli-entry-image";
import { Command } from "commander";
import { applyRunnerErrorRouting, runCliEntry } from "./cli-entry";
import { resolveCliVersion } from "./cli-version";
import { registerHostStartCommand } from "./commands/host-start-registration";
import { addRunnerFlags } from "./runner/commander-flags";
import { readonlyEnv } from "./runner/runtime";
import { installStdioErrorGuards } from "./runner/std-write";

installStdioErrorGuards();
const program = new Command()
  .name("traycer")
  .version(resolveCliVersion(readonlyEnv()));
addRunnerFlags(program);
registerHostStartCommand(program.command("host"), "supervisor");
applyRunnerErrorRouting(program);
void runCliEntry({
  program,
  refuseBeforeAdmission: null,
  readBlockedDoctorStatus: null,
  skipSlotRefresh: false,
});

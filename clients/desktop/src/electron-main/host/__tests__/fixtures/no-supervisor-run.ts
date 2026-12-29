import type { HostControllerSupervisorRun } from "../../host-controller";
import type { SupervisorRunRead } from "../../host-lifecycle-policy";

const NOT_RUNNING: SupervisorRunRead = {
  state: "not-running",
  supervisorPid: null,
  admittedAs: null,
  cliVersion: null,
};

/** A supervisor-run port whose every read finds no supervisor running. */
export const NO_SUPERVISOR_RUN: HostControllerSupervisorRun = {
  supervisorProvenGone: async () => true,
  readSupervisorRun: async () => NOT_RUNNING,
  readSupervisorRunProvingAbsence: async () => NOT_RUNNING,
};

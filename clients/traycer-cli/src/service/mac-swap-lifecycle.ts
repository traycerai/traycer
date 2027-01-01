import type { MacSwapAdmission } from "../host/mac-swap-admission";
import type { HostStartAdoptionPublisher } from "../host/host-start-adoption";
import { NO_INSTALL_PHASE_HOOKS } from "../installer/install";
import type { Environment } from "../runner/environment";
import {
  createServiceInstallLifecycle,
  type CreateServiceInstallLifecycleOptions,
  type ServiceInstallLifecycleHandle,
  type ServiceInstallLifecycleState,
} from "./install-lifecycle";

/**
 * The swap of an install the app asks for on a Mac. A host that runs from the
 * folder loads workers from it by path, so an idle host is stopped first and
 * a busy one refuses the swap. Otherwise only the files change, and the app
 * starts the host itself.
 */
export function createMacSwapLifecycle(options: {
  readonly environment: Environment;
  readonly command: CreateServiceInstallLifecycleOptions["command"];
  readonly stagedUpdate: boolean;
  readonly admission: MacSwapAdmission;
  readonly onWillStopHost: (() => void) | null;
}): ServiceInstallLifecycleHandle {
  let verifyMutationCapability = async (): Promise<void> => {};
  let publishHostStartAdoption: HostStartAdoptionPublisher = async () => {};
  let restart: ServiceInstallLifecycleHandle | null = null;
  const filesOnly: ServiceInstallLifecycleState = {
    priorState: "externally-managed",
    stoppedBeforeSwap: false,
    postSwapAction: "none",
    postSwapError: null,
    postSwapWarning: null,
  };
  return {
    get state() {
      return restart?.state ?? filesOnly;
    },
    lifecycle: {
      bytesOnly: true,
      macRestartAroundSwap: true,
      swapLockRecovery: null,
      setMutationVerifier: (verify) => {
        verifyMutationCapability = verify;
      },
      setHostStartAdoptionPublisher: (publish) => {
        publishHostStartAdoption = publish;
      },
      beforeSwap: async () => {
        const host = await options.admission.admit();
        if (typeof host === "string") {
          filesOnly.macSwapAction = host;
          return;
        }
        restart = createServiceInstallLifecycle({
          environment: options.environment,
          command: options.command,
          bootstrap: null,
          force: false,
          stagedUpdate: options.stagedUpdate,
          shutdown: {
            shutdownMode: "require-cooperative",
            expectedShutdownHost: host,
            restartForUpdate: true,
          },
          reportPostSwapDeferralInResult: true,
          onWillStopHost: options.onWillStopHost,
          hooks: NO_INSTALL_PHASE_HOOKS,
        });
        restart.lifecycle.setMutationVerifier?.(verifyMutationCapability);
        restart.lifecycle.setHostStartAdoptionPublisher?.(
          publishHostStartAdoption,
        );
        await restart.lifecycle.beforeSwap();
      },
      beforeSwapCommit: NO_INSTALL_PHASE_HOOKS.beforeSwapCommit,
      afterSwap: async () => {
        if (!restart) return;
        await restart.lifecycle.afterSwap();
        if (
          restart.state.stoppedBeforeSwap &&
          restart.state.postSwapError !== null
        )
          restart.state.macSwapAction = "start-installed";
      },
      restartAfterAbortedSwap: async () =>
        restart?.lifecycle.restartAfterAbortedSwap(),
    },
  };
}

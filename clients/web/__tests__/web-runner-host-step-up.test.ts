import { beforeEach } from "vitest";
import { installWebLocks } from "@traycer-clients/shared/auth/web-session/__tests__/web-page";
import { describeHeldStepUpContract } from "@traycer-clients/shared/test-fixtures/held-step-up-contract";
import {
  describeStepUpSpendContract,
  tokenStoreStepUpShell,
} from "@traycer-clients/shared/test-fixtures/step-up-spend-contract";
import { WebRunnerHost } from "../src/web-runner-host";
import { WEB_RUNNER_HOST_OPTIONS } from "./web-runner-host-options";

beforeEach(() => {
  installWebLocks();
  localStorage.clear();
  sessionStorage.clear();
});

describeHeldStepUpContract<WebRunnerHost>({
  name: "WebRunnerHost",
  createHost: () => new WebRunnerHost(WEB_RUNNER_HOST_OPTIONS),
  sent: [],
  // The held credential is private to the base class, so these cannot send it.
  ownRows: {
    verifyHostKey: { sends: "no-bearer" },
    openExternalLink: { sends: "no-bearer" },
    onAuthCallback: { sends: "no-bearer" },
    onSystemResumed: { sends: "no-bearer" },
    onSystemSuspended: { sends: "no-bearer" },
    onNetworkPathChanged: { sends: "no-bearer" },
    onConnectorReturn: { sends: "no-bearer" },
    onConnectorLink: { sends: "no-bearer" },
    onConnectorAppLink: { sends: "no-bearer" },
    requestMicrophoneAccess: { sends: "no-bearer" },
    openMicrophoneSettings: { sends: "no-bearer" },
    setVoiceSessionLive: { sends: "no-bearer" },
    reportVisibleScreen: { sends: "no-bearer" },
  },
});

describeStepUpSpendContract({
  name: "WebRunnerHost",
  createShell: async () =>
    tokenStoreStepUpShell(new WebRunnerHost(WEB_RUNNER_HOST_OPTIONS)),
  logged: () => [],
});

import {
  describeStepUpSpendContract,
  tokenStoreStepUpShell,
} from "../../test-fixtures/step-up-spend-contract";
import { MockRunnerHost } from "../mock/mock-runner-host";

describeStepUpSpendContract({
  name: "MockRunnerHost",
  createShell: async () =>
    tokenStoreStepUpShell(
      new MockRunnerHost({
        signInUrl: "https://traycer.test/sign-in",
        authnBaseUrl: "https://authn.traycer.test",
        localHost: null,
        hosts: [],
        workspaceFolderPickerPaths: undefined,
        hasLocalHost: false,
        traycerCli: null,
      }),
    ),
  logged: () => [],
});

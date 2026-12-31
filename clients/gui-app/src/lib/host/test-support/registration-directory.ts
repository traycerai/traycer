import { HostDirectoryService } from "@/lib/host/host-directory-service";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { RemoteHostFetcher } from "@traycer-clients/shared/host-client/remote-fetcher";

export function registrationTestDirectory(
  remoteFetcher: RemoteHostFetcher,
): HostDirectoryService {
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "http://localhost:5005",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: false,
    traycerCli: null,
  });
  return new HostDirectoryService({
    runnerHost,
    remoteFetcher,
    authContextId: null,
    credentialGeneration: null,
    localHostIdSeeder: null,
    onRegistryPollTick: null,
  });
}

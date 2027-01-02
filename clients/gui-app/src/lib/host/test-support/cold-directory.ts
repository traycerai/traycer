import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { HostDirectoryService } from "@/lib/host/host-directory-service";
import { DirectoryIssue } from "@traycer-clients/shared/host-client/ordered-directory";
import {
  hostRegistryUrl,
  type RemoteHostFetcher,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import { registeredHost } from "./listed-computer-entries";

/** The first answer has a computer with unusable key data and no prior
 * label. The next complete answer omits it without changing any visible row. */
export function coldDirectory(available: string, blocked: string) {
  const authority = {
    userId: "test-user",
    coverage: "coherent" as const,
    signal: new AbortController().signal,
    canAccess: () => true,
  };
  const row = {
    ...registeredHost,
    owner: { kind: "user" as const, id: authority.userId },
    hostId: available,
    pqPublicKey: null,
    status: { ...registeredHost.status, appVersion: "2.0.0" },
  };
  let rows = [row, { ...row, hostId: blocked, publicKey: "invalid" }];
  const fetch: RemoteHostFetcher = async () => {
    const issue = new DirectoryIssue(
      hostRegistryUrl("http://localhost:5005"),
      {
        authority,
        current: () => true,
        info: () => {},
      },
      false,
    );
    try {
      const view = await issue.accept(rows);
      if (view.kind !== "partial" && view.kind !== "complete")
        throw new Error(view.kind);
      return { kind: "directory", view, published: false };
    } finally {
      issue.finish();
    }
  };
  return {
    fetch,
    withholdOnlyLabel: () => {
      rows = [{ ...row, publicKey: "invalid" }];
    },
    removeBlocked: () => {
      rows = [row];
    },
  };
}

export async function startColdDirectory(available: string, blocked: string) {
  const listing = coldDirectory(available, blocked);
  return { listing, directory: await startTestDirectory(listing.fetch) };
}

export async function startTestDirectory(remoteFetcher: RemoteHostFetcher) {
  const directory = new HostDirectoryService({
    runnerHost: new MockRunnerHost({
      signInUrl: "https://auth.traycer.invalid/sign-in",
      authnBaseUrl: "http://localhost:5005",
      localHost: null,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: false,
      traycerCli: undefined,
    }),
    authContextId: () => "test-user",
    credentialGeneration: () => 1,
    remoteFetcher,
    localHostIdSeeder: null,
    onRegistryPollTick: null,
  });
  await directory.start();
  return directory;
}

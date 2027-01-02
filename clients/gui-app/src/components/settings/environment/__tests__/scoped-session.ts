import { vi } from "vitest";
import { useEnvironmentCloud } from "@/hooks/environment/use-environment-cloud";
import type { ItemContext } from "../scoped-items";
import type {
  EnvironmentCloud,
  EnvironmentTransportRequest,
} from "@traycer-clients/shared/environment/environment-cloud";
import { directory } from "@traycer/protocol/environment/__tests__/multi-environment-fixtures";
import { directoryPageSchema } from "@traycer/protocol/environment/directory";
import { useAuthStore } from "@/stores/auth/auth-store";
export const HOME_ID = "env_00000000000000000000000001";

export function scopedSession(
  capabilities: readonly string[],
  methods: readonly string[],
  answer: (request: EnvironmentTransportRequest) => object,
) {
  const home = {
    ...directory.authorized[0],
    environmentId: HOME_ID,
    capabilities,
  };
  const directoryPage = directoryPageSchema.parse({
    ...directory,
    authorized: [home],
    owners: [{ ...directory.owners[0], capabilities }],
  });
  const scopedMethods = new Map(
    methods.map((method) => [method, { major: 1, minor: 0 }] as const),
  );
  const identity = {
    directory: directoryPage,
    scopedMethods,
    userId: "person",
    username: "Meera",
  };
  useAuthStore.setState({ status: "signed-in", contextMetadata: identity });
  const requests: EnvironmentTransportRequest[] = [];
  const cloud: EnvironmentCloud = {
    authnBaseUrl: "https://example.invalid",
    bearer: { kind: "cloud", getBearerToken: () => "test-token" },
    onOriginSignIn: () => true,
    transport: (request) => {
      requests.push(request);

      return Promise.resolve({
        status: 200,
        text: JSON.stringify(answer(request)),
      });
    },
  };
  vi.mocked(useEnvironmentCloud).mockReturnValue(() => cloud);
  const entry = directoryPage.authorized[0];
  const {
    owner,
    environmentId,
    generation,
    directoryRevision,
    rosterRevision,
    audienceRevision,
    accessRevision,
  } = entry;
  const label = {
    id: HOME_ID,
    name: "Default",
    owner: "Acme",
    ownerId: "team",
    personal: false,
    everyone: true,
    generation,
    ownerCount: 1,
    isDefault: true,
    role: "Editor" as const,
    capabilities: entry.capabilities,
  };
  const ctx: ItemContext = {
    identity,
    owner: directoryPage.owners[0],
    writable: true,
    target: {
      owner,
      environmentId,
      generation,
      directoryRevision,
      rosterRevision,
      audienceRevision,
      accessRevision,
    },
    home: label,
    homes: [label],
  };
  return { ctx, requests, cloud };
}

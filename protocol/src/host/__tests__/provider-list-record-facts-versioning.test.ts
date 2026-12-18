import { describe, expect, it } from "vitest";
import { decodeResponsePayload } from "@traycer/protocol/host-transport/remote/rpc-codec";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import {
  providerMutationCliStateSchemaV21,
  providersListResponseSchema,
} from "@traycer/protocol/host/provider-schemas";
import { hostV115MutationV20Fixtures } from "./__fixtures__/host-v1.1.5-mutation-v20";

const PROVIDERS_LIST = hostRpcRegistry["providers.list"];
const PROVIDERS_LIST_MAJOR_10 = PROVIDERS_LIST[10];
const PROVIDERS_LIST_V18 = PROVIDERS_LIST_MAJOR_10.versions[18].contract;
const V18 = { major: 10, minor: 18 } as const;
const MUTATION_V21 = { major: 2, minor: 1 } as const;
const ENVIRONMENT_ID = "environment-synthetic";

function keysAtAnyDepth(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(keysAtAnyDepth);
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([key, child]) => [
    key,
    ...keysAtAnyDepth(child),
  ]);
}

function latestListResponse(recordEnvironmentId: string | null) {
  const fixture = hostV115MutationV20Fixtures.minimalStatesByProviderId.cursor;
  return providersListResponseSchema.parse({
    providers: [
      {
        ...fixture,
        apiKey: {
          ...fixture.apiKey,
          supported: true,
          configured: true,
          source: "stored",
          recordEnvironmentId,
        },
      },
    ],
    native: null,
    offersSignIns: true,
  });
}

function expectRecordEnvironmentIdAbsent(value: unknown): void {
  const keys = keysAtAnyDepth(value);
  expect(keys).not.toContain("recordEnvironmentId");
}

describe("providers.list key-record environment", () => {
  it("roundtrips the live record environment through the codec", () => {
    const live = latestListResponse(ENVIRONMENT_ID);
    const wire = PROVIDERS_LIST_V18.responseSchema.parse(live);
    const decoded = decodeResponsePayload<unknown>(
      PROVIDERS_LIST,
      V18,
      V18,
      wire,
      "request-provider-list",
      "providers.list",
    );
    const received = PROVIDERS_LIST_V18.responseSchema.parse(decoded);

    expect(received.providers[0]?.apiKey.recordEnvironmentId).toBe(
      ENVIRONMENT_ID,
    );
    expect(received.offersSignIns).toBe(true);
  });

  it("preserves an explicit null record environment on the 10.18 contract", () => {
    const live = latestListResponse(null);
    const received = PROVIDERS_LIST_V18.responseSchema.parse(
      decodeResponsePayload<unknown>(
        PROVIDERS_LIST,
        V18,
        V18,
        live,
        "request-provider-list",
        "providers.list",
      ),
    );

    expect(received.providers[0]?.apiKey.recordEnvironmentId).toBeNull();
  });

  it.each(["providers.setApiKey", "providers.clearApiKey"] as const)(
    "does not widen the %s mutation response with the list-only record environment",
    (method) => {
      const mutationState = providerMutationCliStateSchemaV21.parse(
        hostV115MutationV20Fixtures.minimalStatesByProviderId.cursor,
      );
      const registry = hostRpcRegistry[method];
      const contract = registry[2].versions[1].contract;
      const decoded = decodeResponsePayload<unknown>(
        registry,
        MUTATION_V21,
        MUTATION_V21,
        {
          state: {
            ...mutationState,
            apiKey: {
              ...mutationState.apiKey,
              recordEnvironmentId: ENVIRONMENT_ID,
            },
          },
        },
        "request-provider-mutation",
        method,
      );
      const received = contract.responseSchema.parse(decoded);

      expectRecordEnvironmentIdAbsent(received);
    },
  );
});

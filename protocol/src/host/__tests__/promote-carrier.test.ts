import { describe, expect, it } from "vitest";
import { providersNativeMutateV16 } from "@traycer/protocol/host/registry";

const UUID = "123e4567-e89b-42d3-a456-426614174000";

const promoteMutation = {
  kind: "promoteToPersonal" as const,
  entryKind: "mcp" as const,
  scope: "global" as const,
  workspaceRoot: null,
  name: "docs",
};

const promoteRequest = {
  providerId: "claude-code" as const,
  mutation: promoteMutation,
  executableWriteGrant: null,
  expectedEnvironmentId: null,
};

const promoteOnlyErrorCodes = [
  "needs_connection",
  "upload_refused",
  "needs_grant",
  "environment_not_served",
  "not_global_scope",
  "bound_to_this_computer",
  "invalid_entry",
] as const;

describe("promote carrier contract", () => {
  it("validates and defaults the promote intent on providers.nativeMutate@1.6", () => {
    const withIntent = providersNativeMutateV16.requestSchema.parse({
      ...promoteRequest,
      mutation: { ...promoteMutation, intentOperationId: UUID },
    });
    expect(withIntent.mutation).toEqual({
      ...promoteMutation,
      intentOperationId: UUID,
    });

    expect(
      providersNativeMutateV16.requestSchema.parse({
        ...promoteRequest,
        mutation: { ...promoteMutation, intentOperationId: null },
      }).mutation,
    ).toEqual({ ...promoteMutation, intentOperationId: null });
    expect(
      providersNativeMutateV16.requestSchema.parse(promoteRequest).mutation,
    ).toEqual({ ...promoteMutation, intentOperationId: null });
    expect(() =>
      providersNativeMutateV16.requestSchema.parse({
        ...promoteRequest,
        mutation: {
          ...promoteMutation,
          intentOperationId: "not-a-uuid",
        },
      }),
    ).toThrow();
    expect(() =>
      providersNativeMutateV16.requestSchema.parse({
        ...promoteRequest,
        mutation: {
          ...promoteMutation,
          scope: "project",
          workspaceRoot: null,
          intentOperationId: UUID,
        },
      }),
    ).toThrow();
  });

  it("parses the seven promote-only refusals, base refusals, and success responses", () => {
    for (const code of promoteOnlyErrorCodes) {
      const answer = { result: { ok: false as const, code, detail: null } };
      expect(providersNativeMutateV16.responseSchema.parse(answer)).toEqual(
        answer,
      );
    }
    for (const code of [
      "environment_mismatch",
      "server_not_found",
      "unsupported_action",
    ] as const) {
      const answer = { result: { ok: false as const, code, detail: null } };
      expect(providersNativeMutateV16.responseSchema.parse(answer)).toEqual(
        answer,
      );
    }
    const success = { result: { ok: true, kind: "plugins", plugins: [] } };
    expect(providersNativeMutateV16.responseSchema.parse(success)).toEqual(
      success,
    );
    expect(() =>
      providersNativeMutateV16.responseSchema.parse({
        result: { ok: false, code: "future_error", detail: null },
      }),
    ).toThrow();
  });
});

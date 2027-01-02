import { describe, expect, it } from "vitest";
import { negotiatedVersionMeetsRequirement } from "@traycer/protocol/host-transport/remote/rpc-types";
import {
  SERVES_EVERY_INSTALLED_MAJOR,
  splitConnectionManifest,
  upgradeRequestToVersion,
} from "@traycer/protocol/framework/index";
import {
  prepareRequestPayload,
  decodeResponsePayload,
} from "@traycer/protocol/host-transport/remote/rpc-codec";
import {
  HOST_AGENT_CREATE_BOT_IN_TASK_REQUIRED_HOST_VERSION,
  HOST_AGENT_CREATE_BOT_REQUIRED_HOST_VERSION,
  HOST_AGENT_CREATE_SENDER_TASK_REQUIRED_HOST_VERSION,
  hostRpcRegistry,
} from "@traycer/protocol/host/index";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import { agentArchiveV10 } from "@traycer/protocol/host/agent/archive";
import {
  HOST_FILE_COPY_MANIFEST_ITEM_LIMIT,
  HOST_FILE_COPY_MANIFEST_PATH_MAX_LENGTH,
  HOST_FILE_TRANSFER_MAX_CHUNK_BASE64_CHARS,
  HOST_FILE_TRANSFER_MAX_CHUNK_BYTES,
  HOST_FILE_TRANSFER_MAX_BATCH_BYTES,
  HOST_FILE_TRANSFER_MAX_BATCH_READS,
  HOST_FILE_TRANSFER_MAX_DIGEST_BYTES,
  HOST_FILE_TRANSFER_UNREADABLE_MESSAGE_MAX_LENGTH,
  hostAgentCreateFromRemoteSenderV15,
  hostAgentCreateFromRemoteSenderV14,
  hostAgentCreateFromRemoteSenderV13,
  hostFileCopyCancelV10,
  hostFileCopyFailureSchema,
  hostFileCopyManifestSchema,
  hostFileCopySkippedUnsafeSymlinkSchema,
  hostFileCopyStartV10,
  hostFileCopyStatusV10,
  hostFileCopyStatusV11,
  hostFileTransferCloseV10,
  hostFileTransferDigestRequestSchema,
  hostFileTransferDigestResponseSchema,
  hostFileTransferDigestV10,
  hostFileTransferEnumerateV10,
  hostFileTransferEnumerateV11,
  hostFileTransferOpenV10,
  hostFileTransferReadChunkV10,
  hostFileTransferReadRequestSchema,
  hostFileTransferReadV10,
  hostOneOffShellRunV10,
  hostResolveRepoPathsV10,
  browserReplReleaseRealmV10,
  browserReplRequestApprovalV10,
  browserReplRunCellV10,
  browserReplStopCellV10,
} from "@traycer/protocol/host/host-agent-capabilities";
import {
  managedCommandConfigureV10,
  managedCommandCreateV10,
  managedCommandListV10,
  managedCommandRestartV10,
  managedCommandViewV10,
} from "@traycer/protocol/host/managed-command/contracts";

const NEW_METHODS = [
  agentArchiveV10.method,
  managedCommandCreateV10.method,
  managedCommandListV10.method,
  managedCommandViewV10.method,
  managedCommandConfigureV10.method,
  managedCommandRestartV10.method,
  hostResolveRepoPathsV10.method,
  hostOneOffShellRunV10.method,
  hostFileCopyStartV10.method,
  hostFileCopyStatusV10.method,
  hostFileCopyCancelV10.method,
  hostFileTransferEnumerateV10.method,
  hostFileTransferOpenV10.method,
  hostFileTransferDigestV10.method,
  hostFileTransferReadChunkV10.method,
  hostFileTransferReadV10.method,
  hostFileTransferCloseV10.method,
  hostAgentCreateFromRemoteSenderV15.method,
  "host.agent.makeBot",
  "host.agent.renameChat",
  browserReplRunCellV10.method,
  browserReplReleaseRealmV10.method,
  browserReplStopCellV10.method,
  browserReplRequestApprovalV10.method,
] as const;

describe("host-agent capability contracts", () => {
  it("registers every new method off the released floor with an unsupported degrade", () => {
    for (const method of NEW_METHODS) {
      expect(RELEASED_FLOOR_METHOD_NAMES).not.toContain(method);
      const entry = hostRpcRegistry[method];
      expect(entry).toBeDefined();
      expect(entry.degrade).toEqual({ kind: "unsupported" });
    }
  });

  describe("host.fileTransfer.digest@1.0", () => {
    const source = { epicId: "epic-1", sourcePath: "/source" };
    const range = { relativePath: "", offset: 0, length: 4 * 1024 };

    it("uses the shared range fields and accepts a root-relative range", () => {
      const request = { ...source, reads: [range] };
      expect(hostFileTransferDigestRequestSchema.parse(request)).toEqual(
        request,
      );
    });

    it("caps digest work at 4 MiB while keeping each range capped at 256 KiB", () => {
      expect(HOST_FILE_TRANSFER_MAX_BATCH_BYTES).toBe(256 * 1024);
      expect(HOST_FILE_TRANSFER_MAX_BATCH_READS).toBe(64);
      expect(HOST_FILE_TRANSFER_MAX_DIGEST_BYTES).toBe(4 * 1024 * 1024);

      expect(
        hostFileTransferDigestRequestSchema.safeParse({
          ...source,
          reads: Array.from({ length: 64 }, () => ({
            ...range,
            length: 64 * 1024,
          })),
        }).success,
      ).toBe(true);
      const fullRange = {
        ...range,
        length: HOST_FILE_TRANSFER_MAX_BATCH_BYTES,
      };
      const fullList = Array.from(
        {
          length:
            HOST_FILE_TRANSFER_MAX_DIGEST_BYTES /
            HOST_FILE_TRANSFER_MAX_BATCH_BYTES,
        },
        () => fullRange,
      );
      expect(
        hostFileTransferDigestRequestSchema.safeParse({
          ...source,
          reads: fullList,
        }).success,
      ).toBe(true);
      expect(
        hostFileTransferDigestRequestSchema.safeParse({
          ...source,
          reads: [...fullList, { ...range, length: 1 }],
        }).success,
      ).toBe(false);

      expect(
        hostFileTransferDigestRequestSchema.safeParse({
          ...source,
          reads: Array.from({ length: 65 }, () => range),
        }).success,
      ).toBe(false);
      expect(
        hostFileTransferDigestRequestSchema.safeParse({
          ...source,
          reads: [{ ...range, length: HOST_FILE_TRANSFER_MAX_BATCH_BYTES + 1 }],
        }).success,
      ).toBe(false);
      expect(
        hostFileTransferDigestRequestSchema.safeParse({
          ...source,
          reads: [],
        }).success,
      ).toBe(false);
    });

    it("keeps ordinary reads capped at 256 KiB total", () => {
      const readRange = { ...range, length: 4 * 1024 };
      expect(
        hostFileTransferReadRequestSchema.safeParse({
          ...source,
          reads: Array.from(
            { length: HOST_FILE_TRANSFER_MAX_BATCH_READS },
            () => readRange,
          ),
        }).success,
      ).toBe(true);
      expect(
        hostFileTransferReadRequestSchema.safeParse({
          ...source,
          reads: [
            { ...range, length: HOST_FILE_TRANSFER_MAX_BATCH_BYTES },
            { ...range, length: 1 },
          ],
        }).success,
      ).toBe(false);
      expect(
        hostFileTransferReadRequestSchema.safeParse({
          ...source,
          reads: [{ ...range, length: HOST_FILE_TRANSFER_MAX_BATCH_BYTES + 1 }],
        }).success,
      ).toBe(false);
    });

    it("rejects empty authorization fields and invalid ranges", () => {
      expect(
        hostFileTransferDigestRequestSchema.safeParse({
          ...source,
          epicId: "",
          reads: [range],
        }).success,
      ).toBe(false);
      expect(
        hostFileTransferDigestRequestSchema.safeParse({
          ...source,
          sourcePath: "",
          reads: [range],
        }).success,
      ).toBe(false);
      for (const invalidRange of [
        { ...range, offset: -1 },
        { ...range, length: 0 },
      ]) {
        expect(
          hostFileTransferDigestRequestSchema.safeParse({
            ...source,
            reads: [invalidRange],
          }).success,
        ).toBe(false);
      }
    });

    it("preserves one ordered result for each range, including an empty failure result", () => {
      const response = {
        results: [
          {
            ok: true,
            sizeBytes: 10,
            pin: "file-version",
            sha256: "a".repeat(64),
          },
          { ok: false },
          {
            ok: true,
            sizeBytes: 0,
            pin: "empty-file-version",
            sha256: "b".repeat(64),
          },
        ],
      };
      expect(hostFileTransferDigestResponseSchema.parse(response)).toEqual(
        response,
      );
      expect(
        hostFileTransferDigestResponseSchema.parse({
          results: [
            { ok: false, operation: "read", message: "private detail" },
          ],
        }),
      ).toEqual({ results: [{ ok: false }] });
    });

    it("rejects invalid success hashes and malformed digest results", () => {
      const validResult = {
        ok: true,
        sizeBytes: Number.MAX_SAFE_INTEGER,
        pin: "file-version",
        sha256: "a".repeat(64),
      };
      for (const sha256 of [
        "a".repeat(63),
        "a".repeat(65),
        "A".repeat(64),
        "g".repeat(64),
      ]) {
        expect(
          hostFileTransferDigestResponseSchema.safeParse({
            results: [{ ...validResult, sha256 }],
          }).success,
        ).toBe(false);
      }
      for (const invalidSize of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
        expect(
          hostFileTransferDigestResponseSchema.safeParse({
            results: [{ ...validResult, sizeBytes: invalidSize }],
          }).success,
        ).toBe(false);
      }
      expect(
        hostFileTransferDigestResponseSchema.safeParse({
          results: [{ ...validResult, pin: "" }],
        }).success,
      ).toBe(false);
      for (const count of [1, 64]) {
        expect(
          hostFileTransferDigestResponseSchema.safeParse({
            results: Array.from({ length: count }, () => ({ ok: false })),
          }).success,
        ).toBe(true);
      }
      for (const results of [
        [],
        Array.from({ length: 65 }, () => ({ ok: false })),
      ]) {
        expect(
          hostFileTransferDigestResponseSchema.safeParse({ results }).success,
        ).toBe(false);
      }
      expect(
        hostFileTransferDigestResponseSchema.safeParse({
          results: [{ ok: "true" }],
        }).success,
      ).toBe(false);
    });

    it("registers a distinct unary 1.0 capability and preserves legacy transfer methods", () => {
      const entry = hostRpcRegistry["host.fileTransfer.digest"];
      expect(hostFileTransferDigestV10.method).toBe("host.fileTransfer.digest");
      expect(hostFileTransferDigestV10.schemaVersion).toEqual({
        major: 1,
        minor: 0,
      });
      expect(entry.degrade).toEqual({ kind: "unsupported" });
      expect(entry[1].latestMinor).toBe(0);
      expect(entry[1].versions[0].contract).toBe(hostFileTransferDigestV10);
      expect(entry[1].versions[0].upgradeFromPreviousVersion).toBeNull();
      expect(entry[1].downgradePathsFromLatest).toEqual({});
      expect(RELEASED_FLOOR_METHOD_NAMES).not.toContain(
        hostFileTransferDigestV10.method,
      );

      const legacyContracts = [
        ["host.fileTransfer.enumerate", hostFileTransferEnumerateV10],
        ["host.fileTransfer.open", hostFileTransferOpenV10],
        ["host.fileTransfer.read", hostFileTransferReadV10],
        ["host.fileTransfer.readChunk", hostFileTransferReadChunkV10],
        ["host.fileTransfer.close", hostFileTransferCloseV10],
      ] as const;
      for (const [method, contract] of legacyContracts) {
        expect(hostRpcRegistry[method][1].versions[0].contract).toBe(contract);
      }
    });
  });

  it("parses a one-off shell result", () => {
    expect(
      hostOneOffShellRunV10.responseSchema.parse({
        stdout: "ok",
        stderr: "",
        exitCode: 0,
        signal: null,
        timedOut: false,
        outputLimitExceeded: false,
        outputBytes: 2,
      }).exitCode,
    ).toBe(0);
  });

  it("requires a discriminated repo identity", () => {
    expect(
      hostResolveRepoPathsV10.requestSchema.safeParse({
        epicId: "epic-1",
        identity: { kind: "remote-url", remoteUrl: "https://example/r.git" },
      }).success,
    ).toBe(true);
    expect(
      hostResolveRepoPathsV10.requestSchema.safeParse({
        epicId: "epic-1",
        identity: { kind: "workspace" },
      }).success,
    ).toBe(false);
  });

  it("represents same-host copy without a sentinel and defaults overwrite mode", () => {
    expect(
      hostFileCopyStartV10.requestSchema.parse({
        epicId: "epic-1",
        sourceHostId: null,
        sourcePath: "/source",
        destinationPath: "/destination",
        exclude: [],
      }),
    ).toEqual({
      epicId: "epic-1",
      sourceHostId: null,
      sourcePath: "/source",
      destinationPath: "/destination",
      exclude: [],
      overwrite: "overwrite",
    });
  });

  it("requires epic scope only at path authorization boundaries", () => {
    expect(
      hostFileCopyStartV10.requestSchema.safeParse({
        sourceHostId: null,
        sourcePath: "/source",
        destinationPath: "/destination",
        exclude: [],
      }).success,
    ).toBe(false);
    expect(
      hostFileTransferEnumerateV10.requestSchema.safeParse({
        sourcePath: "/source",
        exclude: [],
        cursor: null,
      }).success,
    ).toBe(false);
    expect(
      hostFileTransferOpenV10.requestSchema.safeParse({
        sourcePath: "/source",
        relativePath: "src/index.ts",
      }).success,
    ).toBe(false);

    expect(
      hostFileCopyStatusV10.requestSchema.safeParse({ jobId: "job-1" }).success,
    ).toBe(true);
    expect(
      hostFileCopyCancelV10.requestSchema.safeParse({ jobId: "job-1" }).success,
    ).toBe(true);
    expect(
      hostFileTransferReadChunkV10.requestSchema.safeParse({
        handleId: "handle-1",
        offset: 0,
        length: 1,
      }).success,
    ).toBe(true);
    expect(
      hostFileTransferCloseV10.requestSchema.safeParse({
        handleId: "handle-1",
      }).success,
    ).toBe(true);
  });

  it("strips byte-carrying fields from enumeration entries", () => {
    const parsed = hostFileTransferEnumerateV10.responseSchema.parse({
      entries: [
        {
          kind: "file",
          relativePath: "src/index.ts",
          mode: 0o644,
          mtimeMs: 1_700_000_000_000,
          sizeBytes: 3,
          bytesBase64: "YWJj",
        },
        {
          kind: "unreadable",
          relativePath: "src/private.ts",
          operation: "stat",
          message: "permission denied",
          bytesBase64: "YWJj",
          content: "MUST-NOT-SURVIVE",
        },
      ],
      nextCursor: null,
      content: "MUST-NOT-SURVIVE",
    });

    expect(parsed.entries[0]).not.toHaveProperty("bytesBase64");
    expect(parsed.entries[1]).not.toHaveProperty("bytesBase64");
    expect(parsed.entries[1]).not.toHaveProperty("content");
    expect(parsed).not.toHaveProperty("content");
  });

  it("preserves bounded per-entry enumeration failures", () => {
    for (const operation of ["stat", "readlink", "readdir"] as const) {
      const parsed = hostFileTransferEnumerateV10.responseSchema.parse({
        entries: [
          {
            kind: "unreadable",
            relativePath: "src/private.ts",
            operation,
            message: "permission denied",
          },
        ],
        nextCursor: null,
      });
      expect(parsed.entries[0]).toEqual({
        kind: "unreadable",
        relativePath: "src/private.ts",
        operation,
        message: "permission denied",
      });
    }

    expect(
      hostFileTransferEnumerateV10.responseSchema.safeParse({
        entries: [
          {
            kind: "unreadable",
            relativePath: "src/private.ts",
            operation: "stat",
            message: "x".repeat(
              HOST_FILE_TRANSFER_UNREADABLE_MESSAGE_MAX_LENGTH + 1,
            ),
          },
        ],
        nextCursor: null,
      }).success,
    ).toBe(false);
    expect(
      hostFileTransferEnumerateV10.responseSchema.safeParse({
        entries: [
          {
            kind: "unreadable",
            relativePath: "src/private.ts",
            operation: "write",
            message: "destination-only operation must reject",
          },
        ],
        nextCursor: null,
      }).success,
    ).toBe(false);
  });

  it("keeps failed-job reasons bounded and out of other terminal states", () => {
    const terminalFields = {
      progress: { filesCompleted: 1, bytesTransferred: 3 },
      manifest: {
        summary: {
          filesCopied: 1,
          directoriesCreated: 0,
          symlinksCreated: 0,
          bytesCopied: 3,
          replacements: 0,
          skippedExisting: 0,
        },
        failureCount: 1,
        failures: [
          {
            relativePath: "src/private.ts",
            operation: "stat",
            message: "permission denied",
          },
        ],
        failuresOmitted: 0,
        skippedUnsafeSymlinkCount: 0,
        skippedUnsafeSymlinks: [],
        skippedUnsafeSymlinksOmitted: 0,
        bytesBase64: "YWJj",
        content: "MUST-NOT-SURVIVE",
      },
    };
    const parsed = hostFileCopyStatusV10.responseSchema.parse({
      state: "failed",
      ...terminalFields,
      reason: {
        operation: "enumerate",
        message: "source host unreachable",
        bytesBase64: "YWJj",
        content: "MUST-NOT-SURVIVE",
      },
    });

    if (parsed.state !== "failed") {
      throw new Error("expected failed copy status");
    }
    expect(parsed.manifest.failures[0]?.operation).toBe("stat");
    expect(parsed.manifest).not.toHaveProperty("bytesBase64");
    expect(parsed.manifest).not.toHaveProperty("content");
    expect(parsed.reason).toEqual({
      operation: "enumerate",
      message: "source host unreachable",
    });
    expect(parsed.reason).not.toHaveProperty("bytesBase64");
    expect(parsed.reason).not.toHaveProperty("content");

    expect(
      hostFileCopyStatusV10.responseSchema.safeParse({
        state: "failed",
        ...terminalFields,
        reason: {
          operation: "enumerate",
          message: "x".repeat(
            HOST_FILE_TRANSFER_UNREADABLE_MESSAGE_MAX_LENGTH + 1,
          ),
        },
      }).success,
    ).toBe(false);
    expect(
      hostFileCopyStatusV10.responseSchema.safeParse({
        state: "completed",
        ...terminalFields,
        reason: {
          operation: "enumerate",
          message: "must not be accepted",
        },
      }).success,
    ).toBe(false);
  });

  it("bounds host-to-host readChunk payloads independently", () => {
    expect(
      hostFileTransferReadChunkV10.responseSchema.safeParse({
        bytesBase64: "YQ==",
        bytesRead: 1,
        eof: true,
      }).success,
    ).toBe(true);
    expect(
      hostFileTransferReadChunkV10.responseSchema.safeParse({
        bytesBase64: "YQ==",
        bytesRead: HOST_FILE_TRANSFER_MAX_CHUNK_BYTES + 1,
        eof: false,
      }).success,
    ).toBe(false);
    expect(
      hostFileTransferReadChunkV10.responseSchema.safeParse({
        bytesBase64: "A".repeat(HOST_FILE_TRANSFER_MAX_CHUNK_BASE64_CHARS + 4),
        bytesRead: 1,
        eof: false,
      }).success,
    ).toBe(false);
  });

  describe("host.fileTransfer.read@1.0", () => {
    const { requestSchema, responseSchema } =
      hostRpcRegistry["host.fileTransfer.read"][1].versions[0].contract;
    const source = { epicId: "epic", sourcePath: "/source" };
    const read = { relativePath: "file", offset: 0, length: 4 * 1024 };

    it("accepts one range and a 64-range batch totaling 256 KiB", () => {
      for (const count of [1, 64]) {
        const request = {
          ...source,
          reads: Array.from({ length: count }, () => read),
        };
        expect(requestSchema.parse(request)).toEqual(request);
      }
    });

    it.each([0, 65])("rejects a batch of %i reads", (count) => {
      const reads = Array.from({ length: count }, () => ({
        ...read,
        length: 1,
      }));
      expect(requestSchema.safeParse({ ...source, reads }).success).toBe(false);
    });

    it("rejects a batch that exceeds 256 KiB by one byte", () => {
      const reads = [
        { ...read, length: 256 * 1024 },
        { ...read, length: 1 },
      ];
      expect(requestSchema.safeParse({ ...source, reads }).success).toBe(false);
    });

    it.each([
      { ...read, offset: -1 },
      { ...read, length: 0 },
    ])("rejects an invalid range $offset:$length", (range) => {
      expect(
        requestSchema.safeParse({ ...source, reads: [range] }).success,
      ).toBe(false);
    });

    it("accepts a response with an empty file and a failed read", () => {
      const response = {
        results: [
          { ok: true, sizeBytes: 0, pin: "identity", bytesBase64: "" },
          { ok: false, operation: "read", message: "File changed" },
        ],
      };
      expect(responseSchema.parse(response)).toEqual(response);
    });

    it.each([0, 65])("rejects a response with %i results", (count) => {
      const results = Array.from({ length: count }, () => ({
        ok: false,
        operation: "open",
        message: "File unavailable",
      }));
      expect(responseSchema.safeParse({ results }).success).toBe(false);
    });
  });

  it("rejects manifests whose counts disagree with sampled items", () => {
    const consistent = {
      summary: {
        filesCopied: 1,
        directoriesCreated: 0,
        symlinksCreated: 0,
        bytesCopied: 3,
        replacements: 0,
        skippedExisting: 0,
      },
      failureCount: 1,
      failures: [
        {
          relativePath: "src/private.ts",
          operation: "stat",
          message: "permission denied",
        },
      ],
      failuresOmitted: 0,
      skippedUnsafeSymlinkCount: 0,
      skippedUnsafeSymlinks: [],
      linkWarningCoverage: "reported",
      linkWarningCount: 0,
      linkWarnings: [],
      linkWarningsOmitted: 0,
      skippedUnsafeSymlinksOmitted: 0,
    };
    expect(hostFileCopyManifestSchema.safeParse(consistent).success).toBe(true);
    expect(
      hostFileCopyManifestSchema.safeParse({
        ...consistent,
        failureCount: 2,
      }).success,
    ).toBe(false);
    expect(
      hostFileCopyManifestSchema.safeParse({
        ...consistent,
        skippedUnsafeSymlinkCount: 1,
      }).success,
    ).toBe(false);
  });

  it("bounds sampled manifest item strings", () => {
    expect(
      hostFileCopyFailureSchema.safeParse({
        relativePath: "a".repeat(HOST_FILE_COPY_MANIFEST_PATH_MAX_LENGTH),
        operation: "stat",
        message: "x".repeat(HOST_FILE_TRANSFER_UNREADABLE_MESSAGE_MAX_LENGTH),
      }).success,
    ).toBe(true);
    expect(
      hostFileCopyFailureSchema.safeParse({
        relativePath: "src/private.ts",
        operation: "stat",
        message: "x".repeat(
          HOST_FILE_TRANSFER_UNREADABLE_MESSAGE_MAX_LENGTH + 1,
        ),
      }).success,
    ).toBe(false);
    expect(
      hostFileCopyFailureSchema.safeParse({
        relativePath: "a".repeat(HOST_FILE_COPY_MANIFEST_PATH_MAX_LENGTH + 1),
        operation: "stat",
        message: "permission denied",
      }).success,
    ).toBe(false);

    expect(
      hostFileCopySkippedUnsafeSymlinkSchema.safeParse({
        relativePath: "a".repeat(HOST_FILE_COPY_MANIFEST_PATH_MAX_LENGTH),
        target: "b".repeat(HOST_FILE_COPY_MANIFEST_PATH_MAX_LENGTH),
      }).success,
    ).toBe(true);
    expect(
      hostFileCopySkippedUnsafeSymlinkSchema.safeParse({
        relativePath: "link",
        target: "b".repeat(HOST_FILE_COPY_MANIFEST_PATH_MAX_LENGTH + 1),
      }).success,
    ).toBe(false);
    expect(
      hostFileCopySkippedUnsafeSymlinkSchema.safeParse({
        relativePath: "a".repeat(HOST_FILE_COPY_MANIFEST_PATH_MAX_LENGTH + 1),
        target: "../escape",
      }).success,
    ).toBe(false);
  });

  describe("host.agent.makeBot@1.0", () => {
    const request = {
      epicId: "task",
      senderAgentId: "sender",
      senderFacts: { hostId: "origin" },
      chatId: "target",
    };
    it("carries both optional details together and distinguishes an unchanged bot", () => {
      const { contract } = hostRpcRegistry["host.agent.makeBot"][1].versions[0];
      expect(contract.requestSchema.parse(request)).toEqual(request);
      const detailed = {
        ...request,
        name: "New title",
        description: "Build reports",
      };
      expect(contract.requestSchema.parse(detailed)).toEqual(detailed);
      for (const status of ["changed", "already-there"])
        expect(contract.responseSchema.parse({ status })).toEqual({ status });
      expect(
        contract.responseSchema.safeParse({ status: "pending" }).success,
      ).toBe(false);
    });

    it("requires origin and target, bounds details and refuses another task or destination", () => {
      const { requestSchema } =
        hostRpcRegistry["host.agent.makeBot"][1].versions[0].contract;
      for (const extra of [
        { epicId: "" },
        { senderFacts: {} },
        { senderAgentId: "" },
        { chatId: "" },
        { name: " " },
        { description: " " },
        { description: "x".repeat(501) },
        { taskId: "other" },
        { host: "other" },
      ]) {
        expect(requestSchema.safeParse({ ...request, ...extra }).success).toBe(
          false,
        );
      }
    });
  });

  describe("host.agent.renameChat@1.0", () => {
    const request = {
      epicId: "task",
      senderAgentId: "sender",
      senderFacts: { hostId: "origin" },
      chatId: "target",
      title: "Build reports",
    };

    it("carries the new title and says whether it was saved", () => {
      const { contract } =
        hostRpcRegistry["host.agent.renameChat"][1].versions[0];
      expect(contract.requestSchema.parse(request)).toEqual(request);
      expect(
        contract.requestSchema.parse({ ...request, title: "  Reports " }).title,
      ).toBe("Reports");
      expect(contract.responseSchema.parse({ updated: true })).toEqual({
        updated: true,
      });
      expect(contract.responseSchema.safeParse({}).success).toBe(false);
    });

    it("requires origin, target and title, and refuses a time or destination", () => {
      const { requestSchema } =
        hostRpcRegistry["host.agent.renameChat"][1].versions[0].contract;
      for (const extra of [
        { epicId: "" },
        { senderFacts: {} },
        { senderAgentId: "" },
        { chatId: "" },
        { title: " " },
        { at: 1 },
        { host: "other" },
      ]) {
        expect(requestSchema.safeParse({ ...request, ...extra }).success).toBe(
          false,
        );
      }
    });
  });

  describe("host.agent.createFromRemoteSender", () => {
    const CREATE_FIELDS = {
      senderAgentId: "sender-agent",
      epicId: "epic-1",
      senderTaskId: "epic-1",
      name: null,
      surface: "gui",
      harnessId: "claude",
      model: null,
      agentMode: "regular",
      reasoningEffort: null,
      fastMode: null,
      permissionMode: "full_access",
      workspace: null,
      profileSelection: { kind: "last_used" },
    } as const;

    const GUI_SENDER_FACTS = {
      surface: "gui",
      hostId: "host-a",
      settings: {
        harnessId: "claude",
        model: "claude-sonnet-4-5",
        permissionMode: "full_access",
        reasoningEffort: "high",
        serviceTier: null,
        agentMode: "regular",
        profileId: "work",
      },
    } as const;

    it("carries epicId at the top level, where the editor gate and the verb capture read it", () => {
      const parsed = hostAgentCreateFromRemoteSenderV13.requestSchema.parse({
        ...CREATE_FIELDS,
        senderFacts: GUI_SENDER_FACTS,
        workspaceIntent: null,
      });
      expect(parsed.epicId).toBe("epic-1");
      expect(parsed.senderAgentId).toBe("sender-agent");
    });

    it("encodes the folderless intent the released create params cannot", () => {
      expect(
        hostAgentCreateFromRemoteSenderV13.requestSchema.parse({
          ...CREATE_FIELDS,
          senderFacts: GUI_SENDER_FACTS,
          workspaceIntent: "folderless",
        }).workspaceIntent,
      ).toBe("folderless");
      expect(
        hostAgentCreateFromRemoteSenderV13.requestSchema.safeParse({
          ...CREATE_FIELDS,
          senderFacts: GUI_SENDER_FACTS,
          workspaceIntent: "inherit",
        }).success,
      ).toBe(false);
    });

    it("requires the sender facts - a bare create request is not this verb", () => {
      expect(
        hostAgentCreateFromRemoteSenderV13.requestSchema.safeParse({
          ...CREATE_FIELDS,
          workspaceIntent: null,
        }).success,
      ).toBe(false);
    });

    it("retains the 1.3 and 1.4 contracts while serving 1.5", () => {
      const baseRequest = {
        ...CREATE_FIELDS,
        senderFacts: GUI_SENDER_FACTS,
        workspaceIntent: null,
      } as const;
      expect(
        hostAgentCreateFromRemoteSenderV13.requestSchema.parse({
          ...baseRequest,
          serviceTier: "ultrafast",
        }).serviceTier,
      ).toBe("ultrafast");
      expect(
        hostAgentCreateFromRemoteSenderV13.requestSchema.parse({
          ...baseRequest,
          serviceTier: null,
        }).serviceTier,
      ).toBeNull();
      expect(
        hostRpcRegistry["host.agent.createFromRemoteSender"][1].versions[3]
          .contract,
      ).toBe(hostAgentCreateFromRemoteSenderV13);
      expect(
        hostRpcRegistry["host.agent.createFromRemoteSender"][1].latestMinor,
      ).toBe(5);
      expect(
        hostRpcRegistry["host.agent.createFromRemoteSender"][1].versions[4]
          .contract,
      ).toBe(hostAgentCreateFromRemoteSenderV14);
      expect(
        hostRpcRegistry["host.agent.createFromRemoteSender"][1].versions[5]
          .contract,
      ).toBe(hostAgentCreateFromRemoteSenderV15);
    });

    it.each([
      ["omitted", undefined],
      ["null", null],
      ["description", { description: "A focused helper" }],
    ] as const)("accepts the 1.4 bot value when %s", (_label, bot) => {
      const request = {
        ...CREATE_FIELDS,
        senderFacts: GUI_SENDER_FACTS,
        workspaceIntent: null,
        ...(bot === undefined ? {} : { bot }),
      };
      expect(
        hostAgentCreateFromRemoteSenderV14.requestSchema.parse(request),
      ).toEqual(request);
    });

    it.each([
      [3, 3, 3],
      [3, 4, 3],
      [4, 3, 3],
      [4, 4, 4],
      [3, 5, 3],
      [4, 5, 4],
      [5, 3, 3],
      [5, 4, 4],
      [5, 5, 5],
    ] as const)(
      "projects worker calls from 1.%i to 1.%i on 1.%i",
      (from, to, minor) => {
        const method = hostAgentCreateFromRemoteSenderV14.method;
        const registry = hostRpcRegistry[method];
        const client = { major: 1, minor: from };
        const receiver = { major: 1, minor: to } as const;
        const request = {
          ...CREATE_FIELDS,
          senderFacts: GUI_SENDER_FACTS,
          workspaceIntent: null,
        };
        const { onWireVersion, onWirePayload } = prepareRequestPayload(
          registry,
          client,
          receiver,
          request,
          "request-1",
          method,
        );
        expect(onWireVersion).toEqual({ major: 1, minor });
        expect(
          negotiatedVersionMeetsRequirement(
            onWireVersion,
            HOST_AGENT_CREATE_SENDER_TASK_REQUIRED_HOST_VERSION,
          ),
        ).toBe(true);
        expect(
          negotiatedVersionMeetsRequirement(
            onWireVersion,
            HOST_AGENT_CREATE_BOT_REQUIRED_HOST_VERSION,
          ),
        ).toBe(minor >= 4);
        expect(
          negotiatedVersionMeetsRequirement(
            onWireVersion,
            HOST_AGENT_CREATE_BOT_IN_TASK_REQUIRED_HOST_VERSION,
          ),
        ).toBe(minor === 5);
        expect(
          upgradeRequestToVersion(
            registry,
            { major: 1, minor },
            receiver,
            onWirePayload,
          ),
        ).toEqual(request);
        const reply = {
          agentId: "child-1",
          warnings: [],
          admission: { status: "pending" },
        };
        expect(
          decodeResponsePayload(
            registry,
            client,
            onWireVersion,
            reply,
            "request-1",
            method,
          ),
        ).toEqual(reply);
      },
    );

    it.each([
      [4, 5, 4],
      [5, 4, 4],
      [5, 5, 5],
    ] as const)(
      "keeps the bot and both tasks from 1.%i to 1.%i on 1.%i",
      (from, to, minor) => {
        const method = hostAgentCreateFromRemoteSenderV15.method;
        const registry = hostRpcRegistry[method];
        const receiver = { major: 1, minor: to } as const;
        const request = {
          ...CREATE_FIELDS,
          epicId: "epic-2",
          senderFacts: GUI_SENDER_FACTS,
          workspaceIntent: null,
          bot: { description: "Build reports" },
        };
        const { onWireVersion, onWirePayload } = prepareRequestPayload(
          registry,
          { major: 1, minor: from },
          receiver,
          request,
          "request-1",
          method,
        );
        expect(onWireVersion).toEqual({ major: 1, minor });
        expect(
          upgradeRequestToVersion(
            registry,
            { major: 1, minor },
            receiver,
            onWirePayload,
          ),
        ).toEqual(request);
      },
    );

    it("takes a TUI sender's launch tuple and refuses a GUI-only harness there", () => {
      const parsed = hostAgentCreateFromRemoteSenderV13.requestSchema.parse({
        ...CREATE_FIELDS,
        senderFacts: {
          surface: "tui",
          hostId: "host-a",
          harnessId: "codex",
          model: "gpt-5.4",
          reasoningEffort: null,
          agentMode: "regular",
          profileId: null,
        },
        workspaceIntent: null,
      });
      expect(parsed.senderFacts.surface).toBe("tui");
      expect(
        hostAgentCreateFromRemoteSenderV13.requestSchema.safeParse({
          ...CREATE_FIELDS,
          senderFacts: {
            surface: "tui",
            hostId: "host-a",
            harnessId: "grok",
            model: null,
            reasoningEffort: null,
            agentMode: "regular",
            profileId: null,
          },
          workspaceIntent: null,
        }).success,
      ).toBe(false);
    });

    it("keeps the settings tuple whole - a partial one is not a settings write", () => {
      expect(
        hostAgentCreateFromRemoteSenderV13.requestSchema.safeParse({
          ...CREATE_FIELDS,
          senderFacts: {
            surface: "gui",
            hostId: "host-a",
            settings: {
              harnessId: "claude",
              model: "claude-sonnet-4-5",
              permissionMode: "full_access",
              reasoningEffort: null,
              agentMode: "regular",
            },
          },
          workspaceIntent: null,
        }).success,
      ).toBe(false);
    });

    it("returns the created agent id and its warnings", () => {
      expect(
        hostAgentCreateFromRemoteSenderV13.responseSchema.parse({
          agentId: "child-1",
          warnings: [],
          admission: { status: "pending" },
        }).agentId,
      ).toBe("child-1");
    });

    describe("admission", () => {
      const CREATED_RECORD = {
        taskId: "epic-1",
        chatId: "child-1",
        ownerUserId: "user-1",
        ownerHostId: "host-b",
        tenantKind: "chat",
        createdAt: 1_700_000_000_000,
        visibility: "private",
        metadataRevision: 3,
        title: null,
        isTitleEditedByUser: false,
        parentChatId: null,
        isArchived: false,
        archiveChangedAt: null,
        runSettingsSummary: null,
        metadataUpdatedAt: 1_700_000_000_500,
        head: null,
      } as const;
      it("round-trips optional creator metadata on admitted records", () => {
        const record = {
          ...CREATED_RECORD,
          description: "A focused helper",
          creatorUserId: "user-1",
        } as const;
        expect(
          hostAgentCreateFromRemoteSenderV14.responseSchema.parse({
            agentId: "child-1",
            warnings: [],
            admission: { status: "admitted", record },
          }).admission,
        ).toEqual({ status: "admitted", record });
        expect(
          hostAgentCreateFromRemoteSenderV14.responseSchema.parse({
            agentId: "child-1",
            warnings: [],
            admission: {
              status: "admitted",
              record: { ...CREATED_RECORD, creatorUserId: null },
            },
          }).admission,
        ).toEqual({
          status: "admitted",
          record: { ...CREATED_RECORD, creatorUserId: null },
        });
      });

      it.each([null, ""])(
        "refuses an admitted description of %j",
        (description) => {
          expect(
            hostAgentCreateFromRemoteSenderV14.responseSchema.safeParse({
              agentId: "child-1",
              warnings: [],
              admission: {
                status: "admitted",
                record: { ...CREATED_RECORD, description },
              },
            }).success,
          ).toBe(false);
        },
      );

      it("parses an admitted reply with its record and a pending reply", () => {
        const schema = hostAgentCreateFromRemoteSenderV13.responseSchema;
        expect(
          schema.parse({
            agentId: "child-1",
            warnings: [],
            admission: { status: "admitted", record: CREATED_RECORD },
          }).admission,
        ).toEqual({ status: "admitted", record: CREATED_RECORD });
        expect(
          schema.parse({
            agentId: "child-1",
            warnings: [],
            admission: { status: "pending" },
          }).admission,
        ).toEqual({ status: "pending" });
      });

      const VALID_HEAD = {
        headSha256: "a".repeat(64),
        throughRecordSeq: 4,
        publishedAt: 1_700_000_000_400,
      } as const;

      it("parses an admitted record that carries a valid head", () => {
        const record = { ...CREATED_RECORD, head: VALID_HEAD };
        expect(
          hostAgentCreateFromRemoteSenderV13.responseSchema.parse({
            agentId: "child-1",
            warnings: [],
            admission: { status: "admitted", record },
          }).admission,
        ).toEqual({ status: "admitted", record });
      });

      it.each([
        ["head.publishedAt -1", { head: { ...VALID_HEAD, publishedAt: -1 } }],
        ["head.publishedAt 0.5", { head: { ...VALID_HEAD, publishedAt: 0.5 } }],
        ["createdAt 0.5", { createdAt: 0.5 }],
        ["metadataUpdatedAt -1", { metadataUpdatedAt: -1 }],
        ["archiveChangedAt 0.5", { archiveChangedAt: 0.5 }],
      ])("refuses an admitted reply whose record has %s", (_name, override) => {
        expect(
          hostAgentCreateFromRemoteSenderV13.responseSchema.safeParse({
            agentId: "child-1",
            warnings: [],
            admission: {
              status: "admitted",
              record: { ...CREATED_RECORD, ...override },
            },
          }).success,
        ).toBe(false);
      });

      it("refuses an admitted reply that carries no record", () => {
        expect(
          hostAgentCreateFromRemoteSenderV13.responseSchema.safeParse({
            agentId: "child-1",
            warnings: [],
            admission: { status: "admitted" },
          }).success,
        ).toBe(false);
      });

      describe("sender task and chat kind", () => {
        const baseRequest = {
          ...CREATE_FIELDS,
          senderFacts: GUI_SENDER_FACTS,
          workspaceIntent: null,
        } as const;

        it("carries the sender's task", () => {
          expect(
            hostAgentCreateFromRemoteSenderV13.requestSchema.parse({
              ...baseRequest,
              senderTaskId: "epic-0",
            }).senderTaskId,
          ).toBe("epic-0");
        });

        it("refuses a request that names no sender task", () => {
          const { senderTaskId: _senderTaskId, ...withoutSenderTask } =
            baseRequest;
          expect(
            hostAgentCreateFromRemoteSenderV13.requestSchema.safeParse(
              withoutSenderTask,
            ).success,
          ).toBe(false);
          expect(
            hostAgentCreateFromRemoteSenderV13.requestSchema.safeParse({
              ...baseRequest,
              senderTaskId: null,
            }).success,
          ).toBe(false);
        });

        it("carries the admitted record's kind", () => {
          const reply = {
            agentId: "child-1",
            warnings: [],
            admission: {
              status: "admitted",
              record: { ...CREATED_RECORD, chatKind: "bot" },
            },
          } as const;
          expect(
            hostAgentCreateFromRemoteSenderV13.responseSchema.parse(reply)
              .admission,
          ).toEqual(reply.admission);
          expect(
            hostAgentCreateFromRemoteSenderV13.responseSchema.safeParse({
              ...reply,
              admission: {
                status: "admitted",
                record: { ...CREATED_RECORD, chatKind: "person" },
              },
            }).success,
          ).toBe(false);
        });

        it("refuses a reply that names no admission", () => {
          expect(
            hostAgentCreateFromRemoteSenderV13.responseSchema.safeParse({
              agentId: "child-1",
              warnings: [],
            }).success,
          ).toBe(false);
          expect(
            hostAgentCreateFromRemoteSenderV13.responseSchema.safeParse({
              agentId: "child-1",
              warnings: [],
              admission: null,
            }).success,
          ).toBe(false);
        });
      });
    });
  });
});

describe("file copy link evidence across minor versions", () => {
  const v10 = { major: 1, minor: 0 } as const;
  const v11 = { major: 1, minor: 1 } as const;
  const enumerate = hostRpcRegistry["host.fileTransfer.enumerate"];
  const status = hostRpcRegistry["host.fileCopy.status"];
  const link = {
    kind: "symlink",
    relativePath: "dir/link",
    target: "../target",
    mode: 0o777,
    mtimeMs: 42,
    safety: "safe",
  };
  const progress = { filesCompleted: 1, bytesTransferred: 3 };
  const manifest = {
    summary: {
      filesCopied: 1,
      directoriesCreated: 1,
      symlinksCreated: 1,
      bytesCopied: 3,
      replacements: 0,
      skippedExisting: 0,
    },
    failureCount: 0,
    failures: [],
    failuresOmitted: 0,
    skippedUnsafeSymlinkCount: 0,
    skippedUnsafeSymlinks: [],
    skippedUnsafeSymlinksOmitted: 0,
  };
  const warning = {
    relativePath: link.relativePath,
    reason: "ambiguous-target",
  };
  const unavailable = {
    linkWarningCoverage: "unavailable",
    linkWarningCount: 0,
    linkWarnings: [],
    linkWarningsOmitted: 0,
  };

  it("keeps both 1.0 request shapes on either side of a 1.1 call", () => {
    const page = {
      epicId: "task",
      sourcePath: "/tree",
      exclude: ["tmp"],
      cursor: "after-dir",
    };
    const job = { jobId: "copy" };
    const { optionalManifest } = splitConnectionManifest(
      hostRpcRegistry,
      RELEASED_FLOOR_METHOD_NAMES,
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    const pageVersion = optionalManifest[hostFileTransferEnumerateV11.method];
    const statusVersion = optionalManifest[hostFileCopyStatusV11.method];
    expect(pageVersion).toMatchObject(v11);
    expect(statusVersion).toMatchObject(v11);
    expect(upgradeRequestToVersion(enumerate, v10, v11, page)).toEqual(page);
    expect(upgradeRequestToVersion(status, v10, v11, job)).toEqual(job);
    expect(
      prepareRequestPayload(
        enumerate,
        pageVersion,
        v10,
        page,
        "req",
        hostFileTransferEnumerateV11.method,
      ),
    ).toEqual({
      onWireVersion: v10,
      onWirePayload: page,
    });
    expect(
      prepareRequestPayload(
        status,
        statusVersion,
        v10,
        job,
        "req",
        hostFileCopyStatusV11.method,
      ),
    ).toEqual({
      onWireVersion: v10,
      onWirePayload: job,
    });
  });

  it("keeps spelling, source verdict, modes and pagination when evidence is lost", () => {
    const directory = {
      kind: "directory",
      relativePath: "dir",
      mode: 0o700,
      mtimeMs: 42,
    };
    const literal = { ...link, relativePath: "dir/literal", target: "a\\b" };
    const skipped = {
      ...link,
      relativePath: "dir/out",
      target: "..\\..\\outside",
      safety: "unsafe",
    };
    const page = {
      entries: [
        directory,
        {
          ...link,
          targetFormat: "native-relative",
          nativeLinkType: "directory",
        },
        { ...literal, targetFormat: "literal" },
        { ...skipped, targetFormat: "unknown" },
      ],
      nextCursor: "next",
    };
    const live = enumerate[1].versions[1].contract.responseSchema.parse(page);
    expect(
      decodeResponsePayload<unknown>(
        enumerate,
        v11,
        v11,
        live,
        "req",
        hostFileTransferEnumerateV11.method,
      ),
    ).toEqual(page);
    const legacy = hostFileTransferEnumerateV10.responseSchema.parse(live);
    expect(legacy).toEqual({
      entries: [directory, link, literal, skipped],
      nextCursor: "next",
    });
    const decoded = decodeResponsePayload<unknown>(
      enumerate,
      v11,
      v10,
      legacy,
      "req",
      hostFileTransferEnumerateV11.method,
    );
    expect(hostFileTransferEnumerateV11.responseSchema.parse(decoded)).toEqual({
      entries: [
        directory,
        ...[link, literal, skipped].map((entry) => ({
          ...entry,
          targetFormat: "unknown",
        })),
      ],
      nextCursor: "next",
    });
  });

  it("accepts canonical file targets and refuses contradictory evidence", () => {
    const native = {
      ...link,
      targetFormat: "native-relative",
      nativeLinkType: "file",
    };
    const schema = hostFileTransferEnumerateV11.responseSchema;
    const page = {
      entries: [
        native,
        { ...link, targetFormat: "native-relative", target: ".././a//b" },
      ],
      nextCursor: null,
    };
    expect(schema.parse(page)).toEqual(page);
    for (const entry of [
      link,
      { ...native, safety: "unsafe" },
      { ...native, targetFormat: "literal" },
      { ...native, targetFormat: "unknown" },
      { ...native, nativeLinkType: "dir" },
      ...[
        "",
        "/path",
        "C:relative",
        "d:/path",
        "..\\target",
        "\\\\host\\share",
      ].map((target) => ({ ...native, target })),
    ]) {
      expect(
        schema.safeParse({ entries: [entry], nextCursor: null }).success,
      ).toBe(false);
    }
  });

  it.each([
    { state: "completed" },
    { state: "cancelled" },
    {
      state: "failed",
      reason: { operation: "enumerate", message: "source unavailable" },
    },
  ])(
    "preserves $state with both warnings for one link and marks 1.0 coverage unavailable",
    (terminal) => {
      const result = {
        ...terminal,
        progress,
        manifest: {
          ...manifest,
          linkWarningCoverage: "reported",
          linkWarningCount: 2,
          linkWarnings: [warning, { ...warning, reason: "unknown-link-type" }],
          linkWarningsOmitted: 0,
        },
      };
      const live = status[1].versions[1].contract.responseSchema.parse(result);
      expect(
        decodeResponsePayload<unknown>(
          status,
          v11,
          v11,
          live,
          "req",
          hostFileCopyStatusV11.method,
        ),
      ).toEqual(result);
      const legacy = hostFileCopyStatusV10.responseSchema.parse(live);
      expect(legacy).toEqual({ ...terminal, progress, manifest });
      const decoded = decodeResponsePayload<unknown>(
        status,
        v11,
        v10,
        legacy,
        "req",
        hostFileCopyStatusV11.method,
      );
      expect(hostFileCopyStatusV11.responseSchema.parse(decoded)).toEqual({
        ...terminal,
        progress,
        manifest: { ...manifest, ...unavailable },
      });
    },
  );

  it("adds no manifest until the job has a terminal result", () => {
    for (const result of [
      { state: "queued", progress },
      { state: "running", progress },
      { state: "unknown-job" },
    ]) {
      expect(
        decodeResponsePayload<unknown>(
          status,
          v11,
          v10,
          result,
          "req",
          hostFileCopyStatusV11.method,
        ),
      ).toEqual(result);
    }
  });

  it("requires a complete bounded sample with exact counts and honest coverage", () => {
    const empty = {
      ...manifest,
      ...unavailable,
      linkWarningCoverage: "reported",
    };
    expect(hostFileCopyManifestSchema.parse(empty)).toEqual(empty);
    const sample = {
      ...empty,
      linkWarningCount: HOST_FILE_COPY_MANIFEST_ITEM_LIMIT + 1,
      linkWarnings: Array.from(
        { length: HOST_FILE_COPY_MANIFEST_ITEM_LIMIT },
        () => warning,
      ),
      linkWarningsOmitted: 1,
    };
    expect(hostFileCopyManifestSchema.parse(sample)).toEqual(sample);
    for (const invalid of [
      manifest,
      { ...manifest, linkWarnings: [] },
      { ...sample, linkWarningCoverage: "unavailable" },
      { ...sample, linkWarningsOmitted: 0 },
      {
        ...sample,
        linkWarnings: [...sample.linkWarnings, warning],
        linkWarningsOmitted: 0,
      },
      {
        ...empty,
        linkWarningCount: 1,
        linkWarnings: [{ ...warning, reason: "other" }],
      },
      {
        ...empty,
        linkWarningCount: 1,
        linkWarnings: [
          {
            ...warning,
            relativePath: "a".repeat(
              HOST_FILE_COPY_MANIFEST_PATH_MAX_LENGTH + 1,
            ),
          },
        ],
      },
    ]) {
      expect(hostFileCopyManifestSchema.safeParse(invalid).success).toBe(false);
    }
  });
});

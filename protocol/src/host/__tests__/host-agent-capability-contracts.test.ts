import { describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import { upgradeResponseToVersion } from "@traycer/protocol/framework/versioned-rpc";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import { agentArchiveV10 } from "@traycer/protocol/host/agent/archive";
import {
  HOST_FILE_COPY_MANIFEST_PATH_MAX_LENGTH,
  HOST_FILE_TRANSFER_MAX_CHUNK_BASE64_CHARS,
  HOST_FILE_TRANSFER_MAX_CHUNK_BYTES,
  HOST_FILE_TRANSFER_UNREADABLE_MESSAGE_MAX_LENGTH,
  hostAgentCreateFromRemoteSenderV10,
  hostAgentCreateFromRemoteSenderV11,
  hostAgentCreateFromRemoteSenderV12,
  hostAgentCreateFromRemoteSenderV13,
  hostAgentCreateFromRemoteSenderUpgradeV10ToV11,
  hostFileCopyCancelV10,
  hostFileCopyFailureSchema,
  hostFileCopyManifestSchema,
  hostFileCopySkippedUnsafeSymlinkSchema,
  hostFileCopyStartV10,
  hostFileCopyStatusV10,
  hostFileTransferCloseV10,
  hostFileTransferEnumerateV10,
  hostFileTransferOpenV10,
  hostFileTransferReadChunkV10,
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
  hostFileTransferReadChunkV10.method,
  hostFileTransferCloseV10.method,
  hostAgentCreateFromRemoteSenderV10.method,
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

  describe("host.agent.createFromRemoteSender", () => {
    const CREATE_FIELDS = {
      senderAgentId: "sender-agent",
      epicId: "epic-1",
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
      const parsed = hostAgentCreateFromRemoteSenderV10.requestSchema.parse({
        ...CREATE_FIELDS,
        senderFacts: GUI_SENDER_FACTS,
        workspaceIntent: null,
      });
      expect(parsed.epicId).toBe("epic-1");
      expect(parsed.senderAgentId).toBe("sender-agent");
    });

    it("encodes the folderless intent the released create params cannot", () => {
      expect(
        hostAgentCreateFromRemoteSenderV10.requestSchema.parse({
          ...CREATE_FIELDS,
          senderFacts: GUI_SENDER_FACTS,
          workspaceIntent: "folderless",
        }).workspaceIntent,
      ).toBe("folderless");
      expect(
        hostAgentCreateFromRemoteSenderV10.requestSchema.safeParse({
          ...CREATE_FIELDS,
          senderFacts: GUI_SENDER_FACTS,
          workspaceIntent: "inherit",
        }).success,
      ).toBe(false);
    });

    it("requires the sender facts - a bare create request is not this verb", () => {
      expect(
        hostAgentCreateFromRemoteSenderV10.requestSchema.safeParse({
          ...CREATE_FIELDS,
          workspaceIntent: null,
        }).success,
      ).toBe(false);
    });

    it("keeps v1.0 frozen and carries a named service tier on v1.1", () => {
      const baseRequest = {
        ...CREATE_FIELDS,
        senderFacts: GUI_SENDER_FACTS,
        workspaceIntent: null,
      } as const;
      const v10Request =
        hostAgentCreateFromRemoteSenderV10.requestSchema.parse(baseRequest);

      expect(
        hostAgentCreateFromRemoteSenderV10.requestSchema.parse({
          ...baseRequest,
          serviceTier: "ultrafast",
        }),
      ).not.toHaveProperty("serviceTier");
      expect(
        hostAgentCreateFromRemoteSenderV11.requestSchema.parse({
          ...baseRequest,
          serviceTier: "ultrafast",
        }).serviceTier,
      ).toBe("ultrafast");
      expect(
        hostAgentCreateFromRemoteSenderV11.requestSchema.parse({
          ...baseRequest,
          serviceTier: null,
        }).serviceTier,
      ).toBeNull();
      expect(
        hostAgentCreateFromRemoteSenderUpgradeV10ToV11.upgradeRequest(
          v10Request,
        ),
      ).toEqual(v10Request);
      expect(
        hostRpcRegistry["host.agent.createFromRemoteSender"][1].latestMinor,
      ).toBe(3);
      expect(
        hostRpcRegistry["host.agent.createFromRemoteSender"][1].versions[1]
          .contract,
      ).toBe(hostAgentCreateFromRemoteSenderV11);
      expect(
        hostRpcRegistry["host.agent.createFromRemoteSender"][1].versions[2]
          .contract,
      ).toBe(hostAgentCreateFromRemoteSenderV12);
    });

    it("takes a TUI sender's launch tuple and refuses a GUI-only harness there", () => {
      const parsed = hostAgentCreateFromRemoteSenderV10.requestSchema.parse({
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
        hostAgentCreateFromRemoteSenderV10.requestSchema.safeParse({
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
        hostAgentCreateFromRemoteSenderV10.requestSchema.safeParse({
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
        hostAgentCreateFromRemoteSenderV10.responseSchema.parse({
          agentId: "child-1",
          warnings: [],
        }).agentId,
      ).toBe("child-1");
    });

    describe("v1.2 admission", () => {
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
        roleClaims: [],
        head: null,
      } as const;
      const V11 = { major: 1, minor: 1 } as const;
      const V12 = { major: 1, minor: 2 } as const;

      it("parses an admitted reply with its record and a pending reply", () => {
        const schema = hostAgentCreateFromRemoteSenderV12.responseSchema;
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
          hostAgentCreateFromRemoteSenderV12.responseSchema.parse({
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
          hostAgentCreateFromRemoteSenderV12.responseSchema.safeParse({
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
          hostAgentCreateFromRemoteSenderV12.responseSchema.safeParse({
            agentId: "child-1",
            warnings: [],
            admission: { status: "admitted" },
          }).success,
        ).toBe(false);
      });

      it("reads admission null on an old owner's v1.1 reply upgraded through the registry", () => {
        const v11Reply =
          hostAgentCreateFromRemoteSenderV11.responseSchema.parse({
            agentId: "child-1",
            warnings: ["w"],
          });
        expect(
          upgradeResponseToVersion(
            hostRpcRegistry["host.agent.createFromRemoteSender"],
            V11,
            V12,
            v11Reply,
          ),
        ).toEqual({ agentId: "child-1", warnings: ["w"], admission: null });
      });

      it("drops admission when an old caller parses a v1.2 reply with its v1.1 schema", () => {
        expect(
          hostAgentCreateFromRemoteSenderV11.responseSchema.parse({
            agentId: "child-1",
            warnings: [],
            admission: { status: "admitted", record: CREATED_RECORD },
          }),
        ).toEqual({ agentId: "child-1", warnings: [] });
      });

      describe("v1.3 sender task and chat kind", () => {
        const V13 = { major: 1, minor: 3 } as const;
        const baseRequest = {
          ...CREATE_FIELDS,
          senderFacts: GUI_SENDER_FACTS,
          workspaceIntent: null,
        } as const;

        it("carries the sender's task on v1.3 only", () => {
          expect(
            hostAgentCreateFromRemoteSenderV13.requestSchema.parse({
              ...baseRequest,
              senderTaskId: "epic-0",
            }).senderTaskId,
          ).toBe("epic-0");
          expect(
            hostAgentCreateFromRemoteSenderV12.requestSchema.parse({
              ...baseRequest,
              senderTaskId: "epic-0",
            }),
          ).not.toHaveProperty("senderTaskId");
        });

        it("carries the admitted record's kind on v1.3 only", () => {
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
            hostAgentCreateFromRemoteSenderV12.responseSchema.parse(reply)
              .admission,
          ).toEqual({ status: "admitted", record: CREATED_RECORD });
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

        it("reads a v1.2 owner's admitted record as one without a kind", () => {
          const v12Reply =
            hostAgentCreateFromRemoteSenderV12.responseSchema.parse({
              agentId: "child-1",
              warnings: [],
              admission: { status: "admitted", record: CREATED_RECORD },
            });
          expect(
            upgradeResponseToVersion(
              hostRpcRegistry["host.agent.createFromRemoteSender"],
              V12,
              V13,
              v12Reply,
            ),
          ).toEqual({
            agentId: "child-1",
            warnings: [],
            admission: { status: "admitted", record: CREATED_RECORD },
          });
        });
      });
    });
  });
});

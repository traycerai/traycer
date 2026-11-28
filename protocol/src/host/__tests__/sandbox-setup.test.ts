import { describe, expect, it } from "vitest";
import {
  buildConnectionManifest,
  selectConnectionManifestForPeer,
  SERVES_EVERY_INSTALLED_MAJOR,
  splitConnectionManifest,
  checkCompatibility,
} from "@traycer/protocol/framework/index";
import {
  buildStreamManifest,
  checkStreamMethodCompatibility,
} from "@traycer/protocol/framework/stream-compat";
import {
  hostRpcRegistry,
  hostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import {
  SANDBOX_SETUP_HANDOVER_BUILD_LOG_MAX_CHARS,
  SANDBOX_SETUP_HANDOVER_SCRIPT_MAX_CHARS,
  SANDBOX_SETUP_SCRIPT_PATCH_MAX_CHARS,
  sandboxSetupCurrentChatV10,
  sandboxSetupStartRequestSchema,
  sandboxSetupStartResponseSchema,
  sandboxSetupSubscribeOpenRequestSchema,
  sandboxSetupSubscribeServerFrameSchema,
  sandboxSetupVersionActionRequestSchema,
} from "../sandbox-setup";
import {
  desktop154SandboxSetupCatalog,
  sandboxSetupChat,
  sandboxSetupHiddenPanel,
  sandboxSetupPanel,
  sandboxSetupQuestions,
  sandboxSetupSettingsHandover,
  sandboxSetupStartRequests,
  sandboxSetupStartResults,
  sandboxSetupTaskCards,
  sandboxSetupTaskFrames,
  sandboxSetupToolSwitch,
  sandboxSetupVersionActions,
  sandboxSetupRunningCard,
  sandboxSetupVersionId,
  sandboxSetupContinueOffer,
  sandboxSetupOtherPersonBusyOffer,
  sandboxSetupOutOfDateVersionFrames,
  sandboxSetupPickerSettings,
  sandboxSetupBaseVersionId,
  sandboxSetupOfferCardSchemaPreOriginChat,
  sandboxSetupOfferStartRequestSchemaPreOriginChat,
  sandboxSetupOriginChatFixtures,
  sandboxSetupReviewViews,
  sandboxSetupScriptChangePanels,
} from "./__fixtures__/sandbox-setup";

describe("sandbox setup frames", () => {
  it("carries offer picker presence and absence through setupChat", () => {
    const withoutPicker = sandboxSetupSubscribeServerFrameSchema.parse(
      sandboxSetupTaskFrames.offerWithoutSetupChat,
    );
    const withPicker = sandboxSetupSubscribeServerFrameSchema.parse(
      sandboxSetupTaskFrames.offerWithSetupChat,
    );

    expect(withoutPicker).toMatchObject({ state: { setupChat: null } });
    expect(withPicker).toMatchObject({
      state: { setupChat: sandboxSetupChat },
    });
  });

  it("shows the same question on the running task card and setup panel", () => {
    const task = sandboxSetupSubscribeServerFrameSchema.parse(
      sandboxSetupTaskFrames.runningWithQuestion,
    );
    const panel = sandboxSetupSubscribeServerFrameSchema.parse({
      kind: "setup",
      hasBinaryPayload: false,
      state: sandboxSetupPanel,
    });

    expect(task).toMatchObject({
      state: {
        cards: [
          {
            kind: "running",
            progress: { question: sandboxSetupQuestions.ordinary },
          },
        ],
      },
    });
    expect(panel).toMatchObject({
      kind: "setup",
      state: {
        card: {
          kind: "running",
          progress: { question: sandboxSetupQuestions.ordinary },
        },
      },
    });
  });

  it("parses the waiting author frame and strips author/chat fields from the review card", () => {
    const author = sandboxSetupSubscribeServerFrameSchema.parse(
      sandboxSetupReviewViews.authorWaitingApproval,
    );
    const editor = sandboxSetupSubscribeServerFrameSchema.parse(
      sandboxSetupReviewViews.editorReviewInput,
    );

    expect(author).toEqual(sandboxSetupReviewViews.authorWaitingApproval);
    expect(editor).toEqual(sandboxSetupReviewViews.editorReview);
  });

  it("rejects chat-linked cards when the viewer chat is foreign or absent", () => {
    const authorFrame = sandboxSetupReviewViews.authorWaitingApproval;
    for (const foreignSetupChat of [
      { ...sandboxSetupChat, chatId: "other-viewer-chat" },
      { ...sandboxSetupChat, epicId: "other-viewer-epic" },
    ]) {
      expect(
        sandboxSetupSubscribeServerFrameSchema.safeParse({
          ...authorFrame,
          state: { ...authorFrame.state, setupChat: foreignSetupChat },
        }).success,
      ).toBe(false);
    }
    expect(
      sandboxSetupSubscribeServerFrameSchema.safeParse({
        ...authorFrame,
        state: { ...authorFrame.state, setupChat: null },
      }).success,
    ).toBe(false);
  });

  it("accepts ordinary, secret, and tool-version question actions", () => {
    for (const question of Object.values(sandboxSetupQuestions)) {
      expect(
        sandboxSetupSubscribeServerFrameSchema.safeParse({
          kind: "task",
          hasBinaryPayload: false,
          state: {
            setupChat: sandboxSetupChat,
            cards: [
              {
                ...sandboxSetupRunningCard,
                progress: { ...sandboxSetupRunningCard.progress, question },
              },
            ],
            toolSwitches: [],
          },
        }).success,
      ).toBe(true);
    }
  });

  it("represents every check result and secrets as presence only", () => {
    const parsedPanel = sandboxSetupSubscribeServerFrameSchema.parse({
      kind: "setup",
      hasBinaryPayload: false,
      state: sandboxSetupPanel,
    });
    expect(parsedPanel).toMatchObject({
      state: {
        checks: [
          { result: "running" },
          { result: "passed" },
          { result: "failed" },
          { result: "skipped" },
        ],
        secrets: [
          { name: "NPM_TOKEN", set: false },
          { name: "DEPLOY_TOKEN", set: true },
        ],
      },
    });
  });

  it("parses creator script changes for the exact version, first setup additions, and absence", () => {
    for (const panel of [
      sandboxSetupScriptChangePanels.exactVersion,
      sandboxSetupScriptChangePanels.firstSetupAdditions,
      sandboxSetupScriptChangePanels.withoutScriptChange,
    ]) {
      expect(
        sandboxSetupSubscribeServerFrameSchema.parse({
          kind: "setup",
          hasBinaryPayload: false,
          state: panel,
        }),
      ).toEqual({ kind: "setup", hasBinaryPayload: false, state: panel });
    }
  });

  it("accepts a full-size LF-heavy complete rewrite as one hunk", () => {
    const scriptChars = SANDBOX_SETUP_HANDOVER_SCRIPT_MAX_CHARS;
    // Represents replacing N LF-only lines with N/2 lines containing x.
    const patch =
      `--- a/.sandbox/setup.sh\n+++ b/.sandbox/setup.sh\n` +
      `@@ -1,${scriptChars} +1,${scriptChars / 2} @@\n` +
      "-\n".repeat(scriptChars) +
      "+x\n".repeat(scriptChars / 2);

    expect(patch.length).toBeGreaterThan(2 * scriptChars + 256);
    const parsed = sandboxSetupSubscribeServerFrameSchema.safeParse({
      kind: "setup",
      hasBinaryPayload: false,
      state: {
        ...sandboxSetupScriptChangePanels.exactVersion,
        scriptChange: {
          versionId: sandboxSetupVersionId,
          patch,
        },
      },
    });

    expect(parsed.success).toBe(true);
  });

  it("accepts a full-size zero-context rewrite with separated hunks", () => {
    const hunkCount = Math.floor(SANDBOX_SETUP_HANDOVER_SCRIPT_MAX_CHARS / 3);
    // Represents changing the odd-numbered lines in `a\n\n` groups to `b`.
    const patchBatches: string[] = [];
    let batch: string[] = [];
    const hunksPerBatch = 4096;

    for (let index = 0; index < hunkCount; index += 1) {
      const line = 2 * index + 1;
      batch.push(`@@ -${line} +${line} @@\n-a\n+b\n`);
      if (batch.length === hunksPerBatch) {
        patchBatches.push(batch.join(""));
        batch = [];
      }
    }
    if (batch.length > 0) patchBatches.push(batch.join(""));
    const patch =
      "--- a/.sandbox/setup.sh\n+++ b/.sandbox/setup.sh\n" +
      patchBatches.join("");
    patchBatches.length = 0;

    expect(patch.length).toBeGreaterThan(
      4 * SANDBOX_SETUP_HANDOVER_SCRIPT_MAX_CHARS + 256,
    );
    const parsed = sandboxSetupSubscribeServerFrameSchema.safeParse({
      kind: "setup",
      hasBinaryPayload: false,
      state: {
        ...sandboxSetupScriptChangePanels.exactVersion,
        scriptChange: {
          versionId: sandboxSetupVersionId,
          patch,
        },
      },
    });

    expect(parsed.success).toBe(true);
  });

  it("rejects script patches above the wire ceiling and patches unrelated to the panel card", () => {
    const validPanel = sandboxSetupScriptChangePanels.exactVersion;
    const oversized = sandboxSetupSubscribeServerFrameSchema.safeParse({
      kind: "setup",
      hasBinaryPayload: false,
      state: {
        ...validPanel,
        scriptChange: {
          versionId: sandboxSetupVersionId,
          patch: "x".repeat(SANDBOX_SETUP_SCRIPT_PATCH_MAX_CHARS + 1),
        },
      },
    });
    const mismatchedVersion = {
      ...validPanel,
      scriptChange: {
        ...validPanel.scriptChange,
        versionId: sandboxSetupBaseVersionId,
      },
    };
    const runningCard = {
      ...validPanel,
      card: sandboxSetupRunningCard,
    };
    const noCard = { ...validPanel, card: null };

    expect(oversized.success).toBe(false);
    for (const panel of [mismatchedVersion, runningCard, noCard]) {
      expect(
        sandboxSetupSubscribeServerFrameSchema.safeParse({
          kind: "setup",
          hasBinaryPayload: false,
          state: panel,
        }).success,
      ).toBe(false);
    }
  });

  it("covers approved and tool updates", () => {
    const state = sandboxSetupSubscribeServerFrameSchema.parse({
      kind: "task",
      hasBinaryPayload: false,
      state: {
        setupChat: sandboxSetupChat,
        cards: [sandboxSetupTaskCards.approved],
        toolSwitches: [sandboxSetupToolSwitch],
      },
    });
    expect(state).toMatchObject({
      state: {
        cards: [{ kind: "approved" }],
        toolSwitches: [
          {
            changes: [{ tool: "node", previous: "20.0.0", current: "22.0.0" }],
          },
        ],
      },
    });
  });

  it("keeps Continue offer context person-read and sends only its linked version context", () => {
    const offer = sandboxSetupSubscribeServerFrameSchema.parse(
      sandboxSetupContinueOffer.frame,
    );
    const request = sandboxSetupStartRequestSchema.parse(
      sandboxSetupContinueOffer.hostAction,
    );

    expect(offer).toMatchObject({ state: { cards: [{ kind: "offer" }] } });
    expect(request.source).toEqual({
      kind: "continue",
      ...sandboxSetupContinueOffer.personRead,
    });
  });

  it("keeps the offer visible while another person's setup is already running", () => {
    expect(
      sandboxSetupSubscribeServerFrameSchema.parse(
        sandboxSetupOtherPersonBusyOffer.frame,
      ),
    ).toMatchObject({ state: { setupChat: null, cards: [{ kind: "offer" }] } });
    expect(
      sandboxSetupStartRequestSchema.parse(
        sandboxSetupOtherPersonBusyOffer.hostAction,
      ),
    ).toEqual(sandboxSetupOtherPersonBusyOffer.hostAction);
    expect(
      sandboxSetupStartResponseSchema.parse(
        sandboxSetupOtherPersonBusyOffer.hostResult,
      ),
    ).toEqual({ kind: "refused", code: "setup_already_running" });
  });

  it("links ready, waiting, and out-of-date frames to the same version", () => {
    const frames = sandboxSetupOutOfDateVersionFrames.map((frame) =>
      sandboxSetupSubscribeServerFrameSchema.parse(frame),
    );
    expect(frames).toMatchObject([
      { state: { cards: [{ kind: "ready", versionId: expect.any(String) }] } },
      {
        state: { cards: [{ kind: "waiting", versionId: expect.any(String) }] },
      },
      {
        state: {
          cards: [{ kind: "out-of-date", versionId: expect.any(String) }],
        },
      },
    ]);
    const versionIds = frames.flatMap((frame) =>
      frame.kind === "task" && frame.state !== null
        ? frame.state.cards.flatMap((card) =>
            "versionId" in card ? [card.versionId] : [],
          )
        : [],
    );
    expect(versionIds).toEqual([
      sandboxSetupVersionId,
      sandboxSetupVersionId,
      sandboxSetupVersionId,
    ]);
  });

  it("clears hidden and unavailable task and panel views", () => {
    expect(
      sandboxSetupSubscribeServerFrameSchema.parse(
        sandboxSetupTaskFrames.unavailable,
      ),
    ).toEqual(sandboxSetupTaskFrames.unavailable);
    expect(
      sandboxSetupSubscribeServerFrameSchema.parse({
        kind: "setup",
        hasBinaryPayload: false,
        state: sandboxSetupHiddenPanel,
      }),
    ).toMatchObject({ kind: "setup", state: { card: null } });
    expect(
      sandboxSetupSubscribeServerFrameSchema.parse({
        kind: "setup",
        hasBinaryPayload: false,
        state: null,
      }),
    ).toEqual({ kind: "setup", hasBinaryPayload: false, state: null });
  });
});

describe("sandbox setup actions and return branches", () => {
  it("round-trips optional origin chat links with the prior unlinked contract", () => {
    const linkedOffer = sandboxSetupOriginChatFixtures.linkedOffer;
    const linkedStartRequest =
      sandboxSetupOriginChatFixtures.linkedStartRequest;
    const unlinkedOffer = sandboxSetupOriginChatFixtures.unlinkedOffer;
    const unlinkedSettingsStartRequest =
      sandboxSetupOriginChatFixtures.unlinkedSettingsStartRequest;
    const taskFrame = (card: typeof linkedOffer | typeof unlinkedOffer) => ({
      kind: "task" as const,
      hasBinaryPayload: false as const,
      state: { setupChat: null, cards: [card], toolSwitches: [] },
    });

    expect(
      sandboxSetupSubscribeServerFrameSchema.parse(taskFrame(linkedOffer)),
    ).toEqual({
      kind: "task",
      hasBinaryPayload: false,
      state: { setupChat: null, cards: [linkedOffer], toolSwitches: [] },
    });
    expect(sandboxSetupStartRequestSchema.parse(linkedStartRequest)).toEqual(
      linkedStartRequest,
    );

    const previousOffer =
      sandboxSetupOfferCardSchemaPreOriginChat.parse(linkedOffer);
    const previousStartRequest =
      sandboxSetupOfferStartRequestSchemaPreOriginChat.parse(
        linkedStartRequest,
      );
    expect(previousOffer).toEqual(unlinkedOffer);
    expect(previousStartRequest).toEqual(sandboxSetupStartRequests.offer);

    expect(
      sandboxSetupSubscribeServerFrameSchema.parse(taskFrame(previousOffer)),
    ).toEqual({
      kind: "task",
      hasBinaryPayload: false,
      state: { setupChat: null, cards: [unlinkedOffer], toolSwitches: [] },
    });
    expect(sandboxSetupStartRequestSchema.parse(previousStartRequest)).toEqual(
      previousStartRequest,
    );
    expect(
      sandboxSetupStartRequestSchema.parse(unlinkedSettingsStartRequest),
    ).toEqual(unlinkedSettingsStartRequest);
  });

  it("rejects empty origin chat IDs on otherwise-valid linked offers and starts", () => {
    const linkedOffer = sandboxSetupOriginChatFixtures.linkedOffer;
    const linkedStartRequest =
      sandboxSetupOriginChatFixtures.linkedStartRequest;

    expect(
      sandboxSetupSubscribeServerFrameSchema.safeParse({
        kind: "task",
        hasBinaryPayload: false,
        state: {
          setupChat: null,
          cards: [{ ...linkedOffer, originChatId: "" }],
          toolSwitches: [],
        },
      }).success,
    ).toBe(false);
    expect(
      sandboxSetupStartRequestSchema.safeParse({
        ...linkedStartRequest,
        originChatId: "",
      }).success,
    ).toBe(false);
  });

  it("parses each start source including Continue context and Fix handover", () => {
    for (const request of Object.values(sandboxSetupStartRequests)) {
      expect(sandboxSetupStartRequestSchema.parse(request)).toEqual(request);
    }
  });

  it("preserves the full selected chat run settings tuple in a parsed start", () => {
    const request = sandboxSetupStartRequestSchema.parse(
      sandboxSetupStartRequests.settings,
    );

    expect(request.agent).toEqual(sandboxSetupPickerSettings);
  });

  it("enforces the script and Fix build log length limits at the parser", () => {
    const maxScript = "x".repeat(SANDBOX_SETUP_HANDOVER_SCRIPT_MAX_CHARS);
    const oversizedScript = `${maxScript}x`;
    const maxBuildLog = "x".repeat(SANDBOX_SETUP_HANDOVER_BUILD_LOG_MAX_CHARS);
    const oversizedBuildLog = `${maxBuildLog}x`;
    const continueRequest = sandboxSetupStartRequests.continue;
    const fixRequest = sandboxSetupStartRequests.fix;

    expect(
      sandboxSetupStartRequestSchema.safeParse({
        ...continueRequest,
        source: {
          kind: "continue",
          versionId: sandboxSetupVersionId,
          baseVersionId: sandboxSetupBaseVersionId,
          script: maxScript,
        },
      }).success,
    ).toBe(true);
    expect(
      sandboxSetupStartRequestSchema.safeParse({
        ...continueRequest,
        source: {
          kind: "continue",
          versionId: sandboxSetupVersionId,
          baseVersionId: sandboxSetupBaseVersionId,
          script: oversizedScript,
        },
      }).success,
    ).toBe(false);
    expect(
      sandboxSetupStartRequestSchema.safeParse({
        ...fixRequest,
        source: {
          kind: "fix",
          versionId: sandboxSetupVersionId,
          script: maxScript,
          buildLog: maxBuildLog,
        },
      }).success,
    ).toBe(true);
    expect(
      sandboxSetupStartRequestSchema.safeParse({
        ...fixRequest,
        source: {
          kind: "fix",
          versionId: sandboxSetupVersionId,
          script: oversizedScript,
          buildLog: maxBuildLog,
        },
      }).success,
    ).toBe(false);
    expect(
      sandboxSetupStartRequestSchema.safeParse({
        ...fixRequest,
        source: {
          kind: "fix",
          versionId: sandboxSetupVersionId,
          script: maxScript,
          buildLog: oversizedBuildLog,
        },
      }).success,
    ).toBe(false);
  });

  it("round-trips the settings start tuples for three checked-out repositories", () => {
    const parsedRequests = sandboxSetupSettingsHandover.requests.map(
      (request) => sandboxSetupStartRequestSchema.parse(request),
    );

    expect(parsedRequests).toEqual(sandboxSetupSettingsHandover.requests);
  });

  it("accepts the successful start result and every refusal code", () => {
    for (const result of Object.values(sandboxSetupStartResults)) {
      expect(sandboxSetupStartResponseSchema.parse(result)).toEqual(result);
    }
  });

  it("accepts each version-action outcome and both guarded refusals", () => {
    for (const action of Object.values(sandboxSetupVersionActions)) {
      expect(sandboxSetupVersionActionRequestSchema.parse(action)).toEqual(
        action,
      );
    }
  });

  it("keeps task/setup subscription opens distinct and current chat nullable", () => {
    expect(
      sandboxSetupSubscribeOpenRequestSchema.parse({
        kind: "task",
        epicId: "epic-1",
      }),
    ).toEqual({
      kind: "task",
      epicId: "epic-1",
    });
    expect(
      sandboxSetupSubscribeOpenRequestSchema.parse({
        ...sandboxSetupChat,
        kind: "setup",
      }),
    ).toEqual({ ...sandboxSetupChat, kind: "setup" });
    expect(
      sandboxSetupCurrentChatV10.responseSchema.parse({ setupChat: null }),
    ).toEqual({
      setupChat: null,
    });
  });
});

describe("Desktop 1.5.4 released compatibility", () => {
  it("negotiates released unary and stream catalog entries with production compatibility functions", () => {
    const currentUnary = buildConnectionManifest(
      hostRpcRegistry,
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    const currentStreams = buildStreamManifest(
      hostStreamRpcRegistry,
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    const oldUnaryConnection = selectConnectionManifestForPeer(
      hostRpcRegistry,
      { "terminal.list": currentUnary["terminal.list"] },
      desktop154SandboxSetupCatalog.unary,
    );
    const releasedStreamPeer = desktop154SandboxSetupCatalog.stream;
    const servingNewStreamManifest = {
      "chat.subscribe": currentStreams["chat.subscribe"],
      "sandboxSetup.subscribe": currentStreams["sandboxSetup.subscribe"],
    };

    expect(oldUnaryConnection["terminal.list"]).toMatchObject({
      major: 1,
      minor: 0,
    });
    expect(
      checkCompatibility(
        hostRpcRegistry,
        oldUnaryConnection,
        desktop154SandboxSetupCatalog.unary,
        "host",
      ),
    ).toEqual({ ok: true });
    expect(
      checkCompatibility(
        hostRpcRegistry,
        desktop154SandboxSetupCatalog.unary,
        oldUnaryConnection,
        "client",
      ),
    ).toEqual({ ok: true });

    expect(
      checkStreamMethodCompatibility(
        hostStreamRpcRegistry,
        servingNewStreamManifest,
        releasedStreamPeer,
        "host",
        "chat.subscribe",
      ),
    ).toEqual({ ok: true });
    expect(
      checkStreamMethodCompatibility(
        hostStreamRpcRegistry,
        releasedStreamPeer,
        servingNewStreamManifest,
        "client",
        "chat.subscribe",
      ),
    ).toEqual({ ok: true });
    expect(
      checkStreamMethodCompatibility(
        hostStreamRpcRegistry,
        servingNewStreamManifest,
        releasedStreamPeer,
        "client",
        "sandboxSetup.subscribe",
      ),
    ).toMatchObject({
      ok: false,
      details: {
        code: "INCOMPATIBLE",
        incompatibleMethods: [
          {
            method: "sandboxSetup.subscribe",
            clientCanonical: servingNewStreamManifest["sandboxSetup.subscribe"],
            hostCanonical: null,
            blocking: "host-missing-method",
          },
        ],
      },
    });
  });

  it("keeps sandbox setup unary methods optional and its stream sibling off the old floor", () => {
    const methodNames = [
      "sandboxSetup.currentChat",
      "sandboxSetup.start",
      "sandboxSetup.versionAction",
    ] as const;
    const split = splitConnectionManifest(
      hostRpcRegistry,
      RELEASED_FLOOR_METHOD_NAMES,
      SERVES_EVERY_INSTALLED_MAJOR,
    );

    for (const method of methodNames) {
      expect(RELEASED_FLOOR_METHOD_NAMES).not.toContain(method);
      expect(split.manifest[method]).toBeUndefined();
      expect(split.optionalManifest[method]).toEqual({ major: 1, minor: 0 });
      expect(hostRpcRegistry[method].degrade).toEqual({ kind: "unsupported" });
    }
  });
});

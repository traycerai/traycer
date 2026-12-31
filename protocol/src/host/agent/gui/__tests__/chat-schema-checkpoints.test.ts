import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  autonomousResumeBlockSchema,
  autonomousResumeBlockSchemaV18,
} from "@traycer/protocol/persistence/epic/content-blocks";
import {
  chatSubscribeV10,
  chatSubscribeV11,
  chatSubscribeV12,
  chatSubscribeV13,
  chatSubscribeV14,
  chatSubscribeV15,
  chatSubscribeV16,
  chatSubscribeV17,
  chatSubscribeV18,
  chatSubscribeV19,
  chatSubscribeV110,
  chatSubscribeV111,
  chatSubscribeV112,
  chatSubscribeV113,
  chatSubscribeV114,
  chatSubscribeV115,
  chatSubscribeV116,
  chatSubscribeV117,
  chatSubscribeV118,
  chatSubscribeV119,
  chatSubscribeV120,
  chatSubscribeV121,
  chatSubscribeV122,
  chatSubscribeV123,
  chatSubscribeV124,
  chatSubscribeV125,
  chatSubscribeV126,
  chatSubscribeV127,
  chatSubscribeV128,
  chatSubscribeV129,
  chatSubscribeV130,
  chatSubscribeV131,
  chatSubscribeV132,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { toCanonicalJsonSchema } from "@traycer/protocol/framework/json-schema-fingerprint";

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [
          key,
          canonical((value as Record<string, unknown>)[key]),
        ]),
    );
  }
  return value;
}

function schemaDigest(schema: z.ZodType, io: "input" | "output"): string {
  return createHash("sha256")
    .update(JSON.stringify(canonical(toCanonicalJsonSchema(schema, { io }))))
    .digest("hex");
}

// Server frame checkpoint sources by chat.subscribe minor
// 1.0–1.8  6fcb2af85 before placement
// 1.9      68125d26d before provider fallback
// 1.10     320fc0bac before shell host
// 1.11–12  Late PreAuto reconstructions. They freeze this render only.
//          z.union and z.discriminatedUnion render anyOf and oneOf, changing
//          field paths even for equivalent inputs.
// 1.13     c18aba718 before port forwarding, verified after freezing
// 1.14     Late local render, no comparison to shipped bytes
// 1.15     Verified before and after the judge-reason freeze
// 1.16     0014b742d before sentFromHostId
// 1.17     da3d4f40d, verified at f82a08de0 before model routing
// 1.18     5226395c0 (release-v1.4.0), verified at a525056d8
// 1.19     a525056d8 before Claude parity
// 1.20     Late render including commandcode, absent from shipped 1.20
// 1.21     Last closed heard-from enum and first to allow commandcode
// 1.22     Released open heard-from strings, no MCP App stamp
// 1.23     MCP App stamp, excluded below by PreMcpApp
// Freeze boundaries and exceptions
// Keep sentFromHostId off 1.13–16, receipt and pausedReason off 1.13–17,
// and waitResumesAt off 1.10–17 via lastFailedAttemptSchemaPreWaitResume.
// Shared anchors added nullable grokPromptIndex to 1.7–13. The frozen 1.13
// matched main at the Grok merge. See compat-exceptions.json for 1.7–8 and
// shared harness enums and anchor unions. The 1.7–19 commandcode recapture
// changed only that member and its union arms. The host enforces minor 21
// for commandcode.
// rowContext.sessionAnchor stays frozen on 1.9–20. Pre-index and pre-Reasonix
// copies protect 1.0–6.
// The 1.23–27 digests exclude the unreleased page stamp. The 1.23–32
// recaptures include announcement, options, question announcements, direct,
// repliesTo, opencodeLine, question, questionAnswer and surface with browser
// park id. These updates leave 1.0–22 unchanged.
const SERVER_FRAME_DIGESTS = {
  0: [
    "ca66e3d49016048e7390b4c9904f6978f7c31d9098dd2ce4369f51239d0f411e",
    "27fdc1ddb62b264e9cdceb1033936cb3d68b3d9b719fba30962e4074157b2ea5",
  ],
  1: [
    "38436cf5acff1c838764a93b6401547e1340e66417553ffcf48028ff59649c3c",
    "a2f86a8e0c41a35748ed5800868e1774b42fa68c9516ea0d6f4306daf60db2b1",
  ],
  2: [
    "330c139256e35abe1755adc18f55ac928a582609af38e987ba5a5fe5857ccafd",
    "ed339c3fc86f3151921e5a5223f69050fe22615e465c492eea2caf25e3be3fdf",
  ],
  3: [
    "a79e64147b43f0f77cc9d15329a7494ecdcaece4db9271b5786ad00cc0a33945",
    "a176f6a4d1626be4d33cea693c9c3e436003aad463071fbcb20c87b6f0f14459",
  ],
  4: [
    "401f70f67638c2281a2224c889319c995e887f6ff13145699ff6371d11f18c2f",
    "3bd617663722cf012d9aca7567bbabab2fde4cbbe9203dea9ac46948b9843479",
  ],
  5: [
    "e9fb5fcd07bdc3fc49c996a88aa2d0f02e0e2a410e86456fa2b4059b213e6be8",
    "e0b1fb7f37aa49fe786102a39a2ef5b04e8a252e18bc1bac3c451b45210d9391",
  ],
  6: [
    "9f9ac38ef7223f50aa71d10fc14f8384b308fb1c32d13b8655ae215ef9ab6057",
    "c145b4fff10cde51da38b4ae9a844647353e2f29a3ec901922e6ca692f535d52",
  ],
  7: [
    "2972058fc6f2bf8bb69597c5e1d0dfdab98cf59618a3c63498a326400b2cf265",
    "a9cfec2289a5da3e3cf30e405b94a1251f74c25fb99852d1f24399530f7d27aa",
  ],
  8: [
    "88f63c0469306ed76c287a83617b7c384166f137eb8568ee15cb8d3de5ed8772",
    "a1eb1f9df80b952a15412cb5beb25f50b93b3d6f7a55693e0e3a07c040598738",
  ],
  9: [
    "a45d5ebfe9b89eba5d983aecdca1b2e7c429efc568da42f8cf272d22dacaec67",
    "322b2339d59ed6d917892f36b69b96ec43e758007f37c38a32d37d51ff8b0b50",
  ],
  10: [
    "21d0548f2b4968208594300aeff12317e9cff382bf69b51ba6005f547b9c7a45",
    "35035b2e5d4b8825f18ad0d1fb34742d6421e86332614953fc2fa7994ee018c3",
  ],
  11: [
    "084bcfe7661f24efafbe36d9aea590f14772f7ecfbeab7c79022e4379c18c4a4",
    "ce0f42c2622d848af1a2d003b65504376fe387aaaec8715b3b134114766446ea",
  ],
  12: [
    "9780f12940560a78d77c3445e23be894d7ad4935f05c3193f0676e2cffe0a283",
    "51806edbbf4a8cb2ab3a7b9e4cd464857001c3488ac97c0e6921efe80a61ca1d",
  ],
  13: [
    "a8bf9702a714b5585634fc4a31ac90c7e1867e8d696f78149f8ebff0e06d0696",
    "29cb1baa74dff1262c102f425b260b8b7fe40c734140bf356502d140ed54a185",
  ],
  14: [
    "ac5f0f6f092b320b1f69687c3f0b994943603652fee4093de17f3d043998b39a",
    "bf654ab31bcf052575c328acbd430791874328d5a6566a8f86ede62f184d531f",
  ],
  15: [
    "cba84866e0cfba0a5e332c5d37d7d1693f611b27cec639a12ca9c3ab3f523f7c",
    "fd9d5274d3e103c2f80ee6192a263dcc2c936b4b7d6c06644749a8168c766537",
  ],
  16: [
    "f903b0516835c52a7577fc97f1dc2b4a9f5d55f81c36c0996566e3ee3b47b0ba",
    "3aceaabf237e5e049a0b4f5e593fb692104db9dda16a0b846dacfcc5b4175214",
  ],
  17: [
    "64db3e02ed3e0268eb98c1b3a11a9d6989e0c680e7a53a15a939c3512e996951",
    "fc8c87edb1549033c42d2b2034a781a7e15f04de94456a910e4b38ca2ef0677f",
  ],
  18: [
    "7a4f2062af5aa44e4a6b5535653e6606ecd2c1352906a9ad10a26f69fe46909f",
    "c4d342f3adf2eaacef9d36a2a7e1551f58bf1797b1766cbc72ca84210713f73f",
  ],
  19: [
    "d450239c4feb1db24a49fa003ed6474137fab7015b5ede8a08dc2429a6adaeed",
    "01e75b75c973a7d40e3bd2b3a23aa13f14e8d1dcdbd1a78969b0f97d9be5b8e5",
  ],
  20: [
    "463161909221ea897690842b41ee10abae7214f1055d0ed16f56b17d9cbbb3cc",
    "5c81ac906499c0383bcb6a21e3f148b0ac9f3d2214d24b3c6700a454814908a1",
  ],
  21: [
    "95eb83c260fa3524bcf2a276bcc7b3e21f36da417803d484580aad803eab4c8d",
    "df9bbe86f245826e18b231b0266dc27364e9cf82d825f3672f48633febd3825a",
  ],
  22: [
    "c196eb5624840268d72b08b89b20fc50202d06d01f6999e506f48b02f2c7c46c",
    "216acc0693d0dd96ad6ec383481ae964fdcd8392a20db3d3fcc005c48cebc5a6",
  ],
  23: [
    "bf3aeb58c237c1565e925a3e084df419e659c216d22534b2a381b0b122fd5118",
    "5b70ba72b3881759743985dd5a00c8cd22648b6968e927fe1c02da6d8812b01b",
  ],
  // Cron next-run, before bot requests and conversation queue items.
  24: [
    "f1e91dd0e3fb8354d3c35cafbb604b10a22ee030ab772e9584da3618fcbffa70",
    "60c355b9255cabc3f8d72082892edd5017842c0417c93bf40dbb0804caa13f93",
  ],
  // Bot conversations, before task check-ins.
  25: [
    "988b6609457f4f51a5b60d5534db80d533a5c370a9554805ee176327d8b9246a",
    "40d3340102096c4e188f6d67b1f252f5f03e17215cc7a50635c3972121715087",
  ],
  // Task check-ins, before overdue items.
  26: [
    "d13ebcc95feead1075be2401fd1cf03ac234e1a2434f709a4e2b89d419497622",
    "a1bc873d99a5b4e12b8345691d427b5bca26d40c5e03bb5a474b68a282ca5a6b",
  ],
  // Task overdue, before signInParked. Four markdown kinds only.
  // Use this tree's digest because main included the removed page stamp.
  27: [
    "03d84eb3535a09bb9de2b461e884a181e96ddcb4f8b6684e277594f92944a8da",
    "328a808328b0c2c876dabb63507530770a8e2ba52954c4e36129a0f468850cae",
  ],
  // The sign-in park line (main's 1.28): a queued prompt may carry
  // `signInParked`; operation blocks and events keep the four markdown kinds.
  // Removing signInParked reproduces the 1.27 digest.
  28: [
    "da49112bfac4bee61d549c097f0ba826ed9e4e3e9875665bc2c46ac1b81b35d4",
    "164f04130a480a3a49847b77ab44f2dd1f75940b6183455dd3a4e9955889c91d",
  ],
  // The delivery line (main's 1.29): a tool block may carry
  // `agentMessageDelivery`; operation blocks and events keep the four markdown
  // kinds. Tool calls carry no `artifact` stamp.
  // The 1.29–32 digests include targetHostOffline. Earlier lines are unchanged.
  29: [
    "e260121a7db075fad147c9dd6463835ec7a0582c637e1c4f03fdb2689de2aac0",
    "6c867969d2b9f870339eb86baedce6d01f7604b17c60d6ae1bc2fc138f0ee126",
  ],
  // The html/canvas/file artifact-kind line, with tool calls carrying no
  // `artifact` stamp.
  30: [
    "cb1dd0a535ad85316427702a9a4d3805de9d90d7ae21d02707107de17d146cec",
    "d9c2f68f08c6876054e9ccb92a9bd9326daeb2bcd07184a2d6a44028ef6adc41",
  ],
  // Artifact stamp, before canvas annotations.
  31: [
    "283c7bb59e3e1bd5ce7b6d1bf2aab377a65b20a66beb957064f991856faee1d0",
    "476d75740c797a230194aafb04f1d2404a115ed444808ef8b465d9adcba9e931",
  ],
  // The canvas-annotation line, before 1.33 widened checkpoint artifact tags.
  32: [
    "224fc4ca3d808110780499ec3cbf26c6e748498d796410a2197d978a937e37c0",
    "9623021c7506345642718eb0a3bf001f3d6346bef56061a587f863d3af62428f",
  ],
} as const;

// 1.23–1.32 carry `routing` on the chat record (`agent.configure@7.1`); every
// released line below 1.23 ships the record without it and is unchanged.
const contracts = [
  chatSubscribeV10,
  chatSubscribeV11,
  chatSubscribeV12,
  chatSubscribeV13,
  chatSubscribeV14,
  chatSubscribeV15,
  chatSubscribeV16,
  chatSubscribeV17,
  chatSubscribeV18,
  chatSubscribeV19,
  chatSubscribeV110,
  chatSubscribeV111,
  chatSubscribeV112,
  chatSubscribeV113,
  chatSubscribeV114,
  chatSubscribeV115,
  chatSubscribeV116,
  chatSubscribeV117,
  chatSubscribeV118,
  chatSubscribeV119,
  chatSubscribeV120,
  chatSubscribeV121,
  chatSubscribeV122,
  chatSubscribeV123,
  chatSubscribeV124,
  chatSubscribeV125,
  chatSubscribeV126,
  chatSubscribeV127,
  chatSubscribeV128,
  chatSubscribeV129,
  chatSubscribeV130,
  chatSubscribeV131,
  chatSubscribeV132,
] as const;

describe("chat.subscribe placement freeze", () => {
  it("keeps every 1.0–1.32 server schema input/output surface byte-stable", () => {
    for (const contract of contracts) {
      const minor = contract.schemaVersion.minor;
      expect([
        schemaDigest(contract.serverFrameSchema, "input"),
        schemaDigest(contract.serverFrameSchema, "output"),
      ]).toEqual(SERVER_FRAME_DIGESTS[minor]);
    }
  });

  it("1.20 and 1.21 server frames differ only in the row-context session anchor", () => {
    const anchor = {
      harnessId: "commandcode",
      hostId: "host-1",
      sessionId: "session-1",
      sessionWorkspaceSnapshot: {
        workspaceKind: "session-snapshot",
        primaryWorkspace: "/repo",
        secondaryWorkspaces: [],
      },
      createdAt: 1,
      coveredUntilMessageId: null,
    };
    const rangeFrame = (rowContext: Record<string, unknown>) => ({
      kind: "range",
      hasBinaryPayload: false,
      epicId: "epic-1",
      chatId: "chat-1",
      range: {
        requestId: "range-1",
        epoch: 0,
        fromOrdinal: 0,
        rowIds: [],
        messages: [],
        events: [],
        rowContext,
        reachedStart: true,
        reachedEnd: true,
      },
    });
    // Positive control: with no anchor the same frame parses on both lines.
    expect(
      chatSubscribeV120.serverFrameSchema.safeParse(rangeFrame({})).success,
    ).toBe(true);
    expect(
      chatSubscribeV121.serverFrameSchema.safeParse(rangeFrame({})).success,
    ).toBe(true);
    const withAnchor = rangeFrame({ "row-1": { sessionAnchor: anchor } });
    expect(
      chatSubscribeV121.serverFrameSchema.safeParse(withAnchor).success,
    ).toBe(true);
    expect(
      chatSubscribeV120.serverFrameSchema.safeParse(withAnchor).success,
    ).toBe(false);
  });

  it("1.21 and 1.22 differ only in the heard-from harness leaves", () => {
    const agentSender = (harnessId: string) => ({
      type: "agent",
      harnessId,
      agentId: "a",
      displayName: null,
      reply: { expectsReply: false },
      inReplyTo: null,
    });
    const userRow = (harnessId: string) => ({
      role: "user",
      messageId: "m-1",
      sender: agentSender(harnessId),
      message: {
        kind: "agent",
        content: { type: "doc", content: [] },
        fromAgentId: "a",
        senderTitle: null,
        senderHarnessId: harnessId,
        reply: { expectsReply: false },
      },
      timestamp: 1,
      sessionAnchor: null,
    });
    const rangeFrame = (harnessId: string) => ({
      kind: "range",
      hasBinaryPayload: false,
      epicId: "epic-1",
      chatId: "chat-1",
      range: {
        requestId: "range-1",
        epoch: 0,
        fromOrdinal: 0,
        rowIds: ["m-1"],
        messages: [userRow(harnessId)],
        events: [],
        rowContext: {},
        reachedStart: true,
        reachedEnd: true,
      },
    });
    // Positive control: a roster id parses on both lines, so the frame itself
    // is well formed and the only thing the unknown id can be rejected for is
    // the harness leaf.
    expect(
      chatSubscribeV121.serverFrameSchema.safeParse(rangeFrame("claude"))
        .success,
    ).toBe(true);
    expect(
      chatSubscribeV122.serverFrameSchema.safeParse(rangeFrame("claude"))
        .success,
    ).toBe(true);
    expect(
      chatSubscribeV123.serverFrameSchema.safeParse(rangeFrame("claude"))
        .success,
    ).toBe(true);
    // The heard-from leaf: open on 1.22 and 1.23, still the closed enum on 1.21.
    expect(
      chatSubscribeV123.serverFrameSchema.safeParse(rangeFrame("zzz-future"))
        .success,
    ).toBe(true);
    expect(
      chatSubscribeV122.serverFrameSchema.safeParse(rangeFrame("zzz-future"))
        .success,
    ).toBe(true);
    expect(
      chatSubscribeV121.serverFrameSchema.safeParse(rangeFrame("zzz-future"))
        .success,
    ).toBe(false);
  });

  it("keeps the harness a client DRIVES closed on 1.22 and 1.23: the snapshot's chat settings and the active turn", () => {
    const settings = (harnessId: string) => ({
      harnessId,
      model: "model-1",
      permissionMode: "supervised",
      reasoningEffort: null,
      agentMode: "epic",
    });
    const snapshotFrame = (harnessId: string) => ({
      kind: "snapshot",
      hasBinaryPayload: false,
      epicId: "epic-1",
      chatId: "chat-1",
      snapshot: {
        chat: {
          parentId: null,
          id: "chat-1",
          userId: "user-1",
          hostId: "host-1",
          title: "Chat",
          createdAt: 1000,
          updatedAt: 1000,
          isTitleEditedByUser: false,
          settings: settings(harnessId),
        },
        access: { role: "owner", ownerUserId: "user-1", canAct: true },
        queue: { status: "idle", items: [] },
        runStatus: "idle",
        activeTurn: null,
        pendingApprovals: [],
        pendingInterviews: [],
        worktreeBinding: null,
        missingWorktreePaths: [],
        pendingFileEditApprovals: [],
        accumulatedFileChangeCount: 0,
        transcriptEpoch: 0,
        rowCount: 0,
        indexRevision: null,
        tail: { fromOrdinal: 0, messages: [], events: [] },
        derived: {
          latestAssistantUsage: null,
          pinnedTodo: null,
          pinnedTaskTodoItems: [],
          latestForkableAssistantMessageId: null,
          restorableSetupInterruption: null,
          interviewAnswerability: [],
          latestAssistantAuthFailureTurnKey: null,
          setupCardWindows: [],
        },
      },
    });
    // Positive control on both lines: the fixture is a valid snapshot.
    expect(
      chatSubscribeV121.serverFrameSchema.safeParse(snapshotFrame("claude"))
        .success,
    ).toBe(true);
    expect(
      chatSubscribeV122.serverFrameSchema.safeParse(snapshotFrame("claude"))
        .success,
    ).toBe(true);
    expect(
      chatSubscribeV123.serverFrameSchema.safeParse(snapshotFrame("claude"))
        .success,
    ).toBe(true);
    // The drive carrier stays closed on BOTH lines.
    expect(
      chatSubscribeV121.serverFrameSchema.safeParse(snapshotFrame("zzz-future"))
        .success,
    ).toBe(false);
    expect(
      chatSubscribeV122.serverFrameSchema.safeParse(snapshotFrame("zzz-future"))
        .success,
    ).toBe(false);
    expect(
      chatSubscribeV123.serverFrameSchema.safeParse(snapshotFrame("zzz-future"))
        .success,
    ).toBe(false);

    // The same holds for the active turn on `turnStateChanged`.
    const turnFrame = (harnessId: string) => ({
      kind: "turnStateChanged",
      hasBinaryPayload: false,
      epicId: "epic-1",
      chatId: "chat-1",
      runStatus: "running",
      activeTurn: {
        turnId: "turn-1",
        userMessageId: "m-1",
        status: "running",
        harnessId,
        model: "model-1",
        startedAt: 1,
        updatedAt: 1,
      },
    });
    for (const contract of [
      chatSubscribeV121,
      chatSubscribeV122,
      chatSubscribeV123,
    ]) {
      expect(
        contract.serverFrameSchema.safeParse(turnFrame("claude")).success,
      ).toBe(true);
      expect(
        contract.serverFrameSchema.safeParse(turnFrame("zzz-future")).success,
      ).toBe(false);
    }
  });

  it("keeps old notifications placement-free while current explicit placement survives", () => {
    const oldStored = {
      blockId: "resume-1",
      status: "completed",
      timestamp: 1000,
      type: "autonomous_resume",
      triggers: [
        {
          kind: "monitor",
          title: "Monitor",
          status: "completed",
          summary: "done",
        },
      ],
      wakeTriggers: [{ title: "Wake", status: "failed", summary: "late" }],
    } as const;
    const old = autonomousResumeBlockSchemaV18.parse(oldStored);
    expect(old).not.toHaveProperty("deliveryPlacement");
    expect(old.triggers.map((trigger) => trigger.kind)).toEqual([
      "monitor",
      "wakeup",
    ]);
    const oldEncoded = autonomousResumeBlockSchemaV18.encode(old);
    expect(oldEncoded).not.toHaveProperty("deliveryPlacement");
    expect(oldEncoded.wakeTriggers).toEqual([
      {
        title: "Wake",
        status: "failed",
        summary: "late",
        blockId: "",
        outputFile: null,
      },
    ]);
    expect(
      JSON.stringify(
        toCanonicalJsonSchema(autonomousResumeBlockSchemaV18, {
          io: "input",
        }),
      ),
    ).not.toContain("deliveryPlacement");
    expect(
      JSON.stringify(
        toCanonicalJsonSchema(autonomousResumeBlockSchemaV18, {
          io: "output",
        }),
      ),
    ).not.toContain("deliveryPlacement");

    const currentMissing = autonomousResumeBlockSchema.parse({
      blockId: "resume-2a",
      status: "completed",
      timestamp: 1000,
      type: "autonomous_resume",
      triggers: [],
    });
    expect(currentMissing.deliveryPlacement).toBeNull();

    const current = autonomousResumeBlockSchema.parse({
      blockId: "resume-2",
      status: "completed",
      timestamp: 1000,
      type: "autonomous_resume",
      deliveryPlacement: "in_turn",
      triggers: [],
    });
    expect(current.deliveryPlacement).toBe("in_turn");
    expect(autonomousResumeBlockSchema.encode(current).deliveryPlacement).toBe(
      "in_turn",
    );
  });

  it("round-trips wakeTriggers in stable order and applies historical defaults", () => {
    const parsed = autonomousResumeBlockSchema.parse({
      blockId: "resume-3",
      status: "completed",
      timestamp: 1000,
      type: "autonomous_resume",
      triggers: [
        {
          kind: "monitor",
          title: "Monitor",
          status: "completed",
          summary: "done",
        },
      ],
      wakeTriggers: [{ title: "Wake", status: "failed", summary: "late" }],
    });
    expect(parsed.triggers.map((trigger) => trigger.kind)).toEqual([
      "monitor",
      "wakeup",
    ]);
    expect(parsed.triggers[1]).toMatchObject({
      kind: "wakeup",
      blockId: "",
      outputFile: null,
      mcp: null,
      live: false,
      managedCommand: null,
    });
    expect(autonomousResumeBlockSchema.encode(parsed).wakeTriggers).toEqual([
      {
        title: "Wake",
        status: "failed",
        summary: "late",
        blockId: "",
        outputFile: null,
      },
    ]);
  });

  it("keeps 1.7 whole snapshots separate from 1.8 tail/range bodies", () => {
    const v17Snapshot = chatSubscribeV17.serverFrameSchema.def.options[0];
    const v18Snapshot = chatSubscribeV18.serverFrameSchema.def.options[0];
    const v18Range = chatSubscribeV18.serverFrameSchema.def.options.find(
      (option) => option.shape.kind.value === "range",
    );
    expect(v17Snapshot.shape.snapshot.shape.chat.shape).toHaveProperty(
      "messages",
    );
    expect(v17Snapshot.shape.snapshot.shape.chat.shape).toHaveProperty(
      "events",
    );
    expect(v18Snapshot.shape.snapshot.shape).toHaveProperty("tail");
    expect(v18Snapshot.shape.snapshot.shape).not.toHaveProperty("messages");
    expect(Object.keys(v18Range?.shape ?? {})).toContain("range");
  });
});

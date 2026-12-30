import { describe, expect, it } from "vitest";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/index";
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
  chatSubscribeV133,
  chatSubscribeV134,
  chatSubscribeV135,
  chatSubscribeV136,
  chatSubscribeV137,
  chatSubscribeV138,
  chatSubscribeV139,
  chatSubscribeV140,
  chatSubscribeV141,
  chatSubscribeV142,
  chatSubscribeV143,
  chatSubscribeV144,
  chatSubscribeV145,
  chatSubscribeV146,
  chatSubscribeV147,
  chatSubscribeV148,
  chatSubscribeV149,
  chatSubscribeV150,
  chatSubscribeV151,
  chatSubscribeV152,
  chatSubscribeV153,
  chatSubscribeV154,
  chatSubscribeV155,
  chatSubscribeV156,
  chatSubscribeV157,
  chatSubscribeV158,
  chatSubscribeV159,
  chatSubscribeV160,
  chatSubscribeV161,
  chatSubscribeV162,
  chatSubscribeV163,
  chatSubscribeV164,
  chatSubscribeV165,
  chatSubscribeV166,
  chatSubscribeV167,
  chatSubscribeV168,
  chatSubscribeV169,
  chatSubscribeV170,
  chatSubscribeV171,
  chatSubscribeV172,
  chatSubscribeV173,
  chatSubscribeV174,
  chatSubscribeV175,
  chatSubscribeV176,
  chatSubscribeV177,
  chatSubscribeV178,
  chatSubscribeV179,
  chatSubscribeV180,
  chatSubscribeV181,
  chatSubscribeV182,
  chatSubscribeV183,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { supportsAutoPermissionMode } from "@traycer/protocol/host/agent/gui/chat-frame-compat";
import {
  sessionImportRunV10,
  sessionImportRunV11,
  sessionImportRunV12,
} from "@traycer/protocol/host/session-import/run";
import {
  permissionModeSchema,
  permissionModeSchemaPreAuto,
} from "@traycer/protocol/persistence/epic/foundation";

// The `auto` permission mode is whichever member `permissionModeSchema` has
// that `permissionModeSchemaPreAuto` does not - derived rather than restated,
// so a future rename of the mode still finds it here.
const PRE_AUTO_MODE_SET = new Set<string>(permissionModeSchemaPreAuto.options);
const WIDENED_MODES = permissionModeSchema.options.filter(
  (mode) => !PRE_AUTO_MODE_SET.has(mode),
);

if (WIDENED_MODES.length !== 1) {
  throw new Error(
    `expected exactly one mode widened past permissionModeSchemaPreAuto, found ${JSON.stringify(WIDENED_MODES)}`,
  );
}

const AUTO_MODE = WIDENED_MODES[0];
if (AUTO_MODE === undefined) throw new Error("unreachable");

// A mode every pre-auto AND live line agrees on, used to prove each fixture is
// otherwise well-formed before the `auto` assertion runs - so a rejection
// caused by a malformed fixture is never mistaken for the guard under test.
const PRE_AUTO_SAMPLE_MODE = "auto_accept_edits";
if (!PRE_AUTO_MODE_SET.has(PRE_AUTO_SAMPLE_MODE)) {
  throw new Error(
    `${PRE_AUTO_SAMPLE_MODE} is no longer a member of permissionModeSchemaPreAuto`,
  );
}

function ownerActionFields(clientActionId: string): {
  hasBinaryPayload: false;
  epicId: string;
  chatId: string;
  clientActionId: string;
} {
  return {
    hasBinaryPayload: false,
    epicId: "epic-1",
    chatId: "chat-1",
    clientActionId,
  };
}

function runSettings(permissionMode: string): Record<string, unknown> {
  return {
    harnessId: "codex",
    model: "gpt-5-codex",
    permissionMode,
    reasoningEffort: null,
    agentMode: "epic",
  };
}

function sendFrame(permissionMode: string): Record<string, unknown> {
  return {
    kind: "send",
    ...ownerActionFields("action-send"),
    messageId: "message-1",
    content: { type: "doc", content: [] },
    sender: { type: "user", userId: "user-1" },
    settings: runSettings(permissionMode),
    accountContext: { type: "PERSONAL" },
  };
}

function editUserMessageFrame(permissionMode: string): Record<string, unknown> {
  return {
    kind: "editUserMessage",
    ...ownerActionFields("action-edit"),
    targetMessageId: "message-1",
    messageId: "message-2",
    content: { type: "doc", content: [] },
    sender: { type: "user", userId: "user-1" },
    settings: runSettings(permissionMode),
    accountContext: { type: "PERSONAL" },
    revertFileChanges: false,
  };
}

function queueSteerNowFrame(permissionMode: string): Record<string, unknown> {
  return {
    kind: "queueSteerNow",
    ...ownerActionFields("action-steer"),
    queueItemId: "queue-1",
    newSettings: runSettings(permissionMode),
  };
}

function queueSettingsUpdateFrame(
  permissionMode: string,
): Record<string, unknown> {
  return {
    kind: "queueSettingsUpdate",
    ...ownerActionFields("action-queue-settings-update"),
    queueItemId: "queue-1",
    settings: runSettings(permissionMode),
    accountContext: { type: "PERSONAL" },
  };
}

function queueSettingsRestampFrame(
  permissionMode: string,
): Record<string, unknown> {
  return {
    kind: "queueSettingsRestamp",
    ...ownerActionFields("action-queue-settings-restamp"),
    settings: runSettings(permissionMode),
    accountContext: { type: "PERSONAL" },
    excludeQueueItemId: null,
  };
}

function activePermissionModeUpdateFrame(
  permissionMode: string,
): Record<string, unknown> {
  return {
    kind: "activePermissionModeUpdate",
    ...ownerActionFields("action-mode-update"),
    permissionMode,
  };
}

// Every `chat.subscribe` client-frame kind that carries a permission mode,
// either through a `chatRunSettings` tuple or (for `activePermissionModeUpdate`)
// directly. `build` produces a frame that is otherwise valid on every line
// below - only the `permissionMode` value is the axis under test.
const MODE_BEARING_FRAME_KINDS = [
  { kind: "send", build: sendFrame },
  { kind: "editUserMessage", build: editUserMessageFrame },
  { kind: "queueSteerNow", build: queueSteerNowFrame },
  { kind: "queueSettingsUpdate", build: queueSettingsUpdateFrame },
  { kind: "queueSettingsRestamp", build: queueSettingsRestampFrame },
  {
    kind: "activePermissionModeUpdate",
    build: activePermissionModeUpdateFrame,
  },
] as const;

const CHAT_SUBSCRIBE_LINES = [
  { label: "1.0", contract: chatSubscribeV10 },
  { label: "1.1", contract: chatSubscribeV11 },
  { label: "1.2", contract: chatSubscribeV12 },
  { label: "1.3", contract: chatSubscribeV13 },
  { label: "1.4", contract: chatSubscribeV14 },
  { label: "1.5", contract: chatSubscribeV15 },
  { label: "1.6", contract: chatSubscribeV16 },
  { label: "1.7", contract: chatSubscribeV17 },
  { label: "1.8", contract: chatSubscribeV18 },
  { label: "1.9", contract: chatSubscribeV19 },
  { label: "1.10", contract: chatSubscribeV110 },
  { label: "1.11", contract: chatSubscribeV111 },
  { label: "1.12", contract: chatSubscribeV112 },
  { label: "1.13", contract: chatSubscribeV113 },
  { label: "1.14", contract: chatSubscribeV114 },
  { label: "1.15", contract: chatSubscribeV115 },
  { label: "1.16", contract: chatSubscribeV116 },
  { label: "1.17", contract: chatSubscribeV117 },
  { label: "1.18", contract: chatSubscribeV118 },
  { label: "1.19", contract: chatSubscribeV119 },
  { label: "1.20", contract: chatSubscribeV120 },
  { label: "1.21", contract: chatSubscribeV121 },
  { label: "1.22", contract: chatSubscribeV122 },
  { label: "1.23", contract: chatSubscribeV123 },
  { label: "1.24", contract: chatSubscribeV124 },
  { label: "1.25", contract: chatSubscribeV125 },
  { label: "1.26", contract: chatSubscribeV126 },
  { label: "1.27", contract: chatSubscribeV127 },
  { label: "1.28", contract: chatSubscribeV128 },
  { label: "1.29", contract: chatSubscribeV129 },
  { label: "1.30", contract: chatSubscribeV130 },
  { label: "1.31", contract: chatSubscribeV131 },
  { label: "1.32", contract: chatSubscribeV132 },
  { label: "1.33", contract: chatSubscribeV133 },
  { label: "1.34", contract: chatSubscribeV134 },
  { label: "1.35", contract: chatSubscribeV135 },
  { label: "1.36", contract: chatSubscribeV136 },
  { label: "1.37", contract: chatSubscribeV137 },
  { label: "1.38", contract: chatSubscribeV138 },
  { label: "1.39", contract: chatSubscribeV139 },
  { label: "1.40", contract: chatSubscribeV140 },
  { label: "1.41", contract: chatSubscribeV141 },
  { label: "1.42", contract: chatSubscribeV142 },
  { label: "1.43", contract: chatSubscribeV143 },
  { label: "1.44", contract: chatSubscribeV144 },
  { label: "1.45", contract: chatSubscribeV145 },
  { label: "1.46", contract: chatSubscribeV146 },
  { label: "1.47", contract: chatSubscribeV147 },
  { label: "1.48", contract: chatSubscribeV148 },
  { label: "1.49", contract: chatSubscribeV149 },
  { label: "1.50", contract: chatSubscribeV150 },
  { label: "1.51", contract: chatSubscribeV151 },
  { label: "1.52", contract: chatSubscribeV152 },
  { label: "1.53", contract: chatSubscribeV153 },
  { label: "1.54", contract: chatSubscribeV154 },
  { label: "1.55", contract: chatSubscribeV155 },
  { label: "1.56", contract: chatSubscribeV156 },
  { label: "1.57", contract: chatSubscribeV157 },
  { label: "1.58", contract: chatSubscribeV158 },
  { label: "1.59", contract: chatSubscribeV159 },
  { label: "1.60", contract: chatSubscribeV160 },
  { label: "1.61", contract: chatSubscribeV161 },
  { label: "1.62", contract: chatSubscribeV162 },
  { label: "1.63", contract: chatSubscribeV163 },
  { label: "1.64", contract: chatSubscribeV164 },
  { label: "1.65", contract: chatSubscribeV165 },
  { label: "1.66", contract: chatSubscribeV166 },
  { label: "1.67", contract: chatSubscribeV167 },
  { label: "1.68", contract: chatSubscribeV168 },
  { label: "1.69", contract: chatSubscribeV169 },
  { label: "1.70", contract: chatSubscribeV170 },
  { label: "1.71", contract: chatSubscribeV171 },
  { label: "1.72", contract: chatSubscribeV172 },
  { label: "1.73", contract: chatSubscribeV173 },
  { label: "1.74", contract: chatSubscribeV174 },
  { label: "1.75", contract: chatSubscribeV175 },
  { label: "1.76", contract: chatSubscribeV176 },
  { label: "1.77", contract: chatSubscribeV177 },
  { label: "1.78", contract: chatSubscribeV178 },
  { label: "1.79", contract: chatSubscribeV179 },
  { label: "1.80", contract: chatSubscribeV180 },
  { label: "1.81", contract: chatSubscribeV181 },
  { label: "1.82", contract: chatSubscribeV182 },
  { label: "1.83", contract: chatSubscribeV183 },
] as const;

// The boundary is never restated as a literal - that minor has been renumbered
// FOUR times (see `chatSubscribeV113`'s doc comment).
//
// Nor is it read from a `chatSubscribeV1NN` symbol, and that distinction is the
// whole lesson of the second renumber. This line used to say
// `chatSubscribeV111.schemaVersion.minor`, which looks derived and is not: when
// main took `1.11` for the shell host and the auto line moved to `1.12`, that
// symbol kept resolving - to a DIFFERENT contract - so the boundary silently
// became `11` again and 25 assertions in this file and its sibling went red
// pointing at the wrong line.
//
// Nor, any longer, from the registry's `latestMinor`. That held only while the
// auto line WAS the newest line; the port-forward line took `1.14` above it,
// and a boundary read off the ceiling would have slid up with it and asserted
// that `1.13` refuses `auto`. What cannot be redirected by a rename OR by a
// later line is the production predicate's own cliff: the smallest minor at
// which `supportsAutoPermissionMode` turns true. The schemas below are then
// checked AGAINST that predicate, which is the agreement that matters - the
// client offers `auto` by the predicate and the host parses by the schema.
function smallestMinorWhereAutoPermissionModeIsSupported(): number {
  for (let minor = 0; minor <= 51; minor += 1) {
    if (supportsAutoPermissionMode({ major: 1, minor })) return minor;
  }
  throw new Error(
    "supportsAutoPermissionMode never turned true within the scanned range",
  );
}
const CHAT_SUBSCRIBE_AUTO_MINOR =
  smallestMinorWhereAutoPermissionModeIsSupported();
const CHAT_SUBSCRIBE_LATEST_MINOR =
  hostStreamRpcRegistry["chat.subscribe"][1].latestMinor;

// Deriving the boundary is only half of it: the TABLE above is still a hand
// written list, and the fourth renumber moved the boundary to a minor the list
// did not yet have. Every row's `acceptsAuto` then read false, so the suite
// went on asserting that thirteen lines refuse `auto` and quietly stopped
// asserting that any line accepts it - green, and no longer testing the thing
// it is named for. A derived boundary over a restated population is vacuous
// unless the two are checked against each other, so check them.
describe("chat.subscribe: the auto line is in the table under test", () => {
  it(`has exactly one line at the derived auto minor (${CHAT_SUBSCRIBE_AUTO_MINOR})`, () => {
    const atAutoMinor = CHAT_SUBSCRIBE_LINES.filter(
      (line) => line.contract.schemaVersion.minor === CHAT_SUBSCRIBE_AUTO_MINOR,
    );

    expect(atAutoMinor.map((line) => line.label)).toHaveLength(1);
  });

  it("covers every minor from 1.0 up to the registry's latest with no gaps", () => {
    // Up to the CEILING, not up to the auto line: a line minted above the auto
    // line must accept `auto` too, and a table that stopped at the boundary
    // would never ask it.
    expect(CHAT_SUBSCRIBE_LATEST_MINOR).toBeGreaterThanOrEqual(
      CHAT_SUBSCRIBE_AUTO_MINOR,
    );
    expect(
      CHAT_SUBSCRIBE_LINES.map((line) => line.contract.schemaVersion.minor),
    ).toEqual(
      Array.from(
        { length: CHAT_SUBSCRIBE_LATEST_MINOR + 1 },
        (_, minor) => minor,
      ),
    );
  });
});

describe("chat.subscribe: the auto permission mode is pinned below the auto line, everywhere it can ride", () => {
  for (const line of CHAT_SUBSCRIBE_LINES) {
    const acceptsAuto =
      line.contract.schemaVersion.minor >= CHAT_SUBSCRIBE_AUTO_MINOR;

    describe(`chat.subscribe@${line.label}`, () => {
      for (const frameKind of MODE_BEARING_FRAME_KINDS) {
        describe(frameKind.kind, () => {
          it(`accepts a well-formed frame with permissionMode: "${PRE_AUTO_SAMPLE_MODE}"`, () => {
            const result = line.contract.clientFrameSchema.safeParse(
              frameKind.build(PRE_AUTO_SAMPLE_MODE),
            );

            expect(result.success).toBe(true);
          });

          it(
            acceptsAuto
              ? `accepts permissionMode: "${AUTO_MODE}"`
              : `rejects permissionMode: "${AUTO_MODE}"`,
            () => {
              const result = line.contract.clientFrameSchema.safeParse(
                frameKind.build(AUTO_MODE),
              );

              expect(result.success).toBe(acceptsAuto);

              if (!acceptsAuto && !result.success) {
                const touchesPermissionMode = result.error.issues.some(
                  (issue) => issue.path.includes("permissionMode"),
                );
                expect(touchesPermissionMode).toBe(true);
              }
            },
          );
        });
      }
    });
  }
});

const SESSION_IMPORT_RUN_LINES = [
  { label: "1.0", contract: sessionImportRunV10 },
  { label: "1.1", contract: sessionImportRunV11 },
  { label: "1.2", contract: sessionImportRunV12 },
] as const;

const SESSION_IMPORT_RUN_AUTO_MINOR = sessionImportRunV12.schemaVersion.minor;

function sessionImportOpenRequest(
  permissionMode: string,
): Record<string, unknown> {
  return { selections: [], permissionMode };
}

describe("sessionImport.run: the auto permission mode is pinned below 1.2", () => {
  for (const line of SESSION_IMPORT_RUN_LINES) {
    const acceptsAuto =
      line.contract.schemaVersion.minor === SESSION_IMPORT_RUN_AUTO_MINOR;

    describe(`sessionImport.run@${line.label}`, () => {
      it(`accepts a well-formed open request with permissionMode: "${PRE_AUTO_SAMPLE_MODE}"`, () => {
        const result = line.contract.openRequestSchema.safeParse(
          sessionImportOpenRequest(PRE_AUTO_SAMPLE_MODE),
        );

        expect(result.success).toBe(true);
      });

      it(
        acceptsAuto
          ? `accepts permissionMode: "${AUTO_MODE}"`
          : `rejects permissionMode: "${AUTO_MODE}"`,
        () => {
          const result = line.contract.openRequestSchema.safeParse(
            sessionImportOpenRequest(AUTO_MODE),
          );

          expect(result.success).toBe(acceptsAuto);

          if (!acceptsAuto && !result.success) {
            const touchesPermissionMode = result.error.issues.some((issue) =>
              issue.path.includes("permissionMode"),
            );
            expect(touchesPermissionMode).toBe(true);
          }
        },
      );
    });
  }
});

// ─── Position guard: the live-rebuilt middle segment cannot have moved ─────
//
// `subscribe.ts` destructures the shared pre-`1.11` middle client-frame
// segment by POSITION into named consts, then rebuilds a live copy of it
// (`chatSubscribeClientFrameSchemaMiddleOptionsLive`) with exactly the four
// mode-bearing frames re-bound to the live enum.
//
// **What catches a mis-counted position is the block above, not this one.** An
// off-by-one destructure re-lists the same handles in the same order, so the
// ordered `kind` list is UNCHANGED by it - what moves is which frame received
// the widening, and `1.11` then rejects `auto` on the frame that should have
// got it. Verified by mutation: dropping the `.extend(...)` off the live
// `queueSteerNow` entry turns exactly one test red, `1.11`'s `queueSteerNow >
// accepts permissionMode: "auto"`.
//
// This block covers the other half - a frame DROPPED, DUPLICATED or REORDERED
// by the rebuild, which the by-`kind` assertions above cannot see because they
// only ever address the frames that are still there.
describe("chat.subscribe client-frame position guard for the auto widen", () => {
  it("1.12's client frame admits the exact same ordered kind list as 1.11's", () => {
    const v112Kinds = chatSubscribeV112.clientFrameSchema.options.map(
      (option) => option.shape.kind.value,
    );
    const v111Kinds = chatSubscribeV111.clientFrameSchema.options.map(
      (option) => option.shape.kind.value,
    );

    expect(v112Kinds).toEqual(v111Kinds);
  });

  // `1.11` binds the SAME frozen client union as `1.10`, which is the half of
  // the shell-host tier that is easy to get wrong: its server frames moved and
  // its client frames deliberately did not.
  it("1.11's client frame is byte-for-byte 1.10's kind list - the tier widened only the server direction", () => {
    const v111Kinds = chatSubscribeV111.clientFrameSchema.options.map(
      (option) => option.shape.kind.value,
    );
    const v110Kinds = chatSubscribeV110.clientFrameSchema.options.map(
      (option) => option.shape.kind.value,
    );

    expect(v111Kinds).toEqual(v110Kinds);
  });

  it("1.9's client frame is 1.10's minus exactly the two grace-hold actions, same relative order", () => {
    const v19Kinds = chatSubscribeV19.clientFrameSchema.options.map(
      (option) => option.shape.kind.value,
    );
    const v110Kinds = chatSubscribeV110.clientFrameSchema.options.map(
      (option) => option.shape.kind.value,
    );
    const graceHoldKinds = ["fallback.holdForChoice", "fallback.releaseChoice"];

    expect(v110Kinds.filter((kind) => !graceHoldKinds.includes(kind))).toEqual(
      v19Kinds,
    );
    expect(v110Kinds.filter((kind) => graceHoldKinds.includes(kind))).toEqual(
      graceHoldKinds,
    );
  });
});

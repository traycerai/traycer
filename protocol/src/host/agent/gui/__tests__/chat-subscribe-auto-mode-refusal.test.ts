import { describe, expect, it } from "vitest";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import {
  chatSubscribeClientFrameSchema,
  type ChatSubscribeClientFrame,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  permissionModeSchema,
  permissionModeSchemaPreAuto,
} from "@traycer/protocol/persistence/epic/foundation";
import {
  projectChatClientFrameForVersion,
  supportsAutoPermissionMode,
} from "../chat-frame-compat";

// Derived rather than restated as the literal "auto" - the same derivation
// `chat-subscribe-auto-mode-lines.test.ts` uses, so a rename of the mode is
// caught here too rather than leaving a string that silently matches nothing.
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

const PRE_AUTO_SAMPLE_MODE = "auto_accept_edits";
if (!PRE_AUTO_MODE_SET.has(PRE_AUTO_SAMPLE_MODE)) {
  throw new Error(
    `${PRE_AUTO_SAMPLE_MODE} is no longer a member of permissionModeSchemaPreAuto`,
  );
}

function ownerActionFields(clientActionId: string): Record<string, unknown> {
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

function parseLiveClientFrame(
  raw: Record<string, unknown>,
): ChatSubscribeClientFrame {
  return chatSubscribeClientFrameSchema.parse(raw);
}

function frameWithoutUltracodeTuple(frame: ChatSubscribeClientFrame) {
  switch (frame.kind) {
    case "send":
    case "editUserMessage":
    case "queueSettingsUpdate":
    case "queueSettingsRestamp": {
      const { ultracode: _ultracode, ...settings } = frame.settings;
      return { ...frame, settings };
    }
    case "queueSteerNow": {
      if (frame.newSettings === null) {
        throw new Error("expected a settings tuple");
      }
      const { ultracode: _ultracode, ...newSettings } = frame.newSettings;
      return { ...frame, newSettings };
    }
    default:
      throw new Error("expected a settings-bearing client frame");
  }
}

// Cover settings, nullable newSettings and the bare permissionMode field.
const MODE_BEARING_FRAME_KINDS: ReadonlyArray<{
  readonly kind: string;
  readonly build: (permissionMode: string) => Record<string, unknown>;
}> = [
  {
    kind: "send",
    build: (permissionMode) => ({
      kind: "send",
      ...ownerActionFields("action-send"),
      messageId: "message-1",
      content: { type: "doc", content: [] },
      sender: { type: "user", userId: "user-1" },
      settings: runSettings(permissionMode),
      accountContext: { type: "PERSONAL" },
    }),
  },
  {
    kind: "editUserMessage",
    build: (permissionMode) => ({
      kind: "editUserMessage",
      ...ownerActionFields("action-edit"),
      targetMessageId: "message-1",
      messageId: "message-2",
      content: { type: "doc", content: [] },
      sender: { type: "user", userId: "user-1" },
      settings: runSettings(permissionMode),
      accountContext: { type: "PERSONAL" },
      revertFileChanges: false,
    }),
  },
  {
    kind: "queueSteerNow",
    build: (permissionMode) => ({
      kind: "queueSteerNow",
      ...ownerActionFields("action-steer"),
      queueItemId: "queue-1",
      newSettings: runSettings(permissionMode),
    }),
  },
  {
    kind: "queueSettingsUpdate",
    build: (permissionMode) => ({
      kind: "queueSettingsUpdate",
      ...ownerActionFields("action-queue-settings-update"),
      queueItemId: "queue-1",
      settings: runSettings(permissionMode),
      accountContext: { type: "PERSONAL" },
    }),
  },
  {
    kind: "queueSettingsRestamp",
    build: (permissionMode) => ({
      kind: "queueSettingsRestamp",
      ...ownerActionFields("action-queue-settings-restamp"),
      settings: runSettings(permissionMode),
      accountContext: { type: "PERSONAL" },
      excludeQueueItemId: null,
    }),
  },
  {
    kind: "activePermissionModeUpdate",
    build: (permissionMode) => ({
      kind: "activePermissionModeUpdate",
      ...ownerActionFields("action-mode-update"),
      permissionMode,
    }),
  },
];

// Derive the boundary from the predicate. The registry can add newer
// minors without moving the first line supporting auto mode.
function smallestMinorWhereAutoPermissionModeIsSupported(): number {
  for (let minor = 0; minor <= 50; minor += 1) {
    if (supportsAutoPermissionMode({ major: 1, minor })) return minor;
  }
  throw new Error(
    "supportsAutoPermissionMode never turned true within the scanned range",
  );
}
const AUTO_MINOR = smallestMinorWhereAutoPermissionModeIsSupported();
const AUTO_LINE: SchemaVersion = { major: 1, minor: AUTO_MINOR };

// The two tiers immediately below the cliff, expressed as offsets so they move
// with it. `AUTO_MINOR - 1` is main's draft-image line (it gained a server
// surface and kept the older client enum) and `- 2` is the shell-host line.
// Both are pre-`auto`, which is the case that proves those freezes are
// separate axes from this one.
const BELOW_AUTO: SchemaVersion = { major: 1, minor: AUTO_MINOR - 1 };
const TWO_BELOW_AUTO: SchemaVersion = { major: 1, minor: AUTO_MINOR - 2 };

describe("projectChatClientFrameForVersion: the auto cliff at the live chat.subscribe line", () => {
  for (const frameKind of MODE_BEARING_FRAME_KINDS) {
    it(`refuses ${frameKind.kind} carrying "${AUTO_MODE}" two minors below the auto line`, () => {
      const frame = parseLiveClientFrame(frameKind.build(AUTO_MODE));

      expect(() =>
        projectChatClientFrameForVersion(frame, TWO_BELOW_AUTO),
      ).toThrow(
        `permissionMode "auto" requires chat.subscribe@1.${AUTO_MINOR} or newer`,
      );
    });

    it(`leaves ${frameKind.kind} carrying "${PRE_AUTO_SAMPLE_MODE}" unaffected two minors below the auto line`, () => {
      const frame = parseLiveClientFrame(frameKind.build(PRE_AUTO_SAMPLE_MODE));

      const projected = projectChatClientFrameForVersion(frame, TWO_BELOW_AUTO);
      if (frame.kind === "activePermissionModeUpdate") {
        expect(projected).toBe(frame);
      } else {
        expect(projected).toEqual(frameWithoutUltracodeTuple(frame));
      }
    });

    it(`refuses ${frameKind.kind} carrying "${AUTO_MODE}" one minor below the auto line - still pre-auto`, () => {
      const frame = parseLiveClientFrame(frameKind.build(AUTO_MODE));

      expect(() => projectChatClientFrameForVersion(frame, BELOW_AUTO)).toThrow(
        `permissionMode "auto" requires chat.subscribe@1.${AUTO_MINOR} or newer`,
      );
    });

    it(`passes ${frameKind.kind} carrying "${AUTO_MODE}" on the auto line`, () => {
      const frame = parseLiveClientFrame(frameKind.build(AUTO_MODE));
      const projected = projectChatClientFrameForVersion(frame, AUTO_LINE);
      if (frame.kind === "activePermissionModeUpdate") {
        expect(projected).toBe(frame);
      } else {
        expect(projected).toEqual(frameWithoutUltracodeTuple(frame));
      }
    });

    it(`refuses ${frameKind.kind} carrying "${AUTO_MODE}" when the handshake has not resolved (null)`, () => {
      const frame = parseLiveClientFrame(frameKind.build(AUTO_MODE));

      expect(() => projectChatClientFrameForVersion(frame, null)).toThrow(
        `permissionMode "auto" requires chat.subscribe@1.${AUTO_MINOR} or newer`,
      );
    });
  }

  it('does not throw for queueSteerNow with newSettings: null on 1.10 - the guard reads a mode, not "any settings"', () => {
    const frame = parseLiveClientFrame({
      kind: "queueSteerNow",
      ...ownerActionFields("action-steer-null"),
      queueItemId: "queue-1",
      newSettings: null,
    });

    expect(projectChatClientFrameForVersion(frame, TWO_BELOW_AUTO)).toBe(frame);
  });
});

describe("supportsAutoPermissionMode", () => {
  // Use offsets to keep adjacent tiers covered if the boundary moves.
  it("is false below the auto line, the two tiers beneath it included", () => {
    expect(
      supportsAutoPermissionMode({ major: 1, minor: AUTO_MINOR - 1 }),
    ).toBe(false);
    expect(
      supportsAutoPermissionMode({ major: 1, minor: AUTO_MINOR - 2 }),
    ).toBe(false);
    expect(supportsAutoPermissionMode({ major: 1, minor: 0 })).toBe(false);
  });

  it("is true at and above the auto line", () => {
    expect(supportsAutoPermissionMode({ major: 1, minor: AUTO_MINOR })).toBe(
      true,
    );
    // A fixed minor could duplicate the boundary case and miss the next tier.
    expect(
      supportsAutoPermissionMode({ major: 1, minor: AUTO_MINOR + 1 }),
    ).toBe(true);
  });

  it("is false when the handshake has not resolved (null)", () => {
    expect(supportsAutoPermissionMode(null)).toBe(false);
  });
});

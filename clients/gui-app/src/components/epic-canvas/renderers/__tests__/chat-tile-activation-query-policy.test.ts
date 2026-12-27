import { describe, expect, it } from "vitest";
import { chatTileActivationQueryPolicy } from "@/components/epic-canvas/renderers/chat-tile-activation-query-policy";

describe("chatTileActivationQueryPolicy", () => {
  it("disables action-only activation queries for a locked published-chat copy", () => {
    expect(
      chatTileActivationQueryPolicy({
        isCopy: true,
        readOnlyNotice: "This is a read-only synced copy.",
        surfaceVisible: true,
        surfaceFocused: true,
        hasWorktreeBinding: true,
        asksAccess: false,
      }),
    ).toEqual({
      refreshMissingWorktreePaths: false,
      discoverActionSlashCommands: false,
    });
  });

  it("preserves all activation queries for an active live chat", () => {
    expect(
      chatTileActivationQueryPolicy({
        isCopy: false,
        readOnlyNotice: null,
        surfaceVisible: true,
        surfaceFocused: true,
        hasWorktreeBinding: true,
        asksAccess: false,
      }),
    ).toEqual({
      refreshMissingWorktreePaths: true,
      discoverActionSlashCommands: true,
    });
  });

  it("keeps ordinary activity gates for an inactive live chat", () => {
    expect(
      chatTileActivationQueryPolicy({
        isCopy: false,
        readOnlyNotice: null,
        surfaceVisible: false,
        surfaceFocused: false,
        hasWorktreeBinding: true,
        asksAccess: false,
      }),
    ).toEqual({
      refreshMissingWorktreePaths: false,
      discoverActionSlashCommands: false,
    });
  });

  it("disables copy-only activation queries for a resting copy with no lock notice", () => {
    expect(
      chatTileActivationQueryPolicy({
        isCopy: true,
        readOnlyNotice: null,
        surfaceVisible: true,
        surfaceFocused: true,
        hasWorktreeBinding: true,
        asksAccess: false,
      }),
    ).toEqual({
      refreshMissingWorktreePaths: false,
      discoverActionSlashCommands: false,
    });
  });

  it("asks nothing of a live chat whose host still asks for access", () => {
    expect(
      chatTileActivationQueryPolicy({
        isCopy: false,
        readOnlyNotice: null,
        surfaceVisible: true,
        surfaceFocused: true,
        hasWorktreeBinding: true,
        asksAccess: true,
      }),
    ).toEqual({
      refreshMissingWorktreePaths: false,
      discoverActionSlashCommands: false,
    });
  });
});

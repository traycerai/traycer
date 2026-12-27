import { describe, expect, it } from "vitest";
import type { ReturnView } from "@/components/settings/environment/connector-return-broker";
import {
  discordRowState,
  type BotInDiscord,
  type DiscordRowFacts,
} from "../discord/discord-row-model";
import { formatClockTime } from "@/lib/relative-time";

const SINCE = Date.parse("2026-12-20T09:15:00.000Z");
const SERVER = { serverId: "1", name: "Alpha" };

function inServer(state: BotInDiscord["state"]): BotInDiscord {
  return {
    canEdit: true,
    installKey: "K",
    id: "row-1",
    server: SERVER,
    name: "Triage Bot",
    state,
  };
}

const LIVE = inServer({
  kind: "live",
  installKey: "K",
  openUrl: "https://discord.com/channels/1",
  reconnectingSince: null,
  nameTaken: null,
});

const PERSON_WAIT: BotInDiscord = {
  canEdit: true,
  installKey: null,
  id: "row-1",
  server: null,
  name: "Triage Bot",
  state: { kind: "waiting", for: "person" },
};

const LIVE_NAME_TAKEN: BotInDiscord = {
  ...LIVE,
  state: {
    kind: "live",
    installKey: "K",
    openUrl: "https://discord.com/channels/1",
    reconnectingSince: null,
    nameTaken: {
      kind: "name_taken",
      name: "Release Notes",
      suggestion: "Release Notes 2",
      serverName: "Traycer connector test",
    },
  },
};

const FACTS: DiscordRowFacts = {
  entry: LIVE,
  canEdit: true,
  pending: null,
  failed: null,
  attempt: null,
  askedName: null,
  newName: null,
};

function failedTrip(code: string): ReturnView {
  return {
    github: false,
    askers: [],
    key: "discord",
    name: "Discord",
    catalogueId: "discord",
    phase: 1,
    state: { kind: "failed" },
    busy: false,
    doing: null,
    failure: { code, reason: null, approvalUrl: null },
    browserFailed: false,
    approvedPlace: null,
    second: false,
    cancelling: false,
    exhausted: false,
    copyLimit: false,
    line: null,
    workspace: null,
    bots: [],
    teamsApproval: null,
    discordInstall: null,
    discord: null,
  };
}

describe("a Discord row's line", () => {
  it("says the server is full, with a way to try again or leave", () => {
    const state = discordRowState({
      ...FACTS,
      entry: inServer({
        kind: "refused",
        refusal: { kind: "no_room", serverName: "Alpha" },
      }),
    });

    expect(state.status).toEqual({
      text: "Alpha has 250 roles, Discord’s limit",
      tone: "blocked",
    });
    expect(state.button?.label).toBe("Try again");
    expect(state.leaves).toBe(true);
  });

  it("shows a live bot as live, whatever an earlier trip failed with", () => {
    expect(
      discordRowState({ ...FACTS, attempt: failedTrip("unauthorized") }),
    ).toEqual(discordRowState(FACTS));
  });

  it("waits for Discord's new name while keeping the open button and menu", () => {
    const state = discordRowState({ ...FACTS, newName: "Triage Ops" });

    expect(state.status).toEqual({
      text: "Renaming in Discord…",
      tone: "waiting",
    });
    expect(state.button?.label).toBe("Open in Discord");
    expect(state.menu).toBe(true);
  });

  it("shows the ordinary line once Discord has the renamed name", () => {
    const state = discordRowState({ ...FACTS, newName: "Triage Bot" });

    expect(state.status).toEqual({
      text: "@Triage Bot · Alpha",
      tone: "plain",
    });
    expect(state.button?.label).toBe("Open in Discord");
    expect(state.menu).toBe(true);
  });

  it("offers a rename when Discord rejected the live bot's new name", () => {
    const state = discordRowState({ ...FACTS, entry: LIVE_NAME_TAKEN });

    expect(state.status).toEqual({
      text: "Traycer connector test already has @Release Notes",
      tone: "blocked",
    });
    expect(state.suggestedName).toBe("Release Notes 2");
    expect(state.renames).toBe(true);
    expect(state.menu).toBe(true);
    expect(state.leaves).toBe(false);
    expect(state.button?.label).toBe("Open in Discord");
  });

  it("waits for a newer rename after Discord rejected an earlier name", () => {
    const state = discordRowState({
      ...FACTS,
      entry: LIVE_NAME_TAKEN,
      newName: "Release Notes 3",
    });

    expect(state.status).toEqual({
      text: "Renaming in Discord…",
      tone: "waiting",
    });
    expect(state.renames).toBe(false);
    expect(state.button?.label).toBe("Open in Discord");
  });

  it("drops an old refusal when the person renames back to Discord's live name", () => {
    const state = discordRowState({
      ...FACTS,
      entry: LIVE_NAME_TAKEN,
      newName: "Triage Bot",
    });

    expect(state.status).toEqual({
      text: "@Triage Bot · Alpha",
      tone: "plain",
    });
    expect(state.suggestedName).toBeNull();
  });

  it("uses the live list after an add answer is lost", () => {
    const state = discordRowState({
      ...FACTS,
      entry: { ...LIVE, name: "Release Notes 3" },
      failed: "add",
      askedName: "Release Notes 3",
    });

    expect(state.status).toEqual({
      text: "@Release Notes 3 · Alpha",
      tone: "plain",
    });
  });

  it("shows a pending rename while the add is in flight", () => {
    const state = discordRowState({
      ...FACTS,
      entry: LIVE_NAME_TAKEN,
      pending: "add",
    });

    expect(state.status).toEqual({
      text: "Renaming in Discord…",
      tone: "waiting",
    });
  });

  it("keeps the typed rename after its add fails", () => {
    const state = discordRowState({
      ...FACTS,
      entry: LIVE_NAME_TAKEN,
      failed: "add",
      askedName: "Release Notes 3",
    });

    expect(state.status).toEqual({
      text: "Couldn't rename it. Try again.",
      tone: "failed",
    });
    expect(state.suggestedName).toBe("Release Notes 3");
  });

  it("shows the taken name and Open to a read-only viewer without its field", () => {
    const state = discordRowState({
      ...FACTS,
      entry: LIVE_NAME_TAKEN,
      canEdit: false,
    });

    expect(state.status).toEqual({
      text: "Traycer connector test already has @Release Notes",
      tone: "blocked",
    });
    expect(state.button?.label).toBe("Open in Discord");
    expect(state.suggestedName).toBeNull();
  });

  it("says since when Discord has not answered, with the menu and no way there", () => {
    const state = discordRowState({
      ...FACTS,
      newName: "Triage Ops",
      entry: inServer({
        kind: "live",
        installKey: "K",
        openUrl: "https://discord.com/channels/1",
        reconnectingSince: SINCE,
        nameTaken: null,
      }),
    });

    expect(state.status).toEqual({
      text: `Reconnecting since ${formatClockTime(SINCE)}`,
      tone: "waiting",
    });
    expect(state.button).toBeNull();
    expect(state.menu).toBe(true);
  });

  it.each([
    {
      row: "a bot in the server",
      entry: LIVE,
      button: "Open in Discord",
      leaves: false,
    },
    {
      row: "a row without a menu",
      entry: PERSON_WAIT,
      button: "Try again",
      leaves: true,
    },
  ])("says a failed add on $row", ({ entry, button, leaves }) => {
    const state = discordRowState({ ...FACTS, entry, failed: "add" });

    expect(state.status).toEqual(
      entry === LIVE
        ? { text: "@Triage Bot · Alpha", tone: "plain" }
        : { text: "Couldn't add it. Try again.", tone: "failed" },
    );
    expect(state.button?.label).toBe(button);
    expect(state.leaves).toBe(leaves);
  });

  it.each([
    { entry: LIVE, line: "Couldn't remove it. Try again." },
    { entry: PERSON_WAIT, line: "Couldn't cancel. Try again." },
  ])("says $line", ({ entry, line }) => {
    const state = discordRowState({ ...FACTS, entry, failed: "remove" });

    expect(state.status).toEqual({ text: line, tone: "failed" });
  });

  it.each([
    {
      code: "connector_state_expired",
      line: "Couldn't connect.",
      button: "Try again",
    },
    {
      code: "unauthorized",
      line: "Sign in to Traycer",
      button: undefined,
    },
  ])("says why a trip failed with $code", ({ code, line, button }) => {
    const state = discordRowState({
      ...FACTS,
      entry: PERSON_WAIT,
      attempt: failedTrip(code),
    });

    expect(state.status).toEqual({ text: line, tone: "failed" });
    expect(state.button?.label).toBe(button);
    expect(state.leaves).toBe(true);
  });
});

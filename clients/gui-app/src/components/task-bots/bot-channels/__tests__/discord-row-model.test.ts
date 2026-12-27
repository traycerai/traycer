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
  return { id: "row-1", server: SERVER, name: "Triage Bot", state };
}

const LIVE = inServer({
  kind: "live",
  installKey: "K",
  openUrl: "https://discord.com/channels/1",
  reconnectingSince: null,
  nameTaken: null,
});

const PERSON_WAIT: BotInDiscord = {
  id: "row-1",
  server: null,
  name: "Triage Bot",
  state: { kind: "waiting", for: "person" },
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

  it("says since when Discord has not answered, with the menu and no way there", () => {
    const state = discordRowState({
      ...FACTS,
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

    expect(state.status).toEqual({
      text: "Couldn't add it. Try again.",
      tone: "failed",
    });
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

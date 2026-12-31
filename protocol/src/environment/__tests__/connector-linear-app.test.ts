import { describe, expect, it } from "vitest";
import {
  isLinearUiUrl,
  linearAppReplyReaderSchema,
  linearAppReplySchema,
} from "../connector-linear-app";
import {
  connectorReturnOutcomeAnswerReaderSchema,
  connectorReturnOutcomeAnswerSchema,
} from "../connector-returns";

const origin = "https://traycer.example";
const waiting = {
  state: "waiting",
  ref: {
    installKey: "11111111-1111-4111-8111-111111111111",
    ownershipGeneration: "22222222-2222-4222-8222-222222222222",
    stamp: "33333333-3333-4333-8333-333333333333",
  },
  workspaceName: "Acme",
  workspaceUrl: "https://linear.app/acme",
  name: null,
  number: 1,
  expiresAt: "2026-12-27T03:00:00Z",
  actions: ["cancel"],
};

describe("a bot's Linear app", () => {
  it("reads a newer server's row and keeps the identity needed for Cancel", () => {
    const launchUrl = `${origin}/connect/launch#launch-id`;
    const reply = {
      linearApp: {
        ...waiting,
        ref: { ...waiting.ref, extra: true },
        extra: true,
      },
      launchUrl,
    };
    expect(linearAppReplyReaderSchema.parse(reply)).toEqual({
      linearApp: waiting,
      launchUrl,
    });
    expect(linearAppReplySchema.safeParse(reply).success).toBe(false);
  });

  it("cannot send the person to Linear and give them an admin link together", () => {
    const adminLink = {
      url: `${origin}/linear/approve#admin-id`,
      expiresAt: waiting.expiresAt,
    };
    const reply = { linearApp: waiting, adminLink };
    expect(linearAppReplySchema.parse(reply)).toEqual(reply);
    const both = { ...reply, launchUrl: `${origin}/connect/launch#launch-id` };
    for (const schema of [linearAppReplySchema, linearAppReplyReaderSchema])
      expect(schema.safeParse(both).success).toBe(false);
  });

  it("keeps a launch on the configured site and separate from admin approval", () => {
    const url = `${origin}/connect/launch#launch-id`;
    expect(isLinearUiUrl(url, origin, "/connect/launch")).toBe(true);
    expect(isLinearUiUrl(url, origin, "/linear/approve")).toBe(false);
    expect(isLinearUiUrl(url, "https://other.example", "/connect/launch")).toBe(
      false,
    );
  });

  it("reads a connected workspace with or without approval to name bots", () => {
    const connected = { kind: "connected", workspaceLabel: "Acme" };
    const linearNamingUrl =
      "https://linear.app/oauth/authorize?actor=user&client_id=naming&redirect_uri=https%3A%2F%2Ftraycer.example%2Fconnector%2Foauth%2Fcallback%2Flinear-person&response_type=code&scope=write%2Cadmin&state=ln1_fixture";
    for (const schema of [
      connectorReturnOutcomeAnswerSchema,
      connectorReturnOutcomeAnswerReaderSchema,
    ]) {
      expect(schema.parse(connected)).toEqual(connected);
      const named = { ...connected, linearNamingUrl };
      expect(schema.parse(named)).toEqual(named);
      expect(
        schema.safeParse({
          ...connected,
          linearNamingUrl: linearNamingUrl.replace(
            "write%2Cadmin",
            "read%2Cwrite",
          ),
        }).success,
      ).toBe(false);
    }
  });
});

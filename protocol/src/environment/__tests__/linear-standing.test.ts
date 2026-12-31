import { describe, expect, it } from "vitest";
import type {
  EnvironmentConnectorSummary,
  GithubConnectorSummary,
} from "../connector-installs";
import {
  linearNeed,
  linearNeedLine,
  type LinearNeed,
} from "../linear-standing";

const READ_AT = Date.parse("2026-12-20T12:00:00.000Z");
const LATER = "2026-12-27T12:00:00.000Z";

type Status = "connected" | "awaiting_approval" | "disconnected";
type Linear = NonNullable<
  Exclude<EnvironmentConnectorSummary, GithubConnectorSummary>["linear"]
>;

function service(
  catalogueId: "linear" | "slack",
  status: Status,
  statusReason: string | null,
  linear: Linear,
): EnvironmentConnectorSummary {
  return {
    catalogueId,
    linear,
    tools: { status: "disconnected", serverId: null },
    events: {
      status,
      installs: [
        {
          id: "install-1",
          environmentId: "env-1",
          provider: catalogueId,
          vendorAccountId: "workspace-1",
          vendorAccountLabel: "Acme",
          botAddress: null,
          status,
          statusReason,
        },
      ],
    },
    actionSnapshot: { tools: null, install: null },
  };
}

const NO_WAIT: Linear = { workspaceUrlKey: "acme", adminWait: null };

function waiting(expiresAt: string, mine: boolean): Linear {
  return { workspaceUrlKey: "acme", adminWait: { expiresAt, mine } };
}

describe("what Linear's connection waits for", () => {
  it.each<{
    state: string;
    status: Status;
    reason: string | null;
    linear: Linear;
    kind: LinearNeed["kind"];
    personal: string;
    team: string;
  }>([
    {
      state: "an admin is needed",
      status: "awaiting_approval",
      reason: "linear_admin_needed",
      linear: NO_WAIT,
      kind: "admin",
      personal: "Bots need a Linear admin · Acme",
      team: "Needs a Linear admin · Acme",
    },
    {
      state: "a link was copied",
      status: "awaiting_approval",
      reason: "linear_admin_needed",
      linear: waiting(LATER, false),
      kind: "admin",
      personal: "Waiting for a Linear admin · Acme",
      team: "Waiting for a Linear admin · Acme",
    },
    {
      state: "the person's approval ended",
      status: "disconnected",
      reason: "linear_person_ended",
      linear: NO_WAIT,
      kind: "approval",
      personal: "Needs approval again · Acme",
      team: "Needs approval again · Acme",
    },
    {
      state: "the person's approval ended, the parts reading connected",
      status: "connected",
      reason: "linear_person_ended",
      linear: NO_WAIT,
      kind: "approval",
      personal: "Needs approval again · Acme",
      team: "Needs approval again · Acme",
    },
    {
      state: "the credential was revoked",
      status: "disconnected",
      reason: "credential_revoked",
      linear: NO_WAIT,
      kind: "approval",
      personal: "Needs approval again · Acme",
      team: "Needs approval again · Acme",
    },
    {
      state: "a sign-in was refused",
      status: "disconnected",
      reason: "sign_in_refused",
      linear: NO_WAIT,
      kind: "approval",
      personal: "Needs approval again · Acme",
      team: "Needs approval again · Acme",
    },
    {
      state: "no team can be read",
      status: "connected",
      reason: "linear_no_teams",
      linear: NO_WAIT,
      kind: "teams",
      personal: "Connected · Acme · No Linear teams yet",
      team: "Connected · Acme · No Linear teams yet",
    },
  ])(
    "says so where $state, for Linear alone",
    ({ status, reason, linear, kind, personal, team }) => {
      const need = linearNeed(
        service("linear", status, reason, linear),
        READ_AT,
      );
      if (need === null) throw new Error("Linear waits for nothing.");
      expect(need.kind).toBe(kind);
      expect(linearNeedLine(need, true)).toBe(personal);
      expect(linearNeedLine(need, false)).toBe(team);
      expect(
        linearNeed(service("slack", status, reason, linear), READ_AT),
      ).toBeNull();
    },
  );

  it.each([
    {
      when: "a second after the read",
      offset: 1_000,
      asked: { mine: true },
    },
    { when: "a second before it", offset: -1_000, asked: null },
  ])(
    "counts a link that ends $when against the read, not against now",
    ({ offset, asked }) => {
      // Both ends are long past or far ahead of the clock the test runs on.
      for (const readAt of [Date.parse("2001-01-01T00:00:00.000Z"), READ_AT]) {
        const expiresAt = new Date(readAt + offset).toISOString();
        expect(
          linearNeed(
            service(
              "linear",
              "awaiting_approval",
              "linear_admin_needed",
              waiting(expiresAt, true),
            ),
            readAt,
          ),
        ).toEqual({ kind: "admin", workspace: "Acme", asked });
      }
    },
  );

  it.each([
    {
      key: "acme works",
      url: "https://linear.app/acme%20works/settings/applications",
    },
    { key: null, url: null },
  ])("names the workspace's page of apps $url", ({ key, url }) => {
    expect(
      linearNeed(
        service("linear", "connected", "linear_no_teams", {
          workspaceUrlKey: key,
          adminWait: null,
        }),
        READ_AT,
      ),
    ).toEqual({ kind: "teams", workspace: "Acme", url });
  });
});

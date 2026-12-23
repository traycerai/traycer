import { describe, expect, it } from "vitest";
import {
  proposalCardView,
  type ProposalCardView,
  type ProposalConnectorPart,
  type ProposalEnvironmentRead,
  type ProposalListedConnector,
  type ProposalServicesRead,
} from "@/components/chat/segments/connector-proposal-policy";

const ENVIRONMENT: ProposalEnvironmentRead = {
  kind: "environment",
  environmentId: "env-1",
};

function part(status: string): ProposalConnectorPart {
  return { status };
}

function row(
  catalogueId: string,
  tools: ProposalConnectorPart | null,
  events: ProposalConnectorPart | null,
): ProposalListedConnector {
  return { catalogueId, tools, events };
}

function success(
  connectors: readonly ProposalListedConnector[],
): ProposalServicesRead {
  return { kind: "success", connectors };
}

function view(input: {
  readonly catalogueId?: string;
  readonly dismissed?: boolean;
  readonly environment?: ProposalEnvironmentRead;
  readonly services?: ProposalServicesRead;
  readonly connectReady?: boolean;
}): ProposalCardView {
  return proposalCardView({
    catalogueId: input.catalogueId ?? "slack",
    dismissed: input.dismissed ?? false,
    environment: input.environment ?? ENVIRONMENT,
    services: input.services ?? success([]),
    connectReady: input.connectReady ?? true,
  });
}

describe("proposalCardView", () => {
  it("hides an unknown catalogue id", () => {
    expect(
      view({
        catalogueId: "not-in-catalogue",
        services: success([
          row("not-in-catalogue", part("connected"), part("connected")),
        ]),
      }),
    ).toEqual({ kind: "hidden" });
  });

  it("hides a dismissed proposal even when the list would say connected", () => {
    expect(
      view({
        dismissed: true,
        services: success([row("slack", part("connected"), part("connected"))]),
      }),
    ).toEqual({ kind: "hidden" });
  });

  it("stays dismiss-only while the environment is pending or unavailable", () => {
    const connected = success([
      row("slack", part("connected"), part("connected")),
    ]);
    const connectable = success([row("slack", part("disconnected"), null)]);

    expect(
      view({ environment: { kind: "pending" }, services: connected }),
    ).toEqual({ kind: "dismiss-only", name: "Slack" });
    expect(
      view({ environment: { kind: "pending" }, services: connectable }),
    ).toEqual({ kind: "dismiss-only", name: "Slack" });
    expect(
      view({ environment: { kind: "unavailable" }, services: connected }),
    ).toEqual({ kind: "dismiss-only", name: "Slack" });
    expect(
      view({ environment: { kind: "unavailable" }, services: connectable }),
    ).toEqual({ kind: "dismiss-only", name: "Slack" });
  });

  it("stays dismiss-only while services are idle, pending, or closed", () => {
    expect(view({ services: { kind: "idle" } })).toEqual({
      kind: "dismiss-only",
      name: "Slack",
    });
    expect(view({ services: { kind: "pending" } })).toEqual({
      kind: "dismiss-only",
      name: "Slack",
    });
    expect(view({ services: { kind: "closed" } })).toEqual({
      kind: "dismiss-only",
      name: "Slack",
    });
  });

  it("hides a success list that omits the catalogue id", () => {
    expect(
      view({
        services: success([
          row("sentry", part("connected"), part("connected")),
        ]),
      }),
    ).toEqual({ kind: "hidden" });
    expect(view({ services: success([]) })).toEqual({ kind: "hidden" });
  });

  it("hides an entry whose tools and events are both null", () => {
    expect(view({ services: success([row("slack", null, null)]) })).toEqual({
      kind: "hidden",
    });
  });

  it("shows connected when every offered part is connected", () => {
    expect(
      view({ services: success([row("slack", part("connected"), null)]) }),
    ).toEqual({ kind: "connected", name: "Slack" });
    expect(
      view({ services: success([row("slack", null, part("connected"))]) }),
    ).toEqual({ kind: "connected", name: "Slack" });
    expect(
      view({
        services: success([row("slack", part("connected"), part("connected"))]),
      }),
    ).toEqual({ kind: "connected", name: "Slack" });
  });

  it("offers connect when a part is awaiting approval or disconnected", () => {
    const parts = ["awaiting_approval", "disconnected"] as const;
    for (const status of parts) {
      for (const connectReady of [true, false]) {
        expect(
          view({
            connectReady,
            services: success([row("slack", part(status), null)]),
          }),
        ).toEqual({
          kind: "connect",
          name: "Slack",
          connectEnabled: connectReady,
        });
        expect(
          view({
            connectReady,
            services: success([row("slack", null, part(status))]),
          }),
        ).toEqual({
          kind: "connect",
          name: "Slack",
          connectEnabled: connectReady,
        });
      }
    }

    expect(
      view({
        services: success([
          row("slack", part("connected"), part("awaiting_approval")),
        ]),
      }),
    ).toEqual({ kind: "connect", name: "Slack", connectEnabled: true });
    expect(
      view({
        connectReady: false,
        services: success([
          row("slack", part("disconnected"), part("connected")),
        ]),
      }),
    ).toEqual({ kind: "connect", name: "Slack", connectEnabled: false });
  });

  it("uses the catalogue name", () => {
    expect(
      view({
        catalogueId: "slack",
        services: success([row("slack", part("connected"), null)]),
      }),
    ).toEqual({ kind: "connected", name: "Slack" });
    expect(
      view({
        catalogueId: "linear",
        services: success([row("linear", part("connected"), null)]),
      }),
    ).toEqual({ kind: "connected", name: "Linear" });
  });

  describe("GitHub", () => {
    // A native row carries its accounts; the released shape has none.
    function nativeGithub(
      events: ProposalConnectorPart,
    ): ProposalListedConnector {
      const native = {
        catalogueId: "github",
        tools: null,
        events,
        github: { accounts: [] },
      };
      return native;
    }

    it("is dismiss-only on the released shape, whatever its tools and events say", () => {
      for (const events of [null, part("connected"), part("disconnected")]) {
        for (const tools of [part("connected"), part("disconnected")]) {
          expect(
            view({
              catalogueId: "github",
              services: success([row("github", tools, events)]),
            }),
          ).toEqual({ kind: "dismiss-only", name: "GitHub" });
        }
      }
    });

    it("shows connected from an aggregate connected native row", () => {
      expect(
        view({
          catalogueId: "github",
          services: success([nativeGithub(part("connected"))]),
        }),
      ).toEqual({ kind: "connected", name: "GitHub" });
    });

    it.each(["disconnected", "awaiting_approval"])(
      "offers connect from a %s native row, as ready as the caller says",
      (status) => {
        for (const connectReady of [true, false]) {
          expect(
            view({
              catalogueId: "github",
              connectReady,
              services: success([nativeGithub(part(status))]),
            }),
          ).toEqual({
            kind: "connect",
            name: "GitHub",
            connectEnabled: connectReady,
          });
        }
      },
    );
  });
});

import type { ComponentProps } from "react";
import { screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { offerPagerDuty } from "@/components/settings/environment/__tests__/connector-return-runtime-test-support";
import {
  CONNECTOR_ACCESS_ENDED,
  type EnvironmentConnectorsResponse,
  type EnvironmentConnectorSummary,
} from "@traycer/protocol/environment/connector-installs";
import type { EnvironmentListResponseV11 } from "@traycer/protocol/host/environment/contracts";
import type { ConnectorProposalStamp } from "@traycer/protocol/persistence/epic/connector-proposal";
import type { EndedConnection } from "@/components/chat/segments/connector-ended";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { EMPTY_ACTION_SNAPSHOT } from "@/components/settings/environment/__tests__/environment-connectors-support";
import {
  installOwnEnvironmentTransport,
  jsonResponse,
} from "@/hooks/environment/__tests__/own-environment-authn-test-support";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  CHAT_ID,
  ENVIRONMENT_ID,
  EPIC_ID,
  environmentAnswer,
  harness,
  renderLive,
  servicesAnswer,
  type LiveRender,
} from "./connector-proposal-live-test-support";

export const TEAM_LABEL = "Acme Team";
export const BOT_NAME = "Incident triage";
export const INSTALL_KEY = "77777777-7777-4777-8777-777777777777";
/** A card beside the one under test, which stays a proposal. */
export const PROPOSED_BLOCK = "proposed-block";

interface Stage {
  /** What the proposal's stamp carries. */
  purpose: ConnectorProposalStamp["purpose"];
  /** Why the card stands in the chat, when it isn't a proposal. */
  ended: EndedConnection | undefined;
  /** The task the chat is in, which names the bot. */
  task: OpenedStoreForTest | null;
  /** What the webhook's switch-on route answers. */
  switchOn: (() => Response | Promise<Response>) | undefined;
}

const stage = vi.hoisted((): Stage => ({
  purpose: undefined,
  ended: undefined,
  task: null,
  switchOn: undefined,
}));

// The shared rigs render the card with neither a task session nor a purpose.
vi.mock(
  "@/components/chat/segments/connector-proposal-live",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/chat/segments/connector-proposal-live")
      >();
    return {
      ...actual,
      ConnectorProposalLive: (
        props: ComponentProps<typeof actual.ConnectorProposalLive>,
      ) => {
        const ended =
          props.blockId === PROPOSED_BLOCK ? undefined : stage.ended;
        return (
          <EpicSessionContext.Provider value={stage.task}>
            <actual.ConnectorProposalLive
              // The card of an ended connection is one of its own.
              key={ended === undefined ? "proposed" : "ended"}
              {...props}
              purpose={stage.purpose ?? props.purpose}
              ended={ended}
            />
          </EpicSessionContext.Provider>
        );
      },
    };
  },
);

export function installPagerDutyStage(): void {
  beforeEach(() => {
    offerPagerDuty();
    const task = openStoreForTest({
      epicId: EPIC_ID,
      userId: null,
      factories: silentLaneFactories(),
      writeCommand: null,
    });
    task.store.setState({
      chats: {
        allIds: [CHAT_ID],
        byId: { [CHAT_ID]: chatProjection(CHAT_ID, { title: BOT_NAME }) },
      },
    });
    stage.task = task;
  });
  afterEach(() => {
    stage.task?.dispose();
    stage.task = null;
    stage.purpose = undefined;
    stage.ended = undefined;
    stage.switchOn = undefined;
  });
}

export function proposeFor(purpose: ConnectorProposalStamp["purpose"]): void {
  stage.purpose = purpose;
}

export function endedBy(ended: EndedConnection): void {
  stage.ended = ended;
}

export const SWITCH_ON_PATH = `/api/v3/environments/${ENVIRONMENT_ID}/connector-services/pagerduty/webhook/switch-on`;

export function answerSwitchOn(
  answer: () => Response | Promise<Response>,
): void {
  stage.switchOn = answer;
}

export type TeamRole = "editor" | "viewer";

export function teamDirectory(role: TeamRole): EnvironmentListResponseV11 {
  return {
    environments: [
      {
        environmentId: ENVIRONMENT_ID,
        ownerKind: "organization",
        ownerId: "team-1",
        roomId: "room-team",
        label: TEAM_LABEL,
        effectiveRole: role,
        kind: "team",
        hostCount: 1,
        // A team's name is its handle.
        providerHandle: TEAM_LABEL,
      },
    ],
  };
}

export function connectedPagerDuty(
  addsNotes: boolean | undefined,
): EnvironmentConnectorSummary {
  return {
    catalogueId: "pagerduty",
    tools: null,
    events: {
      status: "connected",
      installs: [
        {
          id: INSTALL_KEY,
          environmentId: ENVIRONMENT_ID,
          provider: "pagerduty",
          vendorAccountId: "acme",
          vendorAccountLabel: "acme",
          botAddress: null,
          status: "connected",
          statusReason: null,
          ...(addsNotes === undefined ? {} : { addsNotes }),
        },
      ],
    },
    actionSnapshot: {
      tools: null,
      install: {
        installKey: INSTALL_KEY,
        ownershipGeneration: "88888888-8888-4888-8888-888888888888",
        credentialRevision: 1,
      },
    },
  };
}

/** Connected, with a webhook that sends nothing. */
export function stoppedPagerDuty(
  statusReason: "webhook_off" | "webhook_deleted",
): EnvironmentConnectorSummary {
  const row = connectedPagerDuty(true);
  const install = row.events?.installs[0];
  if (install === undefined) throw new Error("the row has no connection");
  return {
    ...row,
    events: {
      status: "connected",
      installs: [{ ...install, statusReason }],
    },
  };
}

/** PagerDuty took the access back, and nobody has connected it since. */
export function endedPagerDuty(): EnvironmentConnectorSummary {
  const row = connectedPagerDuty(true);
  const install = row.events?.installs[0];
  if (install === undefined) throw new Error("the row has no connection");
  return {
    ...row,
    events: {
      status: "disconnected",
      installs: [
        {
          ...install,
          status: "disconnected",
          statusReason: CONNECTOR_ACCESS_ENDED,
        },
      ],
    },
  };
}

export function unconnected(catalogueId: string): EnvironmentConnectorSummary {
  return {
    catalogueId,
    tools: null,
    events: { status: "disconnected", installs: [] },
    actionSnapshot: EMPTY_ACTION_SNAPSHOT,
  };
}

export function servicesOf(row: EnvironmentConnectorSummary): () => Response {
  const body: EnvironmentConnectorsResponse = { connectors: [row] };
  return () => jsonResponse(200, body);
}

export interface Member {
  readonly userId: string;
  readonly name: string | null;
  readonly role: "admin" | "editor" | "viewer";
}

export interface PagerDutyCard {
  readonly live: LiveRender;
  readonly usageParts: () => readonly string[];
  /** Every read the card started has answered, the one of who connected too. */
  readonly settled: () => Promise<void>;
}

/** The card as a team member with `role` sees it. */
export function mountMemberCard(input: {
  readonly role: TeamRole;
  readonly row: EnvironmentConnectorSummary;
  readonly members: readonly Member[];
  readonly connectedBy: string | null;
  readonly peerBlockId?: string;
}): PagerDutyCard {
  const runtime = harness.runtime;
  if (runtime === null) throw new Error("auth runtime was not started");
  const environment = `/api/v3/environments/${ENVIRONMENT_ID}`;
  let membersReads = 0;
  harness.transport?.restore();
  harness.transport = installOwnEnvironmentTransport((request) => {
    const { pathname } = request.url;
    if (pathname === `${environment}/members`) {
      membersReads += 1;
      return jsonResponse(200, {
        members: input.members.map((member) => ({
          id: `membership-${member.userId}`,
          email: "",
          user: { id: member.userId, name: member.name, avatarUrl: null },
          effectiveRole: member.role,
          linkedPlan: false,
          inviteState: "accepted",
          invitedAddress: null,
        })),
        viewer: {
          effectiveRole: input.role,
          legacyRoleNoticeSeenAt: null,
          legacyMembers: [],
        },
      });
    }
    if (pathname === SWITCH_ON_PATH && request.method === "POST") {
      return stage.switchOn?.();
    }
    if (pathname === `${environment}/hosts`) {
      return jsonResponse(200, { hosts: [] });
    }
    return servicesAnswer(request);
  }, teamDirectory(input.role));
  harness.servicesRoute = servicesOf(input.row);
  const usage = vi
    .spyOn(runtime.runnerHost, "botConnectorSettings")
    .mockImplementation((_token, request) => {
      if (request.op !== "usage.list" || request.part !== "others")
        return Promise.resolve({ kind: "not_found" });
      return Promise.resolve({
        kind: "ok",
        answer: {
          op: "usage.list",
          usage: {
            environmentId: ENVIRONMENT_ID,
            installs: [
              {
                provider: "pagerduty",
                installKey: INSTALL_KEY,
                connectedBy: input.connectedBy,
                complete: true,
                bots: [],
                total: 0,
              },
            ],
          },
        },
      });
    });
  const live = renderLive({
    environmentResolver: environmentAnswer(ENVIRONMENT_ID),
    connect: vi.fn(),
    dismiss: vi.fn(),
    catalogueId: input.row.catalogueId,
    peerBlockId: input.peerBlockId,
    runner: runtime.runnerHost,
  });
  return {
    live,
    usageParts: () =>
      usage.mock.calls.flatMap(([, request]) =>
        request.op === "usage.list" ? [request.part] : [],
      ),
    settled: async () => {
      await screen.findByRole("status");
      await waitFor(() => {
        expect(usage).toHaveBeenCalled();
        // Somebody else's name is looked up among the members.
        if (input.connectedBy !== "user-1")
          expect(membersReads).toBeGreaterThan(0);
        expect(live.queryClient.isFetching()).toBe(0);
      });
    },
  };
}

export function buttonNames(): string[] {
  return screen.queryAllByRole("button").map((button) => button.textContent);
}

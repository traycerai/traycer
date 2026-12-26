import { describe, expect, it } from "vitest";
import {
  changeTeamsConnection,
  readTeamsConnection,
} from "../configuration-teams-connection";
import type {
  EnvironmentCloud,
  EnvironmentTransportAnswer,
  EnvironmentTransportRequest,
} from "../environment-cloud";
import { createEnvironmentCloud } from "./environment-cloud-test-support";

const ASKED = {
  state: "asked",
  answer: "waiting",
  request: {
    ask: "full",
    link: "https://traycer.example/connect/teams/7k4mq2xd",
  },
} as const;

function cloudAnswering(answer: EnvironmentTransportAnswer): {
  readonly cloud: EnvironmentCloud;
  readonly sent: EnvironmentTransportRequest[];
} {
  const sent: EnvironmentTransportRequest[] = [];
  return {
    cloud: {
      ...createEnvironmentCloud("token"),
      transport: (request) => {
        sent.push(request);
        return Promise.resolve(answer);
      },
    },
    sent,
  };
}

function answered(status: number, body: unknown): EnvironmentTransportAnswer {
  return { status, text: JSON.stringify(body) };
}

describe("an environment's Teams connection", () => {
  it("reads a server without the route as unavailable", async () => {
    const { cloud } = cloudAnswering(answered(404, { code: "ANY" }));

    expect(await readTeamsConnection(cloud, "env-1")).toEqual({
      state: "unavailable",
    });
  });

  it("refuses a read outside the environment even on a server with Teams", async () => {
    const { cloud } = cloudAnswering(
      answered(404, { code: "environment_not_found" }),
    );

    await expect(readTeamsConnection(cloud, "env-1")).rejects.toMatchObject({
      name: "EnvironmentCloudError",
      kind: "not_readable",
    });
  });

  it("asks a Global administrator with the bot's address", async () => {
    const change = { action: "ask_full", botAddress: "bot-addr" } as const;
    const { cloud, sent } = cloudAnswering(answered(200, { teams: ASKED }));

    expect(await changeTeamsConnection(cloud, "env-1", change)).toEqual(ASKED);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.method).toBe("POST");
    expect(new URL(sent[0]?.url ?? "").pathname).toBe(
      "/api/v3/environments/env-1/connector-installs/teams/connection",
    );
    expect(sent[0]?.body).toEqual(change);
  });

  it("answers a refusal as an error", async () => {
    const { cloud } = cloudAnswering(answered(403, { code: "FORBIDDEN" }));

    await expect(
      changeTeamsConnection(cloud, "env-1", { action: "cancel" }),
    ).rejects.toMatchObject({ name: "EnvironmentCloudError" });
  });
});

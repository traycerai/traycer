import { describe, expect, it } from "vitest";
import type {
  EnvironmentTransportAnswer,
  EnvironmentTransportRequest,
} from "../environment-cloud";
import { askPagerDutyTest, readPagerDutyTest } from "../pagerduty-test";
import { createEnvironmentCloud } from "./environment-cloud-test-support";

const WEBHOOK =
  "https://authn.example.test/api/v3/environments/env-1/connector-services/pagerduty/webhook";
const REPORT = {
  installKey: "install-1",
  ownershipGeneration: "generation-1",
  state: "on",
  testAskedAt: "2026-12-12T08:30:00.000Z",
  testArrivedAt: null,
};

function cloudAnswering(answer: EnvironmentTransportAnswer) {
  const sent: EnvironmentTransportRequest[] = [];
  const cloud = {
    ...createEnvironmentCloud("token"),
    transport: (request: EnvironmentTransportRequest) => {
      sent.push(request);
      return Promise.resolve(answer);
    },
  };
  return { cloud, sent };
}

const signal = new AbortController().signal;

describe("PagerDuty's test event", () => {
  it("reads what became of it", async () => {
    const { cloud, sent } = cloudAnswering({
      status: 200,
      text: JSON.stringify(REPORT),
    });

    expect(await readPagerDutyTest(cloud, "env-1", signal)).toEqual(REPORT);
    expect(sent.map(({ method, url }) => [method, url])).toEqual([
      ["GET", WEBHOOK],
    ]);
  });

  it("reads nothing where PagerDuty isn't connected, or the server is older", async () => {
    const { cloud } = cloudAnswering({ status: 404, text: "{}" });

    expect(await readPagerDutyTest(cloud, "env-1", signal)).toBeNull();
  });

  it("asks for another, naming only the connection", async () => {
    const { cloud, sent } = cloudAnswering({
      status: 200,
      text: JSON.stringify(REPORT),
    });
    const shown = {
      installKey: "install-1",
      ownershipGeneration: "generation-1",
      credentialRevision: 3,
    };

    expect(await askPagerDutyTest(cloud, "env-1", shown)).toEqual(REPORT);
    expect(sent.map(({ method, url }) => [method, url])).toEqual([
      ["POST", `${WEBHOOK}/ask-test`],
    ]);
    expect(sent[0]?.body).toEqual({
      installKey: "install-1",
      ownershipGeneration: "generation-1",
    });
  });
});

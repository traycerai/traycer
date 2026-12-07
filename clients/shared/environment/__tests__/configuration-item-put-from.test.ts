import { describe, expect, it } from "vitest";
import { putConfigurationItem } from "../configuration-settings";
import type {
  EnvironmentCloud,
  EnvironmentTransportAnswer,
  EnvironmentTransportRequest,
} from "../environment-cloud";

const PUT_PATH = "/api/v3/environments/env-1/items/variable";
const HISTORY_PATH = "/api/v3/environments/env-1/history";

function authnRow(key: string, os: "any" | "linux") {
  return {
    kind: "variable",
    key,
    os,
    value: { value: "production" },
    revision: 9,
    updatedAt: 5,
    writtenBy: { source: "live", hostId: null, hostName: null },
  };
}

function recordingCloud(put: EnvironmentTransportAnswer): {
  readonly cloud: EnvironmentCloud;
  readonly bodies: unknown[];
  readonly historySubjects: (string | null)[];
} {
  const bodies: unknown[] = [];
  const historySubjects: (string | null)[] = [];
  return {
    bodies,
    historySubjects,
    cloud: {
      authnBaseUrl: "https://authn.example.test",
      bearer: { kind: "cloud", getBearerToken: () => "token" },
      onOriginSignIn: () => true,
      transport: async (request: EnvironmentTransportRequest) => {
        const url = new URL(request.url);
        if (url.pathname === HISTORY_PATH) {
          historySubjects.push(url.searchParams.get("subject"));
          return {
            status: 200,
            text: JSON.stringify({
              entries: [],
              readerScope: "full",
              hostStates: [],
            }),
          };
        }
        expect(url.pathname).toBe(PUT_PATH);
        bodies.push(request.body);
        return put;
      },
    },
  };
}

const SAVED: EnvironmentTransportAnswer = {
  status: 200,
  text: JSON.stringify({ item: null, replayed: false, revision: 5 }),
};

function conflict(current: unknown): EnvironmentTransportAnswer {
  return {
    status: 409,
    text: JSON.stringify({ code: "revision_conflict", current }),
  };
}

const REQUEST = {
  environmentId: "env-1",
  kind: "variable",
  key: "NEXT_ENV",
  os: null,
  value: { value: "development" },
  revision: null,
} as const;

const FROM = { key: "NODE_ENV", os: null, revision: 3 };

describe("putConfigurationItem rename body", () => {
  it("leaves `from` out of the body when it is null, so an older authn still accepts it", async () => {
    const { cloud, bodies } = recordingCloud(SAVED);

    await putConfigurationItem(cloud, { ...REQUEST, from: null });

    expect(bodies).toEqual([
      {
        key: "NEXT_ENV",
        os: null,
        value: { value: "development" },
        revision: null,
        upload: null,
      },
    ]);
    expect(Object.keys(bodies[0] ?? {})).not.toContain("from");
  });

  it("sends `from` unchanged when the put renames a row", async () => {
    const { cloud, bodies } = recordingCloud(SAVED);

    await putConfigurationItem(cloud, { ...REQUEST, from: FROM });

    expect(bodies).toEqual([
      {
        key: "NEXT_ENV",
        os: null,
        value: { value: "development" },
        revision: null,
        upload: null,
        from: FROM,
      },
    ]);
  });
});

describe("putConfigurationItem refusedAt", () => {
  it("is null for a saved answer", async () => {
    const { cloud } = recordingCloud(SAVED);

    expect(
      await putConfigurationItem(cloud, { ...REQUEST, from: FROM }),
    ).toEqual({ outcome: "saved", revision: 5, refusedAt: null });
  });

  it("is the key for a plain put's conflict, and reads that row's history", async () => {
    const { cloud, historySubjects } = recordingCloud(
      conflict(authnRow("NEXT_ENV", "any")),
    );

    const answer = await putConfigurationItem(cloud, {
      ...REQUEST,
      revision: 2,
      from: null,
    });

    expect(answer).toMatchObject({ outcome: "conflict", refusedAt: "key" });
    expect(historySubjects).toEqual(["variable:NEXT_ENV"]);
  });

  it("is the key for a rename whose conflict names the new key, and reads the new key's history", async () => {
    const { cloud, historySubjects } = recordingCloud(
      conflict(authnRow("NEXT_ENV", "any")),
    );

    const answer = await putConfigurationItem(cloud, {
      ...REQUEST,
      from: { ...FROM, os: "any" },
    });

    expect(answer).toMatchObject({ outcome: "conflict", refusedAt: "key" });
    expect(historySubjects).toEqual(["variable:NEXT_ENV"]);
  });

  it("is from for a rename whose conflict names the old key, and reads the old key's history", async () => {
    const { cloud, historySubjects } = recordingCloud(
      conflict(authnRow("NODE_ENV", "any")),
    );

    const answer = await putConfigurationItem(cloud, {
      ...REQUEST,
      from: { ...FROM, os: "any" },
    });

    expect(answer).toMatchObject({ outcome: "conflict", refusedAt: "from" });
    expect(historySubjects).toEqual(["variable:NODE_ENV"]);
  });

  it("is the key for a conflict on the old key under another OS", async () => {
    const { cloud } = recordingCloud(conflict(authnRow("NODE_ENV", "linux")));

    expect(
      await putConfigurationItem(cloud, {
        ...REQUEST,
        from: { ...FROM, os: "any" },
      }),
    ).toMatchObject({ outcome: "conflict", refusedAt: "key" });
  });

  it("is from for a rename whose conflict has no current row, and reads no history", async () => {
    const { cloud, historySubjects } = recordingCloud(conflict(null));

    const answer = await putConfigurationItem(cloud, {
      ...REQUEST,
      from: FROM,
    });

    expect(answer).toEqual({
      outcome: "conflict",
      current: null,
      refusedAt: "from",
    });
    expect(historySubjects).toEqual([]);
  });
});

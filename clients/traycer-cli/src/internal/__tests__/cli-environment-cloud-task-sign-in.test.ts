import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  writeCredentialsFile,
  type StoredCredentials,
} from "@traycer/protocol/config/credentials";
import { createAuthenticatedUserFixture } from "../../../../shared/test-fixtures/authenticated-user";
import { createCliEnvironmentCloud } from "../cli-environment-cloud";

const paths = vi.hoisted(() => ({ credentials: "" }));

vi.mock("../../store/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../store/paths")>();
  return { ...actual, cliCredentialsPath: () => paths.credentials };
});

const USER_ID = "synthetic-user-for-task-cloud";
const ORIGINAL_TOKEN = "synthetic-original-sign-in";
const ROTATED_TOKEN = "synthetic-rotated-sign-in";
let home = "";

function credentials(userId: string, token: string): StoredCredentials {
  return {
    token,
    refreshToken: `refresh-${token}`,
    savedAt: "2026-01-01T00:00:00.000Z",
    user: { id: userId, email: "synthetic@example.test", name: "Synthetic" },
  };
}

async function storeCredentials(userId: string, token: string): Promise<void> {
  await writeCredentialsFile(paths.credentials, credentials(userId, token), 0);
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "task-cloud-sign-in-"));
  paths.credentials = join(home, "credentials.json");
  await storeCredentials(USER_ID, ORIGINAL_TOKEN);
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

function cloud() {
  return createCliEnvironmentCloud(
    {
      token: ORIGINAL_TOKEN,
      userId: USER_ID,
      authnBaseUrl: "https://authn.test",
    },
    true,
  ).cloud;
}

describe("task placement sign-in boundary", () => {
  it("adopts a stored token rotation for the same user", async () => {
    const environment = cloud();
    await storeCredentials(USER_ID, ROTATED_TOKEN);

    expect(environment.onOriginSignIn()).toBe(true);
    expect(environment.bearer.getBearerToken()).toBe(ROTATED_TOKEN);
  });

  it("does not adopt a sign-in belonging to another user", async () => {
    const environment = cloud();
    await storeCredentials("different-synthetic-user", ROTATED_TOKEN);

    expect(environment.onOriginSignIn()).toBe(false);
    expect(environment.bearer.getBearerToken()).toBe(ORIGINAL_TOKEN);
  });

  it("rejects a sign-out instead of retaining the original sign-in", async () => {
    const environment = cloud();
    await rm(paths.credentials);

    expect(environment.onOriginSignIn()).toBe(false);
    expect(environment.bearer.getBearerToken()).toBe(ORIGINAL_TOKEN);
  });
});

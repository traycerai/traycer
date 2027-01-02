import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect, onTestFinished } from "vitest";
import {
  personalTakeoverFor,
  preparePersonalTakeover,
  signInPairFingerprint,
} from "../personal-takeover";

async function installation() {
  const directory = await mkdtemp(join(tmpdir(), "repair-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const enrollment = join(directory, "enrollment.json");
  const confirmation = join(directory, "host-takeover.json");
  const stop = {
    hostId: randomUUID(),
    ownerId: randomUUID(),
    kind: "replaced",
    revision: "7",
    teamAttemptId: randomUUID(),
  };
  const pause = async (fields: object) =>
    writeFile(
      join(directory, "needs-reauth.json"),
      JSON.stringify({
        version: 1,
        since: "now",
        reason: "refresh-rejected",
        superseded: fields,
      }),
      { mode: 0o600 },
    );
  await pause(stop);
  const login = {
    token: randomUUID(),
    refreshToken: randomUUID(),
    savedAt: new Date().toISOString(),
    user: { id: randomUUID(), email: "writer@example.test", name: "Writer" },
  };
  async function approve() {
    const scope = await personalTakeoverFor(enrollment);
    if (!scope) throw new Error("Expected a scoped team stop");
    expect(scope.request.purpose).toBe("team");
    expect(scope.request.hostId).toBe(stop.hostId);
    expect(scope.request.attemptId).not.toBe(stop.teamAttemptId);
    const staged = await preparePersonalTakeover(
      scope,
      randomUUID(),
      login.token,
      signInPairFingerprint(login),
    );
    onTestFinished(() => staged.dispose());
    return { scope, publish: () => staged.publish(login, () => true) };
  }
  return { enrollment, stop, pause, confirmation, approve };
}

it.each(["direct", "given", "historical"])(
  "keeps a different writer's deliberate team approval for a %s installation",
  async (kind) => {
    const { stop, enrollment, confirmation, approve } = await installation();
    if (kind !== "direct")
      await writeFile(
        enrollment,
        JSON.stringify({
          hostId: stop.hostId,
          ownerKind: kind === "given" ? "team" : "user",
        }),
      );
    const { scope, publish } = await approve();
    expect(await publish()).toBe(true);
    expect(JSON.parse(await readFile(confirmation, "utf8"))).toMatchObject({
      teamId: stop.ownerId,
      attemptId: scope.request.attemptId,
      pause: scope.pause,
    });
  },
);

it.each(["hostId", "ownerId", "teamAttemptId", "personal"])(
  "does not transfer an approval after a change of %s",
  async (change) => {
    const { stop, pause, confirmation, approve } = await installation();
    const { publish } = await approve();
    await pause(
      change === "personal"
        ? { ...stop, teamAttemptId: undefined }
        : { ...stop, [change]: randomUUID() },
    );
    expect(await publish()).toBe(false);
    expect(existsSync(confirmation)).toBe(false);
  },
);

it("does not infer team approval from an old stop or a malformed team attempt", async () => {
  const { stop, pause, enrollment } = await installation();
  await pause({ ...stop, teamAttemptId: undefined });
  expect((await personalTakeoverFor(enrollment))?.request.purpose).toBe(
    "personal",
  );
  await writeFile(
    enrollment,
    JSON.stringify({ hostId: stop.hostId, ownerKind: "team" }),
  );
  expect(await personalTakeoverFor(enrollment)).toBeNull();
  await pause({ ...stop, teamAttemptId: "bad" });
  expect(await personalTakeoverFor(enrollment)).toBeNull();
});

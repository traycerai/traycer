import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { clearImagePathForIdentityTeardown } from "@/lib/attachments/image-path-identity-teardown";
import {
  createMemoryTranscriptImageBytesBackend,
  installTranscriptImageBytesBackend,
} from "@/lib/attachments/transcript-image-bytes-store";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import {
  SPRITE_SHEETS_READ_METHOD,
  clearSpriteSheetImages,
  loadSpriteSheetImage,
  readSpriteSheetFromHosts,
  readSpriteSheetImage,
  reloadSpriteSheetImage,
  spriteSheetHostsToAsk,
  type SpriteSheetReadHost,
} from "@/lib/task-bots/sprite-sheet-images";

const ENVIRONMENT_ID = "env-1";
const SHEET = "robots.avatars-4x2.png";

type ReadRequest = RequestOfMethod<
  HostRpcRegistry,
  typeof SPRITE_SHEETS_READ_METHOD
>;
type ReadAnswer = ResponseOfMethod<
  HostRpcRegistry,
  typeof SPRITE_SHEETS_READ_METHOD
>;

interface Computer {
  readonly client: HostClient<HostRpcRegistry>;
  readonly asked: ReadRequest[];
}

/** A computer of its own that gives `answer` to every sheet read. */
function computerAnswering(answer: () => Promise<ReadAnswer>): Computer {
  const asked: ReadRequest[] = [];
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(new QueryClient()),
    findHostById: (hostId) =>
      hostId === mockRemoteHostEntry.hostId ? mockRemoteHostEntry : null,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "sprite-sheet",
      handlers: {
        [SPRITE_SHEETS_READ_METHOD]: (request) => {
          asked.push(request);
          return answer();
        },
      },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  return { client: spine.createRequester(mockRemoteHostEntry), asked };
}

function sheetOf(text: string, sha256: string): ReadAnswer {
  return {
    outcome: "read",
    mediaType: "image/png",
    sha256,
    bytesBase64: btoa(text),
  };
}

function slot(
  hostId: string,
  computer: Computer,
  reachable: boolean,
): SpriteSheetReadHost {
  return { hostId, client: computer.client, reachable, supported: true };
}

const QUESTION = { environmentId: ENVIRONMENT_ID, fileName: SHEET };

describe("which computer a sheet is read from", () => {
  it("takes the task's own computer's answer and asks no other", async () => {
    const own = computerAnswering(() =>
      Promise.resolve(sheetOf("own", "a".repeat(64))),
    );
    const other = computerAnswering(() =>
      Promise.resolve(sheetOf("other", "b".repeat(64))),
    );

    const answer = await readSpriteSheetFromHosts(
      spriteSheetHostsToAsk([
        slot("own", own, true),
        slot("other", other, true),
      ]),
      ENVIRONMENT_ID,
      SHEET,
    );

    expect(answer).toEqual(sheetOf("own", "a".repeat(64)));
    expect(own.asked).toEqual([QUESTION]);
    expect(other.asked).toEqual([]);
  });

  it("asks the next computer when the task's own cannot be reached", async () => {
    const own = computerAnswering(() =>
      Promise.resolve(sheetOf("own", "a".repeat(64))),
    );
    const other = computerAnswering(() =>
      Promise.resolve(sheetOf("other", "b".repeat(64))),
    );

    const answer = await readSpriteSheetFromHosts(
      spriteSheetHostsToAsk([
        slot("own", own, false),
        slot("other", other, true),
      ]),
      ENVIRONMENT_ID,
      SHEET,
    );

    expect(answer).toEqual(sheetOf("other", "b".repeat(64)));
    expect(own.asked).toEqual([]);
  });

  it("asks each next computer once after one that serves no copy", async () => {
    const own = computerAnswering(() =>
      Promise.resolve({ outcome: "not_served" }),
    );
    const other = computerAnswering(() =>
      Promise.resolve(sheetOf("other", "b".repeat(64))),
    );

    const answer = await readSpriteSheetFromHosts(
      // The app's serving computer and this device's own are often one.
      spriteSheetHostsToAsk([
        slot("own", own, true),
        slot("other", other, true),
        slot("other", other, true),
      ]),
      ENVIRONMENT_ID,
      SHEET,
    );

    expect(answer).toEqual(sheetOf("other", "b".repeat(64)));
    expect(own.asked).toEqual([QUESTION]);
    expect(other.asked).toEqual([QUESTION]);
  });

  it("stops at a computer that says there is no such sheet", async () => {
    const own = computerAnswering(() =>
      Promise.resolve({ outcome: "not_found" }),
    );
    const other = computerAnswering(() =>
      Promise.resolve(sheetOf("other", "b".repeat(64))),
    );

    const answer = await readSpriteSheetFromHosts(
      spriteSheetHostsToAsk([
        slot("own", own, true),
        slot("other", other, true),
      ]),
      ENVIRONMENT_ID,
      SHEET,
    );

    expect(answer).toEqual({ outcome: "not_found" });
    expect(other.asked).toEqual([]);
  });
});

describe("a sheet kept on the device", () => {
  let made = 0;

  beforeEach(() => {
    made = 0;
    URL.createObjectURL = () => `blob:sheet/${++made}`;
    URL.revokeObjectURL = () => undefined;
    installTranscriptImageBytesBackend(
      createMemoryTranscriptImageBytesBackend(),
    );
  });

  afterEach(() => {
    clearSpriteSheetImages();
    installTranscriptImageBytesBackend(null);
  });

  it("is drawn before any computer answers, replaced when a computer's differs, and gone at sign-out", async () => {
    const first = computerAnswering(() =>
      Promise.resolve(sheetOf("first", "a".repeat(64))),
    );
    await loadSpriteSheetImage(ENVIRONMENT_ID, SHEET, [first.client]);
    const fetched = readSpriteSheetImage(ENVIRONMENT_ID, SHEET);
    expect(fetched?.sha256).toBe("a".repeat(64));

    // A restart: nothing held in memory, the copy still on the device.
    clearSpriteSheetImages();
    expect(readSpriteSheetImage(ENVIRONMENT_ID, SHEET)).toBeNull();
    await loadSpriteSheetImage(ENVIRONMENT_ID, SHEET, []);
    const kept = readSpriteSheetImage(ENVIRONMENT_ID, SHEET);
    expect(kept).not.toBeNull();
    expect(kept?.url).not.toBe(fetched?.url);

    const changed = computerAnswering(() =>
      Promise.resolve(sheetOf("second", "b".repeat(64))),
    );
    await loadSpriteSheetImage(ENVIRONMENT_ID, SHEET, [changed.client]);
    const replaced = readSpriteSheetImage(ENVIRONMENT_ID, SHEET);
    expect(replaced?.sha256).toBe("b".repeat(64));
    expect(replaced?.url).not.toBe(kept?.url);

    await clearImagePathForIdentityTeardown(null);
    expect(readSpriteSheetImage(ENVIRONMENT_ID, SHEET)).toBeNull();
    await loadSpriteSheetImage(ENVIRONMENT_ID, SHEET, []);
    expect(readSpriteSheetImage(ENVIRONMENT_ID, SHEET)).toBeNull();
  });

  it("keeps a fresh answer until this device changes the sheet, then asks again at once", async () => {
    let answer = sheetOf("first", "a".repeat(64));
    const computer = computerAnswering(() => Promise.resolve(answer));
    await loadSpriteSheetImage(ENVIRONMENT_ID, SHEET, [computer.client]);
    answer = sheetOf("second", "b".repeat(64));

    await loadSpriteSheetImage(ENVIRONMENT_ID, SHEET, [computer.client]);
    expect(computer.asked).toHaveLength(1);
    expect(readSpriteSheetImage(ENVIRONMENT_ID, SHEET)?.sha256).toBe(
      "a".repeat(64),
    );

    await reloadSpriteSheetImage(ENVIRONMENT_ID, SHEET, [computer.client]);
    expect(computer.asked).toHaveLength(2);
    expect(readSpriteSheetImage(ENVIRONMENT_ID, SHEET)?.sha256).toBe(
      "b".repeat(64),
    );
  });
});

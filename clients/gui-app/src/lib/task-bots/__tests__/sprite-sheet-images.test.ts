import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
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
  forgetSpriteSheetImage,
  readHeldSpriteSheet,
  restoreSpriteSheetImage,
  spriteSheetHostsToAsk,
  spriteSheetImagesGeneration,
  takeSpriteSheetRead,
  type SpriteSheetReadHost,
} from "@/lib/task-bots/sprite-sheet-images";

const ENVIRONMENT_ID = "env-1";
const SHEET = "robots.avatars-4x2.png";

type ReadAnswer = ResponseOfMethod<
  HostRpcRegistry,
  typeof SPRITE_SHEETS_READ_METHOD
>;

function clientOf(hostId: string): HostClient<HostRpcRegistry> {
  const entry = { ...mockRemoteHostEntry, hostId };
  return new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(new QueryClient()),
    findHostById: (wanted) => (wanted === hostId ? entry : null),
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "sprite-sheet",
      handlers: {},
    }),
  }).createRequester(entry);
}

function slot(
  hostId: string,
  client: HostClient<HostRpcRegistry>,
  reachable: boolean,
  supported: boolean,
): SpriteSheetReadHost {
  return { hostId, client, reachable, supported };
}

function sheetOf(text: string, sha256: string): ReadAnswer {
  return {
    outcome: "read",
    mediaType: "image/png",
    sha256,
    bytesBase64: btoa(text),
  };
}

/** A computer's answer taken as it arrives, with no sign-out in between. */
function take(answer: ReadAnswer) {
  return takeSpriteSheetRead(
    ENVIRONMENT_ID,
    SHEET,
    answer,
    spriteSheetImagesGeneration(),
  );
}

function held() {
  return readHeldSpriteSheet(ENVIRONMENT_ID, SHEET);
}

/** A restart: nothing held in memory, the copy still on the device. */
async function restart(): Promise<void> {
  clearSpriteSheetImages();
  await restoreSpriteSheetImage(ENVIRONMENT_ID, SHEET);
}

describe("which computers a sheet is asked of", () => {
  it("asks them in the order given, each once, leaving out one that cannot be reached or does not answer the read", () => {
    const own = clientOf("own");
    const serving = clientOf("serving");
    const local = clientOf("local");
    const old = clientOf("old");

    expect(
      spriteSheetHostsToAsk([
        slot("own", own, false, true),
        slot("serving", serving, true, true),
        // The app's serving computer and this device's own are often one.
        slot("serving", serving, true, true),
        slot("old", old, true, false),
        slot("local", local, true, true),
      ]),
    ).toEqual([serving, local]);
  });
});

describe("a sheet's image as this app holds it", () => {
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

  it("is not looked for until asked, then held from the copy kept on the device", async () => {
    expect(held()).toEqual({ image: null, restored: false });

    await restoreSpriteSheetImage(ENVIRONMENT_ID, SHEET);
    expect(held()).toEqual({ image: null, restored: true });

    await take(sheetOf("first", "a".repeat(64)));
    await restart();
    expect(held().restored).toBe(true);
    expect(held().image?.url).toBe("blob:sheet/2");
  });

  it("keeps the cache's word of an answer, and one address for an image that did not change", async () => {
    expect(await take(sheetOf("first", "a".repeat(64)))).toEqual({
      outcome: "read",
      sha256: "a".repeat(64),
    });
    const first = held().image;
    expect(first).toEqual({ url: "blob:sheet/1", sha256: "a".repeat(64) });

    await take(sheetOf("first", "a".repeat(64)));
    expect(held().image).toBe(first);

    await take(sheetOf("second", "b".repeat(64)));
    expect(held().image).toEqual({
      url: "blob:sheet/2",
      sha256: "b".repeat(64),
    });
    await restart();
    expect(held().image?.url).toBe("blob:sheet/3");
  });

  it("keeps the image and its copy through a computer that serves none, and drops both when one says the sheet is gone", async () => {
    await take(sheetOf("first", "a".repeat(64)));

    expect(await take({ outcome: "not_served" })).toEqual({
      outcome: "not_served",
    });
    expect(held().image?.sha256).toBe("a".repeat(64));
    await restart();
    expect(held().image).not.toBeNull();

    expect(await take({ outcome: "not_found" })).toEqual({
      outcome: "not_found",
    });
    expect(held().image).toBeNull();
    await restart();
    expect(held().image).toBeNull();
  });

  it("drops the image and its copy when this device removes the sheet", async () => {
    await take(sheetOf("first", "a".repeat(64)));

    await forgetSpriteSheetImage(ENVIRONMENT_ID, SHEET);

    expect(held().image).toBeNull();
    await restart();
    expect(held().image).toBeNull();
  });

  it("is gone at sign-out, with its copy, and takes no answer asked for before it", async () => {
    await take(sheetOf("first", "a".repeat(64)));
    const asked = spriteSheetImagesGeneration();

    await clearImagePathForIdentityTeardown(null);
    expect(held()).toEqual({ image: null, restored: false });
    await restoreSpriteSheetImage(ENVIRONMENT_ID, SHEET);
    expect(held().image).toBeNull();

    await takeSpriteSheetRead(
      ENVIRONMENT_ID,
      SHEET,
      sheetOf("first", "a".repeat(64)),
      asked,
    );
    expect(held().image).toBeNull();
    await restart();
    expect(held().image).toBeNull();
  });
});

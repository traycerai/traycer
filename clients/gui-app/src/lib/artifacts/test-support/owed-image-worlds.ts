/**
 * Worlds for the suites on an owed artifact image: one world is one app
 * instance (see `held-body-worlds.ts`) with the task open, a server that
 * serves it, and the image's node in its body. The owner, the journal and the
 * registry are real; the servers are scripted. Everything that needs a
 * world's modules is built when the world starts, before another world does.
 */
import { act, waitFor } from "@testing-library/react";
import { expect, vi } from "vitest";
import * as Y from "yjs";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { paragraphBodyDoc } from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import { journalImages } from "@/lib/persist/test-support/held-body-journal-reader";
import {
  BASE,
  startWorld,
  type World,
} from "@/lib/registries/test-support/held-body-worlds";
import {
  callsOf,
  FAKE_IMAGE_HASH,
  FAKE_IMAGE_SRC,
} from "@/lib/artifacts/test-support/fake-image";
import type { FakeImageServer } from "@/lib/artifacts/test-support/fake-image-server";

export const IMAGE_BYTES = new Uint8Array([1, 2, 3]);
/** How a body block reads in `blocks`. */
export const IMAGE = `[image ${FAKE_IMAGE_SRC}]`;

/** A body's copy of the task: one paragraph, then the image's node when `withImage`. */
export function bodyOf(withImage: boolean) {
  return (
    artifactId: string,
    _initial: readonly string[],
    clientId: number,
  ): Y.Doc => {
    const doc = paragraphBodyDoc(artifactId, [BASE], clientId);
    if (!withImage) return doc;
    const image = new Y.XmlElement("image");
    image.setAttribute("src", FAKE_IMAGE_SRC);
    image.setAttribute("alt", "shot.png");
    image.setAttribute("attachmentHash", FAKE_IMAGE_HASH);
    image.setAttribute("mediaType", "image/png");
    doc.getXmlFragment(artifactBodyFragmentName(artifactId)).insert(1, [image]);
    return doc;
  };
}

export interface OwedWorld {
  readonly world: World;
  readonly server: FakeImageServer;
  /** The owner's answer for the image handed to it, once `owe` ran. */
  readonly outcome: () => Promise<string> | null;
  /** The image is in the body and its first commit is owed: handed to the owner. */
  readonly owe: () => Promise<void>;
  /** A tile's first commit answered read-only on this server, and handed the image over. */
  readonly oweAfterReadOnly: () => Promise<void>;
  /** The task opens again in the same app instance, served by this world's server. */
  readonly reopen: () => Promise<void>;
  /** Another server, not yet serving. */
  readonly makeServer: () => FakeImageServer;
  /** The task moves to `next`: the session's client is its. */
  readonly moveTo: (next: FakeImageServer) => Promise<void>;
}

/** What each world's client of a server is: the server's own, or one that answers read-only. */
export const servedClients = new WeakMap<
  FakeImageServer,
  FakeImageServer["client"]
>();

export function clientOf(server: FakeImageServer): FakeImageServer["client"] {
  return servedClients.get(server) ?? server.client;
}

/** From now on the server answers every Prepare that its copy of the task cannot take a write. */
export function answerReadOnly(server: FakeImageServer): Promise<void> {
  return answerPrepareWith(server, "E_EPIC_READ_ONLY");
}

/**
 * From now on the server answers every Prepare with the answer named by
 * `code`. The answer is made in the classes the owner reads it with, and the
 * session's client carries it, so it is not changed on its way.
 */
export async function answerPrepareWith(
  server: FakeImageServer,
  code: string,
): Promise<void> {
  const { HostRpcError } =
    await import("@traycer-clients/shared/host-transport/host-messenger");
  const { markTargetAnswer } =
    await import("@traycer/protocol/host-transport/remote/rpc-types");
  const answer = HostRpcError.fromWireEnvelope(
    { code, message: "The server answered." },
    "survival-answer",
    "epic.prepareArtifactImage",
  );
  markTargetAnswer(answer);
  servedClients.set(
    server,
    new Proxy(server.client, {
      get: (client, property) => {
        const member: unknown = Reflect.get(client, property);
        if (property !== "requestWithResponseTimeout") return member;
        return (method: string, ...rest: unknown[]): unknown => {
          if (method !== "epic.prepareArtifactImage")
            return Reflect.apply(Reflect.get(client, property), client, [
              method,
              ...rest,
            ]);
          server.calls.push({ method: "prepare", operationId: null });
          return Promise.reject(answer);
        };
      },
    }),
  );
}

/**
 * One app instance of `userId` with the task open, a server that serves it,
 * and the image's node in its body when `withImage`. Everything that needs
 * this world's modules is built here, before another world starts.
 */
export async function startOwedWorld(
  name: string,
  userId: string,
  withImage: boolean,
): Promise<OwedWorld> {
  return startOwedWorldWith(name, userId, withImage, null);
}

/** `startOwedWorld`, with `setup` run on the server before it is stamped on the session. */
export async function startOwedWorldWith(
  name: string,
  userId: string,
  withImage: boolean,
  setup: ((server: FakeImageServer) => Promise<void> | void) | null,
): Promise<OwedWorld> {
  const world = await startWorld({ name, userId, makeBody: bodyOf(withImage) });
  // The paste hook, which hands images to the owner, loads the observer that
  // keeps them on the device; the first open's restore imports it too.
  await import("@/hooks/artifacts/use-artifact-image-paste");
  await vi.dynamicImportSettled();
  const owner = await import("@/lib/artifacts/owed-artifact-images");
  const support =
    await import("@/lib/artifacts/test-support/fake-image-server");
  const server = support.createFakeImageServer();
  await setup?.(server);
  const handle = world.peekHandle();
  if (handle === null) throw new Error("expected the world's session");
  // The controller stamps the client it resolves on the session whenever the
  // frames are answered: it resolves this server's.
  const controllerSupport =
    await import("@/lib/registries/test-support/epic-session-controller-test-support");
  const resolveTo = (to: FakeImageServer): void =>
    controllerSupport.installTestEpicSessionEnvironment({
      ...controllerSupport.defaultTestEpicSessionEnvironment(),
      resolveHostClient: () => clientOf(to),
    });
  resolveTo(server);
  world.registry.handleHostClients.set(handle, clientOf(server));
  act(() => handle.store.setState({ permissionRole: "editor" }));
  let outcome: Promise<string> | null = null;
  const owedImage = {
    epicId: world.epicId,
    artifactId: world.artifactId,
    userId,
    bytes: IMAGE_BYTES,
    src: FAKE_IMAGE_SRC,
    attachmentHash: FAKE_IMAGE_HASH,
  };
  return {
    world,
    server,
    outcome: () => outcome,
    owe: async () => {
      outcome = owner.finishOwedArtifactImage(owedImage);
      // The owner holds the body, which the scripted servers' frames serve.
      await world.rig.drive();
    },
    oweAfterReadOnly: async () => {
      outcome = owner.finishOwedArtifactImageAfterReadOnly(
        owedImage,
        clientOf(server),
      );
      await world.rig.drive();
    },
    reopen: async () => {
      const rig = await world.open();
      // Opening installs the rig's own environment again.
      resolveTo(server);
      const reopened = world.peekHandle();
      if (reopened === null) throw new Error("expected the world's session");
      world.registry.handleHostClients.set(reopened, clientOf(server));
      act(() => reopened.store.setState({ permissionRole: "editor" }));
      await rig.drive();
    },
    makeServer: () => support.createFakeImageServer(),
    moveTo: async (next) => {
      resolveTo(next);
      world.registry.handleHostClients.set(handle, clientOf(next));
      act(() => handle.store.setState({ permissionRole: "owner" }));
      await world.rig.drive();
    },
  };
}

/** The body's blocks: a paragraph by its text, an image by its src. */
export function blocks(world: World): readonly string[] {
  const fragment = world
    .peekHandle()
    ?.store.getState()
    .getArtifactFragment(world.artifactId);
  if (fragment === null || fragment === undefined)
    throw new Error("expected the body");
  return fragment.toArray().map((node) => {
    if (!(node instanceof Y.XmlElement)) throw new Error("expected a block");
    if (node.nodeName === "image")
      return `[image ${String(node.getAttribute("src"))}]`;
    const text = node.get(0);
    return text instanceof Y.XmlText ? text.toJSON() : "";
  });
}

/** The records the journal holds for the owed image: how many, by their keys' parts. */
export async function recordKeys(): Promise<readonly (readonly unknown[])[]> {
  return (await journalImages()).map(({ key }) => key);
}

export async function waitForOneRecord(): Promise<readonly unknown[]> {
  let keys: readonly (readonly unknown[])[] = [];
  await waitFor(async () => {
    keys = await recordKeys();
    expect(keys).toHaveLength(1);
  });
  return keys[0];
}

/** Answers the scripted servers' frames until `check` holds: the owner holds the body meanwhile. */
export function drivenUntil(world: World, check: () => void): Promise<void> {
  return waitFor(async () => {
    await world.rig.drive();
    check();
  });
}

/** A commit that no server ever answers: the app is ended while it waits. */
export function neverAnswers(): Promise<never> {
  return new Promise(() => undefined);
}

/** What a next open must do: commit the one image once, leaving one node and no record. */
export async function expectCommittedOnce(next: OwedWorld): Promise<void> {
  await waitFor(() => expect(callsOf(next.server, "commit")).toBe(1));
  await waitFor(async () => expect(await recordKeys()).toEqual([]));
  expect(callsOf(next.server, "prepare")).toBe(1);
  expect(blocks(next.world).filter((block) => block === IMAGE)).toHaveLength(1);
}

import { describe, expect, it } from "vitest";
import {
  FakeStreamClient,
  FakeStreamSession,
} from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import type {
  StatusChangeHandler,
  StreamCloseReason,
  StreamConnectionStatus,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import type { ChatServing } from "@traycer/protocol/host/chat-serving/index";
import { PoolChatServingWitness } from "@/lib/chats/pool-chat-serving-witness";

const CHAT = { hostId: "host-a", epicId: "epic-1", chatId: "chat-1" };

/** A fake session that also lets a test drive the status handler. */
class StatusDrivableSession extends FakeStreamSession {
  private statusListener: StatusChangeHandler | null = null;

  override onStatusChange(handler: StatusChangeHandler): void {
    this.statusListener = handler;
    super.onStatusChange(handler);
  }

  emitStatusWithReason(
    status: StreamConnectionStatus,
    reason: StreamCloseReason | null,
  ): void {
    this.statusListener?.(status, reason, null, null);
  }
}

class StatusDrivableClient extends FakeStreamClient {
  readonly drivable: StatusDrivableSession[] = [];

  override subscribe(method: string, params: unknown): StatusDrivableSession {
    const session = new StatusDrivableSession();
    this.drivable.push(session);
    this.subscribes.push({ method, params });
    session.emitStatus("open");
    return session;
  }
}

function servingFrame(serving: ChatServing) {
  return { kind: "serving", hasBinaryPayload: false, serving };
}

const NOT_VISIBLE: StreamCloseReason = {
  kind: "fatalError",
  signInVerdict: null,
  details: {
    code: "CHAT_NOT_VISIBLE",
    reason: "chat is not published yet",
    incompatibleMethods: null,
    upgradeGuidance: null,
  },
};

describe("PoolChatServingWitness reopen after a final close", () => {
  it("opens a fresh stream on reopen once the pool ended the old one with a fatal error, keeping the state heard", () => {
    const client = new StatusDrivableClient(true);
    const witness = new PoolChatServingWitness();
    witness.setStreamClient(client, null);

    witness.retain(CHAT);
    const releaseSecond = witness.retain(CHAT);
    expect(client.subscribes).toHaveLength(1);

    client.drivable[0]?.emit(
      servingFrame({
        ownerHostId: CHAT.hostId,
        state: "at-rest",
        catchingUp: null,
      }),
      null,
    );
    client.drivable[0]?.emitStatusWithReason("closed", NOT_VISIBLE);
    expect(witness.servingFor(CHAT)?.state).toBe("at-rest");

    witness.reopen(CHAT);

    expect(client.subscribes).toHaveLength(2);
    expect(client.subscribes[1]).toEqual({
      method: "chat.serving.subscribe",
      params: { epicId: CHAT.epicId, chatId: CHAT.chatId },
    });
    expect(witness.servingFor(CHAT)?.state).toBe("at-rest");

    client.drivable[1]?.emit(
      servingFrame({
        ownerHostId: CHAT.hostId,
        state: "live",
        catchingUp: null,
      }),
      null,
    );
    expect(witness.servingFor(CHAT)?.state).toBe("live");

    client.drivable[0]?.emit(
      servingFrame({
        ownerHostId: CHAT.hostId,
        state: "at-rest",
        catchingUp: null,
      }),
      null,
    );
    expect(witness.servingFor(CHAT)?.state).toBe("live");

    releaseSecond();
    witness.dispose();
  });

  it("does nothing on a healthy stream", () => {
    const client = new StatusDrivableClient(true);
    const witness = new PoolChatServingWitness();
    witness.setStreamClient(client, null);
    witness.retain(CHAT);

    witness.reopen(CHAT);

    expect(client.subscribes).toHaveLength(1);
    client.drivable[0]?.emit(
      servingFrame({
        ownerHostId: CHAT.hostId,
        state: "live",
        catchingUp: null,
      }),
      null,
    );
    expect(witness.servingFor(CHAT)?.state).toBe("live");
    expect(client.drivable[0]?.closed).toBe(false);
    witness.dispose();
  });

  it("does nothing for a chat that is not retained", () => {
    const client = new StatusDrivableClient(true);
    const witness = new PoolChatServingWitness();
    witness.setStreamClient(client, null);

    witness.reopen(CHAT);

    expect(client.subscribes).toHaveLength(0);
    witness.dispose();
  });

  it.each<{
    readonly name: string;
    readonly status: StreamConnectionStatus;
    readonly reason: StreamCloseReason | null;
  }>([
    { name: "a caller close", status: "closed", reason: { kind: "caller" } },
    { name: "a reconnecting status", status: "reconnecting", reason: null },
  ])(
    "keeps the one stream across $name while another holder keeps it",
    ({ status, reason }) => {
      const client = new StatusDrivableClient(true);
      const witness = new PoolChatServingWitness();
      witness.setStreamClient(client, null);

      const releaseFirst = witness.retain(CHAT);
      witness.retain(CHAT);

      client.drivable[0]?.emitStatusWithReason(status, reason);

      releaseFirst();
      witness.retain(CHAT);

      expect(client.subscribes).toHaveLength(1);
      witness.dispose();
    },
  );
});

describe("PoolChatServingWitness endedUnservedFor", () => {
  const AT_REST: ChatServing = {
    ownerHostId: CHAT.hostId,
    state: "at-rest",
    catchingUp: null,
  };

  function setup() {
    const client = new StatusDrivableClient(true);
    const witness = new PoolChatServingWitness();
    witness.setStreamClient(client, null);
    let notified = 0;
    witness.subscribe(() => {
      notified += 1;
    });
    return { client, witness, notified: () => notified };
  }

  it("is false for a chat nobody retains, and while the first state is still awaited", () => {
    const { witness } = setup();
    expect(witness.endedUnservedFor(CHAT)).toBe(false);

    witness.retain(CHAT);

    expect(witness.endedUnservedFor(CHAT)).toBe(false);
    witness.dispose();
  });

  it.each([
    ["CHAT_NOT_VISIBLE", NOT_VISIBLE],
    [
      "another fatal code",
      {
        ...NOT_VISIBLE,
        details: { ...NOT_VISIBLE.details, code: "UNAUTHORIZED" },
      } satisfies StreamCloseReason,
    ],
  ])(
    "is true, and tells its listeners once, when the stream ends fatally with %s before any state",
    (_name, reason) => {
      const { client, witness, notified } = setup();
      witness.retain(CHAT);

      client.drivable[0]?.emitStatusWithReason("closed", reason);

      expect(witness.endedUnservedFor(CHAT)).toBe(true);
      expect(notified()).toBe(1);
      expect(witness.servingFor(CHAT)).toBeNull();
      witness.dispose();
    },
  );

  it("stays false when the stream ends after a state was heard", () => {
    const { client, witness, notified } = setup();
    witness.retain(CHAT);
    client.drivable[0]?.emit(servingFrame(AT_REST), null);
    const afterState = notified();

    client.drivable[0]?.emitStatusWithReason("closed", NOT_VISIBLE);

    expect(witness.endedUnservedFor(CHAT)).toBe(false);
    expect(notified()).toBe(afterState);
    witness.dispose();
  });

  it.each<{
    readonly name: string;
    readonly status: StreamConnectionStatus;
    readonly reason: StreamCloseReason | null;
  }>([
    { name: "a caller close", status: "closed", reason: { kind: "caller" } },
    { name: "a reconnecting status", status: "reconnecting", reason: null },
  ])("stays false across $name", ({ status, reason }) => {
    const { client, witness } = setup();
    witness.retain(CHAT);

    client.drivable[0]?.emitStatusWithReason(status, reason);

    expect(witness.endedUnservedFor(CHAT)).toBe(false);
    witness.dispose();
  });

  it("is false again once the chat is reopened, and its new stream's first state is heard", () => {
    const { client, witness } = setup();
    witness.retain(CHAT);
    client.drivable[0]?.emitStatusWithReason("closed", NOT_VISIBLE);
    expect(witness.endedUnservedFor(CHAT)).toBe(true);

    witness.reopen(CHAT);

    expect(client.subscribes).toHaveLength(2);
    expect(witness.endedUnservedFor(CHAT)).toBe(false);
    client.drivable[1]?.emit(servingFrame(AT_REST), null);
    expect(witness.endedUnservedFor(CHAT)).toBe(false);
    witness.dispose();
  });

  it("tells its listeners when a new stream is opened over an unserved end, so a holder that read the end reads again", () => {
    const { client, witness, notified } = setup();
    witness.retain(CHAT);
    client.drivable[0]?.emitStatusWithReason("closed", NOT_VISIBLE);
    expect(witness.endedUnservedFor(CHAT)).toBe(true);
    expect(notified()).toBe(1);

    // Another holder's retain finds the dead session dropped and opens a new one.
    witness.retain(CHAT);

    expect(client.subscribes).toHaveLength(2);
    expect(witness.endedUnservedFor(CHAT)).toBe(false);
    expect(notified()).toBe(2);
    witness.dispose();
  });

  it("tells its listeners when the chat's publication reopens a stream over an unserved end", () => {
    const { client, witness, notified } = setup();
    witness.retain(CHAT);
    client.drivable[0]?.emitStatusWithReason("closed", NOT_VISIBLE);
    expect(notified()).toBe(1);

    witness.reopen(CHAT);

    expect(client.subscribes).toHaveLength(2);
    expect(witness.endedUnservedFor(CHAT)).toBe(false);
    expect(notified()).toBe(2);
    witness.dispose();
  });

  it.each([
    ["a client taken away", true],
    ["no client ever set", false],
  ])(
    "clears an unserved end left by an earlier attempt, and tells its listeners, on a new retain with %s: the read waits until a stream client opens one",
    (_name, hadClient) => {
      const { client, witness, notified } = setup();
      witness.retain(CHAT);
      client.drivable[0]?.emitStatusWithReason("closed", NOT_VISIBLE);
      expect(witness.endedUnservedFor(CHAT)).toBe(true);
      if (hadClient) witness.setStreamClient(null, null);
      const heard = notified();

      witness.retain(CHAT);

      expect(witness.endedUnservedFor(CHAT)).toBe(false);
      expect(notified()).toBe(heard + 1);
      expect(client.subscribes).toHaveLength(hadClient ? 1 : 2);
      witness.dispose();
    },
  );

  it("settles from the new stream's own outcome once a stream client opens one after a retain with none", () => {
    const first = new StatusDrivableClient(true);
    const witness = new PoolChatServingWitness();
    witness.setStreamClient(first, null);
    witness.retain(CHAT);
    first.drivable[0]?.emitStatusWithReason("closed", NOT_VISIBLE);
    witness.setStreamClient(null, null);
    witness.retain(CHAT);
    expect(witness.endedUnservedFor(CHAT)).toBe(false);

    const second = new StatusDrivableClient(true);
    witness.setStreamClient(second, null);

    expect(second.subscribes).toHaveLength(1);
    expect(witness.endedUnservedFor(CHAT)).toBe(false);
    second.drivable[0]?.emitStatusWithReason("closed", NOT_VISIBLE);
    expect(witness.endedUnservedFor(CHAT)).toBe(true);
    witness.dispose();
  });

  it("is never raised for a stream the chat's publication reopens at once", () => {
    const { client, witness, notified } = setup();
    witness.retain(CHAT);
    witness.reopen(CHAT);

    client.drivable[0]?.emitStatusWithReason("closed", NOT_VISIBLE);

    expect(client.subscribes).toHaveLength(2);
    expect(witness.endedUnservedFor(CHAT)).toBe(false);
    expect(notified()).toBe(0);
    witness.dispose();
  });

  it("is false once the last holder lets the chat go", () => {
    const { client, witness } = setup();
    const release = witness.retain(CHAT);
    client.drivable[0]?.emitStatusWithReason("closed", NOT_VISIBLE);
    expect(witness.endedUnservedFor(CHAT)).toBe(true);

    release();

    expect(witness.endedUnservedFor(CHAT)).toBe(false);
    witness.dispose();
  });
});

describe("PoolChatServingWitness across stream clients", () => {
  const LIVE: ChatServing = {
    ownerHostId: CHAT.hostId,
    state: "live",
    catchingUp: null,
  };
  const AT_REST: ChatServing = {
    ownerHostId: CHAT.hostId,
    state: "at-rest",
    catchingUp: null,
  };

  function hearLiveFor(userId: string) {
    const clientA = new StatusDrivableClient(true);
    const witness = new PoolChatServingWitness();
    witness.setStreamClient(clientA, userId);
    witness.retain(CHAT);
    clientA.drivable[0]?.emit(servingFrame(LIVE), null);
    expect(witness.verdictFor(CHAT)).toBe("live");
    return witness;
  }

  it("drops the verdict heard for the previous account when another account's client arrives, tells its listeners, and reads the new client's frame", () => {
    const witness = hearLiveFor("user-1");
    let notified = 0;
    witness.subscribe(() => {
      notified += 1;
    });
    const clientB = new StatusDrivableClient(true);

    witness.setStreamClient(clientB, "user-2");

    expect(witness.verdictFor(CHAT)).toBe("unknown");
    expect(witness.servingFor(CHAT)).toBeNull();
    expect(notified).toBe(1);
    expect(clientB.subscribes).toHaveLength(1);
    clientB.drivable[0]?.emit(servingFrame(AT_REST), null);
    expect(witness.verdictFor(CHAT)).toBe("at-rest");
    witness.dispose();
  });

  it("keeps the verdict for the same account on a new client until that client answers", () => {
    const witness = hearLiveFor("user-1");
    const clientB = new StatusDrivableClient(true);

    witness.setStreamClient(clientB, "user-1");

    expect(clientB.subscribes).toHaveLength(1);
    expect(witness.verdictFor(CHAT)).toBe("live");
    clientB.drivable[0]?.emit(servingFrame(AT_REST), null);
    expect(witness.verdictFor(CHAT)).toBe("at-rest");
    witness.dispose();
  });
});

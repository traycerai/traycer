import { describe, expect, it, vi } from "vitest";
import type { HostCredentialMintFlow } from "../../host-credential-mint-flow";
import { LocalCredentialProvisioner } from "../local-credential-provisioner";

const HOST_ID = "123e4567-e89b-12d3-a456-426614174000";

function provisioned(token: string) {
  return {
    kind: "provisioned" as const,
    token,
    refreshToken: `${token}-refresh`,
    familyId: `${token}-family`,
    provisionedAt: "2026-12-12T00:00:00.000Z",
    expiresIn: 60,
  };
}

describe("LocalCredentialProvisioner", () => {
  it("retries pending-elsewhere without another ACK and retains a dropped handoff", async () => {
    const retryScheduled = Promise.withResolvers<() => void>();
    const firstSendStarted = Promise.withResolvers<() => boolean>();
    const secondSendStarted = Promise.withResolvers<() => boolean>();
    const firstDelivery = Promise.withResolvers<boolean>();
    const secondDelivery = Promise.withResolvers<boolean>();
    const mintOutcomes = [
      Promise.resolve({ kind: "pending-elsewhere" as const, retryAfterMs: 25 }),
      Promise.resolve(provisioned("minted-token")),
    ];
    let mintCount = 0;
    let sendCount = 0;
    const handedTokens: string[] = [];
    const mint: HostCredentialMintFlow = () => {
      const outcome = mintOutcomes[mintCount];
      mintCount += 1;
      if (outcome === undefined) throw new Error("unexpected mint retry");
      return outcome;
    };
    const provisioner = new LocalCredentialProvisioner({
      hostId: HOST_ID,
      liveMint: () => mint,
      isCurrent: () => true,
      schedule: (callback, delayMs) => {
        expect(delayMs).toBeGreaterThanOrEqual(1_000);
        retryScheduled.resolve(callback);
        return () => undefined;
      },
      send: (credential, mayWrite) => {
        sendCount += 1;
        handedTokens.push(credential.token);
        if (sendCount === 1) {
          firstSendStarted.resolve(mayWrite);
          return firstDelivery.promise;
        }
        secondSendStarted.resolve(mayWrite);
        return secondDelivery.promise;
      },
    });

    provisioner.observe("missing", true);
    const retry = await retryScheduled.promise;
    expect(mintCount).toBe(1);

    retry();
    const mayWriteFirst = await firstSendStarted.promise;
    expect(mintCount).toBe(2);
    expect(mayWriteFirst()).toBe(true);

    firstDelivery.resolve(false);
    firstDelivery.promise.then(() => provisioner.observe("missing", true));
    const mayWriteSecond = await secondSendStarted.promise;
    expect(sendCount).toBe(2);
    expect(handedTokens).toEqual(["minted-token", "minted-token"]);
    expect(mayWriteSecond()).toBe(true);

    secondDelivery.resolve(true);
    await secondDelivery.promise;
    provisioner.close();
  });

  it("fences an in-flight handoff when team access is unavailable", async () => {
    const firstSendStarted = Promise.withResolvers<() => boolean>();
    const secondSendStarted = Promise.withResolvers<void>();
    const firstDelivery = Promise.withResolvers<boolean>();
    let mintCount = 0;
    let sendCount = 0;
    const mint: HostCredentialMintFlow = () => {
      mintCount += 1;
      return Promise.resolve(provisioned(`mint-${mintCount}`));
    };
    const provisioner = new LocalCredentialProvisioner({
      hostId: HOST_ID,
      liveMint: () => mint,
      isCurrent: () => true,
      schedule: () => () => undefined,
      send: (_credential, mayWrite) => {
        sendCount += 1;
        if (sendCount === 1) {
          firstSendStarted.resolve(mayWrite);
          return firstDelivery.promise;
        }
        secondSendStarted.resolve();
        return Promise.resolve(true);
      },
    });

    provisioner.observe("missing", true);
    const mayWrite = await firstSendStarted.promise;
    expect(mayWrite()).toBe(true);

    provisioner.observe("team-unavailable", false);
    expect(mayWrite()).toBe(false);
    firstDelivery.resolve(true);
    await firstDelivery.promise;

    provisioner.observe("missing", true);
    await secondSendStarted.promise;
    expect(mintCount).toBe(2);
    expect(sendCount).toBe(2);
    provisioner.close();
  });

  it("retries a retained credential after a new carrier observation beats a dropped send", async () => {
    const firstSendStarted = Promise.withResolvers<void>();
    const secondSendStarted = Promise.withResolvers<void>();
    const firstDelivery = Promise.withResolvers<boolean>();
    const secondDelivery = Promise.withResolvers<boolean>();
    const sentTokens: string[] = [];
    let sendCount = 0;
    const provisioner = new LocalCredentialProvisioner({
      hostId: HOST_ID,
      liveMint: () => () => Promise.resolve(provisioned("pending-token")),
      isCurrent: () => true,
      schedule: () => () => undefined,
      send: (credential, mayWrite) => {
        sendCount += 1;
        if (sendCount === 1) {
          sentTokens.push(credential.token);
          expect(mayWrite()).toBe(true);
          firstSendStarted.resolve();
          return firstDelivery.promise;
        }
        sentTokens.push(credential.token);
        expect(mayWrite()).toBe(true);
        secondSendStarted.resolve();
        return secondDelivery.promise;
      },
    });

    provisioner.observe("missing", true);
    await firstSendStarted.promise;
    provisioner.observe("missing", true);
    firstDelivery.resolve(false);

    await secondSendStarted.promise;
    expect(sendCount).toBe(2);
    expect(sentTokens).toEqual(["pending-token", "pending-token"]);
    secondDelivery.resolve(true);
    await secondDelivery.promise;
    provisioner.close();
  });

  it("fences an expired credential while its carrier write is held", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-12T00:00:00.000Z") });
    const expiryScheduled = Promise.withResolvers<() => void>();
    const sendStarted = Promise.withResolvers<() => boolean>();
    const delivery = Promise.withResolvers<boolean>();
    let sendCount = 0;
    let expiryCancelled = 0;
    const provisioner = new LocalCredentialProvisioner({
      hostId: HOST_ID,
      liveMint: () => () => Promise.resolve(provisioned("expiring-token")),
      isCurrent: () => true,
      schedule: (callback, delayMs) => {
        if (delayMs === 60_000) expiryScheduled.resolve(callback);
        return () => {
          expiryCancelled += 1;
        };
      },
      send: (_credential, mayWrite) => {
        sendCount += 1;
        sendStarted.resolve(mayWrite);
        return delivery.promise;
      },
    });

    try {
      provisioner.observe("missing", true);
      const mayWrite = await sendStarted.promise;
      await expiryScheduled.promise;
      expect(sendCount).toBe(1);
      expect(mayWrite()).toBe(true);

      vi.setSystemTime(Date.now() + 60_001);
      expect(expiryCancelled).toBe(0);
      expect(mayWrite()).toBe(false);

      delivery.resolve(false);
      await delivery.promise;
      provisioner.close();
      expect(expiryCancelled).toBe(1);
      expect(sendCount).toBe(1);
    } finally {
      provisioner.close();
      vi.useRealTimers();
    }
  });

  it("retries mint after an undelivered credential expires without another observation", async () => {
    const expiryScheduled = Promise.withResolvers<() => void>();
    const retryScheduled = Promise.withResolvers<() => void>();
    const sendStarted = Promise.withResolvers<void>();
    const secondMintStarted = Promise.withResolvers<void>();
    const delivery = Promise.withResolvers<boolean>();
    let mintCount = 0;
    const provisioner = new LocalCredentialProvisioner({
      hostId: HOST_ID,
      liveMint: () => () => {
        mintCount += 1;
        if (mintCount === 1)
          return Promise.resolve(provisioned("expired-undelivered-token"));
        if (mintCount === 2) {
          secondMintStarted.resolve();
          return Promise.resolve({
            kind: "pending-elsewhere",
            retryAfterMs: 5_000,
          });
        }
        throw new Error("unexpected mint retry");
      },
      isCurrent: () => true,
      schedule: (callback, delayMs) => {
        if (delayMs === 60_000) expiryScheduled.resolve(callback);
        else retryScheduled.resolve(callback);
        return () => undefined;
      },
      send: () => {
        sendStarted.resolve();
        return delivery.promise;
      },
    });

    provisioner.observe("missing", true);
    await sendStarted.promise;
    const expireCredential = await expiryScheduled.promise;
    expireCredential();
    const retryMint = await retryScheduled.promise;

    expect(mintCount).toBe(1);
    retryMint();
    await secondMintStarted.promise;
    expect(mintCount).toBe(2);

    delivery.resolve(false);
    await delivery.promise;
    provisioner.close();
  });
});

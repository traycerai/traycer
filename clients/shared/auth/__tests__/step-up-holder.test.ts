import { describe, expect, it, vi } from "vitest";
import { unsignedJwt } from "../../test-fixtures/unsigned-jwt";
import type { StepUpVerifyFetchResult } from "../devices-sessions-fetcher";
import { StepUpHolder, type StepUpPurpose } from "../step-up-holder";

const PURPOSE: StepUpPurpose = { kind: "session-sign-out" };
const TOKEN = unsignedJwt({ id: "ada" });
const CONFIRMED: StepUpVerifyFetchResult = {
  kind: "ok",
  response: { access_token: TOKEN, token_type: "Bearer", expires_in: 900 },
};

/** A holder with a confirm Ada has started, and who is signed in. */
async function startedByAda() {
  const signedIn: { userId: string | null } = { userId: "ada" };
  const holder = new StepUpHolder(() => signedIn.userId);
  await holder.start(PURPOSE, null, () =>
    Promise.resolve({
      kind: "ok",
      response: { ok: true, expires_in: 600 },
    }),
  );
  /** The shell clears the holder whenever who is signed in changes. */
  const signOutAndBack = (): void => {
    signedIn.userId = null;
    holder.clear();
    signedIn.userId = "ada";
  };
  return { holder, signOutAndBack };
}

describe("StepUpHolder across a sign-out", () => {
  it("refuses a code for a confirm started before it, and sends nothing", async () => {
    const { holder, signOutAndBack } = await startedByAda();
    const request = vi.fn(() => Promise.resolve(CONFIRMED));

    signOutAndBack();

    await expect(holder.verify(null, request)).resolves.toEqual({
      kind: "invalid",
    });
    expect(request).not.toHaveBeenCalled();
    expect(holder.give(PURPOSE)).toBeNull();
  });

  it("drops the answer to a code that was on its way across it", async () => {
    const { holder, signOutAndBack } = await startedByAda();
    const answer = Promise.withResolvers<StepUpVerifyFetchResult>();
    const verifying = holder.verify(null, () => answer.promise);

    signOutAndBack();
    answer.resolve(CONFIRMED);

    await expect(verifying).resolves.toEqual({ kind: "invalid" });
    expect(holder.give(PURPOSE)).toBeNull();
  });

  it("keeps a started confirm, and drops a held credential, while the same person stays signed in", async () => {
    const { holder } = await startedByAda();

    holder.clear();

    await expect(
      holder.verify(null, () => Promise.resolve(CONFIRMED)),
    ).resolves.toMatchObject({ kind: "ok" });
    expect(holder.give(PURPOSE)).toBe(TOKEN);
    holder.clear();
    expect(holder.give(PURPOSE)).toBeNull();
  });
});

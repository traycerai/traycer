import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { AuthService, SupersededAuthEraError } from "@/lib/auth/auth-service";
import { profileResponse } from "@/components/settings/environment/__tests__/team-chat-auto-archive-test-support";
import { useAuthStore } from "@/stores/auth/auth-store";

type UserId = "user-a" | "user-b";

function jwt(family: string | null, nonce: string): string {
  const encode = (value: object): string =>
    btoa(JSON.stringify(value))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
  return [
    encode({ alg: "none" }),
    encode(family === null ? { nonce } : { familyId: family, nonce }),
    "sig",
  ].join(".");
}

interface Fixture {
  readonly auth: AuthService;
  readonly runnerHost: MockRunnerHost;
  /** Signs `userId` in through the token store, as another window does. */
  readonly adopt: (userId: UserId, token: string) => Promise<void>;
  /** Holds the credential delete a local sign-out ends in, until released. */
  readonly holdCredentialDelete: () => { readonly release: () => void };
  readonly dispose: () => void;
}

async function createFixture(initialToken: string): Promise<Fixture> {
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "https://authn.traycer.invalid",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  const userOfToken = new Map<string, UserId>([[initialToken, "user-a"]]);
  vi.stubGlobal(
    "fetch",
    (_input: string | URL | Request, init: RequestInit | undefined) => {
      const header = new Headers(init?.headers).get("Authorization") ?? "";
      return Promise.resolve(
        profileResponse(
          userOfToken.get(header.replace("Bearer ", "")) ?? "user-a",
        ),
      );
    },
  );
  const auth = new AuthService({ runnerHost });
  await runnerHost.tokenStore.signIn(
    { token: initialToken, refreshToken: "refresh-initial" },
    { id: "user-a", email: "user-a@example.com", name: "user-a" },
  );
  await auth.start();
  return {
    auth,
    runnerHost,
    adopt: async (userId, token) => {
      userOfToken.set(token, userId);
      await runnerHost.tokenStore.signIn(
        { token, refreshToken: `refresh-${token}` },
        { id: userId, email: `${userId}@example.com`, name: userId },
      );
      await vi.waitFor(() => {
        if (auth.getCurrentSessionSnapshot().token !== token)
          throw new Error("the token has not been adopted");
      });
    },
    holdCredentialDelete: () => {
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const deleteHeld = async (): Promise<void> => {
        await gate;
        runnerHost.tokenStoreEntries.clear();
      };
      vi.spyOn(runnerHost.tokenStore, "delete").mockImplementation(deleteHeld);
      vi.spyOn(runnerHost.tokenStore, "deleteIfToken").mockImplementation(
        async () => {
          await deleteHeld();
          return "deleted";
        },
      );
      return { release };
    },
    dispose: () => auth.dispose(),
  };
}

let fixture: Fixture | null = null;

beforeEach(() => {
  vi.stubGlobal("fetch", () => Promise.resolve(profileResponse("user-a")));
});

afterEach(() => {
  fixture?.dispose();
  fixture = null;
  useAuthStore.getState().setSignedOut();
  vi.unstubAllGlobals();
});

describe("signInCurrent", () => {
  it("keeps a press across a same-user token rotation of the same session family", async () => {
    fixture = await createFixture(jwt("fam-1", "1"));
    const { auth, adopt } = fixture;
    const chosen = auth.chosenSignIn();

    await adopt("user-a", jwt("fam-1", "2"));

    expect(auth.signInCurrent(chosen)).toBe(true);
  });

  it("keeps a press across a rotation when neither token names a family", async () => {
    fixture = await createFixture("opaque-1");
    const { auth, adopt } = fixture;
    const chosen = auth.chosenSignIn();
    expect(chosen.sessionFamily).toBeNull();

    await adopt("user-a", "opaque-2");

    expect(auth.signInCurrent(chosen)).toBe(true);
  });

  it("ends a press when a reconcile adopts a same-user token of another session family", async () => {
    fixture = await createFixture(jwt("fam-1", "1"));
    const { auth, adopt } = fixture;
    const chosen = auth.chosenSignIn();
    expect(chosen.sessionFamily).toBe("fam-1");

    await adopt("user-a", jwt("fam-2", "1"));

    expect(auth.chosenSignIn().accountGeneration).toBe(
      chosen.accountGeneration,
    );
    expect(auth.chosenSignIn().identityGeneration).toBe(
      chosen.identityGeneration,
    );
    expect(auth.signInCurrent(chosen)).toBe(false);
  });

  it("ends a press when the same account signs in again", async () => {
    fixture = await createFixture(jwt("fam-1", "1"));
    const { auth, runnerHost } = fixture;
    const chosen = auth.chosenSignIn();

    await auth.signIn();
    runnerHost.deviceFlow.emitResult({
      kind: "authorized",
      token: jwt("fam-1", "again"),
      refreshToken: "refresh-again",
    });
    await vi.waitFor(() => {
      if (auth.chosenSignIn().identityGeneration === chosen.identityGeneration)
        throw new Error("the sign-in has not landed");
    });

    expect(auth.signInCurrent(chosen)).toBe(false);
  });

  it("ends a press at once on a local sign-out, before its credential delete returns", async () => {
    fixture = await createFixture(jwt("fam-1", "1"));
    const { auth, holdCredentialDelete } = fixture;
    const chosen = auth.chosenSignIn();
    const held = holdCredentialDelete();

    const signedOut = auth.signOut();

    expect(auth.signInCurrent(chosen)).toBe(false);
    held.release();
    await signedOut;
  });

  it("ends a press after A to B to A, though the account is the one it was pressed on", async () => {
    fixture = await createFixture(jwt("fam-1", "1"));
    const { auth, adopt } = fixture;
    const chosen = auth.chosenSignIn();

    await adopt("user-b", jwt("fam-b", "1"));
    await adopt("user-a", jwt("fam-1", "1b"));

    expect(auth.chosenSignIn().userId).toBe("user-a");
    expect(auth.signInCurrent(chosen)).toBe(false);
  });

  it("ends a press after A to B to A projected from another window", async () => {
    fixture = await createFixture(jwt("fam-1", "1"));
    const { auth } = fixture;
    const chosen = auth.chosenSignIn();
    const project = (userId: UserId, token: string): Promise<void> =>
      auth.ingestProjectedSessionSnapshot({
        status: "signed-in",
        token,
        profile: { userId, userName: userId, email: `${userId}@example.com` },
        contextMetadata: { userId, username: userId },
        signedOutCause: null,
      });

    await project("user-b", jwt("fam-b", "1"));
    await project("user-a", jwt("fam-1", "1"));

    expect(auth.chosenSignIn().userId).toBe("user-a");
    expect(auth.signInCurrent(chosen)).toBe(false);
  });
});

describe("the predicate's callers on A to B to A", () => {
  it("ends an environment cloud's onOriginSignIn", async () => {
    fixture = await createFixture(jwt("fam-1", "1"));
    const { auth, adopt } = fixture;
    const cloud = auth.environmentCloud();
    expect(cloud.onOriginSignIn()).toBe(true);

    await adopt("user-b", jwt("fam-b", "1"));
    await adopt("user-a", jwt("fam-1", "1b"));

    expect(cloud.onOriginSignIn()).toBe(false);
  });

  it("refuses setTeamChatAutoArchive with a superseded era", async () => {
    fixture = await createFixture(jwt("fam-1", "1"));
    const { auth, adopt } = fixture;
    const chosen = auth.chosenSignIn();

    await adopt("user-b", jwt("fam-b", "1"));
    await adopt("user-a", jwt("fam-1", "1b"));

    await expect(
      auth.setTeamChatAutoArchive(
        "team-1",
        { enabled: true, includeUserCreated: false, idleSeconds: 3600 },
        chosen,
      ),
    ).rejects.toBeInstanceOf(SupersededAuthEraError);
  });
});

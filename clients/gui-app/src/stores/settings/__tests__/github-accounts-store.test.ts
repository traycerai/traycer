import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import {
  closeGithubAccountList,
  dropGithubConnect,
  noteGithubConnect,
  openGithubAccountList,
  retireGithubAccounts,
  useGithubAccountsStore,
  useGithubEnvironment,
  useGithubView,
  type GithubDirectConnect,
} from "../github-accounts-store";

/** A sign-in that lasts until the test ends it. */
function signIn(): {
  readonly cloud: EnvironmentCloud;
  readonly end: () => void;
} {
  let current = true;
  return {
    cloud: {
      authnBaseUrl: "https://authn.example.test",
      bearer: { kind: "cloud", getBearerToken: () => "session" },
      onOriginSignIn: () => current,
      transport: () => Promise.resolve({ status: 404, text: "{}" }),
    },
    end: () => {
      current = false;
    },
  };
}

const connect = (installationId: string): GithubDirectConnect => ({
  installationId,
  accountLogin: "octo-1",
  accountType: "Organization",
  code: null,
  askers: [],
});

beforeEach(() => {
  useGithubAccountsStore.setState({
    environments: new Map(),
    views: new Map(),
  });
});

describe("GitHub accounts store", () => {
  it("keeps one environment's list and connects out of another's", () => {
    const { cloud } = signIn();
    const other = renderHook(() => useGithubEnvironment("env-b"));
    const mine = renderHook(() => useGithubEnvironment("env-a"));

    act(() => {
      openGithubAccountList("env-a", cloud, []);
      noteGithubConnect("env-a", cloud, connect("111"));
    });

    expect(mine.result.current.listOpen).toBe(true);
    expect(mine.result.current.connects).toEqual([connect("111")]);
    expect(other.result.current.listOpen).toBe(false);
    expect(other.result.current.connects).toEqual([]);
  });

  it("replaces what an account had before, and drops only the one named", () => {
    const { cloud } = signIn();
    const { result } = renderHook(() => useGithubEnvironment("env-a"));

    act(() => {
      noteGithubConnect("env-a", cloud, connect("111"));
      noteGithubConnect("env-a", cloud, connect("222"));
      noteGithubConnect("env-a", cloud, {
        ...connect("111"),
        code: "github_removed",
      });
    });
    expect(
      result.current.connects.map(({ installationId, code }) => [
        installationId,
        code,
      ]),
    ).toEqual([
      ["222", null],
      ["111", "github_removed"],
    ]);

    act(() => {
      dropGithubConnect("env-a", cloud, "222");
    });
    expect(
      result.current.connects.map(({ installationId }) => installationId),
    ).toEqual(["111"]);
  });

  it("forgets who opened the list once it closes", () => {
    const { cloud } = signIn();
    const asker = vi.fn();
    openGithubAccountList("env-a", cloud, [asker]);
    closeGithubAccountList("env-a", cloud);

    expect(
      useGithubAccountsStore.getState().environments.get("env-a"),
    ).toMatchObject({ listOpen: false, askers: [] });
  });

  it("shows nothing of a sign-in that ended, and retires only that one's", () => {
    const ended = signIn();
    const lasting = signIn();
    openGithubAccountList("env-a", ended.cloud, []);
    openGithubAccountList("env-b", lasting.cloud, []);
    ended.end();

    const { result } = renderHook(() => useGithubEnvironment("env-a"));
    expect(result.current.listOpen).toBe(false);

    retireGithubAccounts();
    expect([...useGithubAccountsStore.getState().environments.keys()]).toEqual([
      "env-b",
    ]);
  });

  it("lets a sign-in that is over write nothing over the next one's entry", () => {
    const ended = signIn();
    const lasting = signIn();
    openGithubAccountList("env-a", lasting.cloud, []);
    ended.end();
    const { result } = renderHook(() => useGithubEnvironment("env-a"));

    act(() => {
      noteGithubConnect("env-a", ended.cloud, connect("111"));
    });

    expect(result.current.listOpen).toBe(true);
    expect(result.current.connects).toEqual([]);
  });

  it("lets the view in front alone ask, and the one behind asks again when it closes", () => {
    const first = renderHook(() => useGithubView("env-a"));
    expect(first.result.current).toBe(true);
    const elsewhere = renderHook(() => useGithubView("env-b"));

    const second = renderHook(() => useGithubView("env-a"));
    expect(second.result.current).toBe(true);
    expect(first.result.current).toBe(false);
    expect(elsewhere.result.current).toBe(true);

    second.unmount();
    expect(first.result.current).toBe(true);
  });
});

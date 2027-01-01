import { beforeEach, expect, it, onTestFinished } from "vitest";
import { writeLastComputer } from "@traycer-clients/shared/host-client/last-computer";
import { keptHostHello } from "@/lib/host/kept-host-hello";
import { setHostedSignIn } from "@/lib/auth/hosted-flag";

beforeEach(() => {
  localStorage.clear();
  setHostedSignIn(true);
  onTestFinished(() => setHostedSignIn(false));
});

const readBack = (userId: string, hostId: string): string | null | undefined =>
  keptHostHello(userId, hostId)?.read();

it("gives the next page what this person's computer said", () => {
  keptHostHello("me", "my-mac")?.keep("hello");
  expect(readBack("me", "my-mac")).toBe("hello");
  expect(readBack("me", "my-pc")).toBeNull();
  expect(readBack("someone-else", "my-mac")).toBeNull();
});

it("keeps the computer the next page starts with, whichever answers later", () => {
  keptHostHello("me", "my-mac")?.keep("mac");
  keptHostHello("me", "my-pc")?.keep("pc");
  expect(readBack("me", "my-mac")).toBe("mac");

  writeLastComputer("me", "my-pc");
  keptHostHello("me", "my-pc")?.keep("pc");
  expect(readBack("me", "my-pc")).toBe("pc");
});

it("keeps nothing away from the address whose sign-out removes it", () => {
  setHostedSignIn(false);
  expect(keptHostHello("me", "my-mac")).toBeNull();
});

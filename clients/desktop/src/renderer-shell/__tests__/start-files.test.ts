import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { START_FILES_ID } from "../../shared/start-files";

const asked = vi.hoisted(() => ({
  questions: [] as string[],
  answers: Promise.withResolvers<undefined>(),
}));

vi.mock("@traycer-clients/gui-app/preferences", () => ({
  keepStartupKeys: () => undefined,
  installDesktopUndeliveredSends: () => undefined,
  installDesktopLandingSends: () => undefined,
  importLegacyLocalStorage: () => {
    asked.questions.push(
      `asked with ${String(fetched().length)} files on their way`,
    );
    return asked.answers.promise;
  },
  openDesktopPreferences: () => asked.answers.promise,
}));
vi.mock("../restore-runner-host-errors", () => ({
  logUnhandledRunnerHostRejection: () => undefined,
  restoreRunnerHostErrors: (bridge: object) => bridge,
}));

function fetched(): readonly string[] {
  return [...document.head.querySelectorAll("link")].map((link) =>
    String(link.getAttribute("href")),
  );
}

beforeEach(() => {
  Object.defineProperty(window, "runnerHostTransport", {
    configurable: true,
    value: {},
  });
  document.head.innerHTML = `<template id="${START_FILES_ID}"><link rel="modulepreload" href="./a.js"><link rel="preload" as="style" href="./a.css"></template>`;
});

afterEach(() => {
  Reflect.deleteProperty(window, "runnerHostTransport");
});

it("fetches the page's start files while main answers the first question", async () => {
  expect(fetched()).toEqual([]);

  await import("../main");

  expect(asked.questions).toEqual(["asked with 0 files on their way"]);
  expect(fetched()).toEqual(["./a.js", "./a.css"]);
});

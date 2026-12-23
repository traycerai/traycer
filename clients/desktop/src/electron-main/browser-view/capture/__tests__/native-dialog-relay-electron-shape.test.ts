// @vitest-environment node
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { runElectronApp } from "../../__tests__/electron-app-runner";

const ELECTRON_APP_DIR = path.join(
  import.meta.dirname,
  "native-dialog-relay-electron-app",
);
const RUN_TIMEOUT_MS = 90_000;
const APP_DEADLINE_MS = 30_000;

const infoFieldsSchema = z.object({
  dialogType: z.string().nullable(),
  messageText: z.string().nullable(),
  defaultPromptText: z.string().nullable(),
});

const confirmRunSchema = z.object({
  argCount: z.number(),
  callbackIsFunction: z.boolean(),
  infoFields: infoFieldsSchema,
  boxesShown: z.number(),
  hasParentWindow: z.boolean(),
  hasSignal: z.boolean(),
  abortedAtCall: z.boolean().nullable(),
  listenerIsPromise: z.boolean(),
  callbackAnswers: z.array(z.tuple([z.boolean(), z.string()])),
  pageResult: z.boolean(),
});

const reportSchema = z.object({
  result: z.object({
    initialRunDialogListenerCount: z.number(),
    builtinIsFunction: z.boolean(),
    confirmAccept: confirmRunSchema,
    confirmDecline: confirmRunSchema,
    cancel: z.object({
      hasSignal: z.boolean(),
      abortedAtCall: z.boolean().nullable(),
      abortedAfterCancel: z.boolean(),
      abortEvents: z.number(),
      listenerIsPromise: z.boolean(),
      listenerSettled: z.boolean(),
      callbackAnswersAfterAbort: z.array(z.array(z.unknown())),
    }),
    mainWorldPrompt: z.object({
      threw: z.boolean(),
      message: z.string(),
    }),
    prompt: z.object({
      argCount: z.number(),
      callbackIsFunction: z.boolean(),
      infoFields: infoFieldsSchema,
      boxesShown: z.number(),
      listenerIsPromise: z.boolean(),
      callbackAnswers: z.array(z.tuple([z.boolean(), z.string()])),
      returnValue: z.null(),
    }),
    navigation: z.object({
      events: z.array(z.string()),
      readyToCommitArgs: z
        .object({
          url: z.string().nullable(),
          isInPlace: z.unknown(),
          isMainFrame: z.unknown(),
        })
        .nullable(),
      finalUrl: z.string(),
    }),
  }),
});
type Report = z.infer<typeof reportSchema>["result"];

describe("installed Electron dialog relay behaviour", () => {
  let workDir: string;
  let report: Report;

  beforeAll(async () => {
    workDir = await mkdtemp(
      path.join(tmpdir(), "traycer-native-dialog-relay-"),
    );
    const parsed = await runElectronApp({
      appDir: ELECTRON_APP_DIR,
      args: [],
      profileDir: path.join(workDir, "profile"),
      displayName: "Traycer Native Dialog Relay Test",
      deadlineMs: APP_DEADLINE_MS,
      label: null,
    });
    report = reportSchema.parse(parsed).result;
  }, RUN_TIMEOUT_MS);

  afterAll(async () => {
    await rm(workDir, { recursive: true, force: true, maxRetries: 3 });
  });

  it("installs one -run-dialog listener on a fresh WebContents and passes (info, callback)", () => {
    expect(report.initialRunDialogListenerCount).toBe(1);
    expect(report.builtinIsFunction).toBe(true);
    expect(report.confirmAccept.argCount).toBe(2);
    expect(report.confirmAccept.callbackIsFunction).toBe(true);
    expect(report.confirmAccept.infoFields).toEqual({
      dialogType: "confirm",
      messageText: "Accept confirm?",
      defaultPromptText: "",
    });
  });

  it("shows one parented box with an abort signal for confirm() and forwards (accepted, text) back to the page", () => {
    expect(report.confirmAccept).toMatchObject({
      boxesShown: 1,
      hasParentWindow: true,
      hasSignal: true,
      abortedAtCall: false,
      listenerIsPromise: true,
      callbackAnswers: [[true, ""]],
      pageResult: true,
    });
    expect(report.confirmDecline).toMatchObject({
      boxesShown: 1,
      hasParentWindow: true,
      hasSignal: true,
      abortedAtCall: false,
      listenerIsPromise: true,
      callbackAnswers: [[false, ""]],
      pageResult: false,
    });
  });

  it("aborts the box signal on -cancel-dialogs, drops late answers, and still settles the listener promise", () => {
    expect(report.cancel).toEqual({
      hasSignal: true,
      abortedAtCall: false,
      abortedAfterCancel: true,
      abortEvents: 1,
      listenerIsPromise: true,
      listenerSettled: true,
      callbackAnswersAfterAbort: [],
    });
  });

  it("answers a prompt with (false, '') without a box and throws 'prompt() is not supported.' in the page world", () => {
    expect(report.mainWorldPrompt).toEqual({
      threw: true,
      message: "prompt() is not supported.",
    });
    expect(report.prompt).toEqual({
      argCount: 2,
      callbackIsFunction: true,
      infoFields: {
        dialogType: "prompt",
        messageText: "Ask prompt?",
        defaultPromptText: "defVal",
      },
      boxesShown: 0,
      listenerIsPromise: true,
      callbackAnswers: [[false, ""]],
      returnValue: null,
    });
  });

  it("emits -ready-to-commit-navigation with leavesPage arguments before did-navigate and emits -cancel-dialogs when leaving with an open dialog", () => {
    expect(report.navigation.readyToCommitArgs).toEqual({
      url: "/page2",
      isInPlace: false,
      isMainFrame: true,
    });
    expect(report.navigation.events).toEqual([
      "did-start-navigation",
      "-ready-to-commit-navigation",
      "-cancel-dialogs",
      "did-navigate",
    ]);
    expect(report.navigation.finalUrl).toBe("/page2");
  });
});

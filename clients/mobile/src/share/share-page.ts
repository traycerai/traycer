import { z } from "zod";
import { accountContextSchema } from "@traycer/protocol/common/schemas";
import { createWhatwgStreamWebSocketFactory } from "@traycer-clients/shared/host-transport/whatwg-stream-ws-factory";
import { manualRedirectFetch } from "../manual-redirect-fetch";
import type { NativeAnswer } from "../native-environment-transport";
import { ShareEngine } from "./share-engine";
import {
  ShareFailure,
  accountChanged,
  type ShareFailureCode,
} from "./share-failure";

/**
 * The script the share extension runs in a web view nobody sees
 * (`ios/App/ShareExtension/ShareEngine.swift`). The sheet is native; this is
 * the app's own connection and message code, so a share travels exactly as a
 * message typed in the app does. Native calls `window.traycerShare`, and every
 * answer is JSON.
 */
interface NativeShare {
  postMessage(message: unknown): Promise<unknown>;
}

declare global {
  interface Window {
    readonly webkit?: {
      readonly messageHandlers: { readonly traycerShare: NativeShare };
    };
    traycerShare?: { call(input: unknown): Promise<string> };
  }
}

type Answer =
  | { readonly ok: true; readonly value: unknown }
  | {
      readonly ok: false;
      readonly code: ShareFailureCode;
      readonly message: string;
    };

function native(message: Readonly<Record<string, unknown>>): Promise<unknown> {
  const handler = window.webkit?.messageHandlers.traycerShare;
  if (handler === undefined) throw new Error("The share sheet isn't there.");
  return handler.postMessage(message);
}

// Requests leave through the extension: authn allows no page's origin.
window.fetch = (input, init) =>
  nativeFetch(input, { ...init, redirect: "manual" });

const nativeAnswerSchema: z.ZodType<NativeAnswer> = z.object({
  status: z.number(),
  headers: z.record(z.string(), z.string()),
  text: z.string(),
});

const nativeFetch = manualRedirectFetch(
  () => Promise.reject(new TypeError("The request was not sent.")),
  async (request) =>
    nativeAnswerSchema.parse(await native({ kind: "http", ...request })),
);

const config = __TRAYCER_SHARE_CONFIG__;

let engine: Promise<ShareEngine> | null = null;
const opened = (): Promise<ShareEngine> =>
  (engine ??= ShareEngine.open(
    {
      get: async (key) => {
        const value = await native({ kind: "get", key });
        return typeof value === "string" ? value : null;
      },
      set: async (key, value) => {
        await native({ kind: "set", key, value });
      },
      replace: async (key, expected, value) =>
        (await native({ kind: "replace", key, expected, value })) === true,
    },
    {
      authnBaseUrl: config.authnBaseUrl,
      relayBaseUrl: config.relayBaseUrl,
      appVersion: config.appVersion,
      webSocketFactory: createWhatwgStreamWebSocketFactory(),
    },
  ).catch((error: unknown) => {
    engine = null;
    throw error;
  }));
const inputSchema = z.discriminatedUnion("name", [
  z.object({ name: z.literal("account") }),
  z.object({
    name: z.literal("tasks"),
    userId: z.string(),
    query: z.string(),
    cursor: z.string().nullable(),
  }),
  z.object({
    name: z.literal("chats"),
    userId: z.string(),
    taskId: z.string(),
    hostId: z.string(),
  }),
  z.object({
    name: z.literal("send"),
    userId: z.string(),
    accountContext: accountContextSchema,
    destination: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("tracy") }),
      z.object({
        kind: z.literal("chat"),
        taskId: z.string(),
        chatId: z.string(),
        ownerUserId: z.string(),
        hostId: z.string(),
      }),
    ]),
    message: z.object({
      note: z.string(),
      text: z.string().nullable(),
      url: z.string().nullable(),
      images: z.array(
        z.object({
          id: z.string(),
          fileName: z.string(),
          mimeType: z.string(),
          size: z.number(),
          base64: z.string(),
        }),
      ),
    }),
    ids: z.object({ messageId: z.string(), clientActionId: z.string() }),
  }),
]);

async function answer(call: unknown): Promise<unknown> {
  const input = inputSchema.parse(call);
  const share = await opened();
  // WebKit may have restarted this script since the sheet opened, and it opens
  // for whoever is signed in by then.
  if (input.name !== "account" && input.userId !== share.userId) {
    throw accountChanged();
  }
  switch (input.name) {
    case "account":
      return share.account();
    case "tasks":
      return share.tasks(input.query, input.cursor);
    case "chats":
      return share.chats(input);
    case "send":
      await share.send(input);
      return {};
  }
}

window.traycerShare = {
  call: async (input) => {
    let result: Answer;
    try {
      result = { ok: true, value: await answer(input) };
    } catch (error) {
      result =
        error instanceof ShareFailure
          ? { ok: false, code: error.code, message: error.message }
          : {
              ok: false,
              // Only a share known not to have gone out may be let go of.
              code: "unconfirmed",
              message: "Something went wrong. Try again.",
            };
    }
    return JSON.stringify(result);
  },
};

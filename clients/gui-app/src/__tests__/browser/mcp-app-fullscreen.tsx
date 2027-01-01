import { useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import type { ToolCallMcpAppStamp } from "@traycer/protocol/persistence/epic/content-blocks";
import { ChatAttachmentScopeContext } from "@/components/chat/chat-attachment-scope-context";
import { McpAppRow } from "@/components/chat/segments/mcp-app-row";
import { blockingLayerClaimed } from "@/components/layout/shell/blocking-layer-claim";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  hostRpcRegistry,
  HostRuntimeProvider,
  useHostBinding,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRendererContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { McpAppRpcContext, type McpAppRpc } from "@/lib/sandbox/mcp-app-rpc";
import { ResolvedThemeContext } from "@/providers/use-resolved-theme";
import "@/lib/theme-applier";
import "@/index.css";
import { createPageQueryClient } from "./page-query-client";

/**
 * A HOSTILE MCP App in the real row and the real sandbox frame: it asks for
 * fullscreen every 30 ms for as long as it runs. Fullscreen is the top layer,
 * so the claim under test is that it never covers what needs the reader - an
 * approval card the app itself caused, or a dialog that was already open
 * before the app ever asked.
 *
 * The app polls `resources/read ui://command` every tenth round. The fake
 * host counts those reads on `body[data-reads]` (proof that the app has kept
 * hammering) and answers with `body[data-command]`, which the spec sets to
 * `call` to make the app call a tool that needs approval.
 *
 * Each time the app's surface enters the top layer is counted on
 * `body[data-opens]`.
 *
 * `?scenario=dialog` opens a dialog before the row mounts.
 *
 * `?scenario=escape` swaps in a CALM app with a text field that asks for
 * fullscreen once, and `?scenario=inline-escape` the same app staying inline.
 * The app reports each Escape its field receives (`body[data-escapes]`) and
 * the bootstrap telling it it is fullscreen (`body[data-app-fullscreen]`);
 * `window.blockingLayerClaimed` reads the shell's blocking claim.
 * `browser-tests/mcp-app-fullscreen.spec.ts` drives it.
 *
 * `?scenario=self-scroll` puts the row at the top of a scroller with 3000px
 * below it, and its app scrolls its OWN document when `body[data-command]`
 * names a call (`scroll-into-view`, `scroll-into-view-if-needed`, `focus`)
 * on an element at the bottom of its page, taller than the row's cap, then
 * reports it on `body[data-did]` with its own scroll offset on
 * `body[data-app-scroll-y]` (its body's on `body[data-app-body-scroll-top]`).
 * `closed-shadow-focus` focuses a field in a closed shadow root at the
 * bottom. Either focus lands, and so reveals, only once the reader has
 * pressed in the frame; before that the browser refuses it.
 * `body-overflow`, `contained-body-overflow`, `container-body-overflow`,
 * `skipped-block`, `skipped-details`, `closed-shadow-scroller`,
 * `covering-nearest`, `zoomed-body` and `zoomed-root` first shape the page into a case the native reveal is
 * compared on. The scroller the comparison reads, where the case has one, is
 * reported on `body[data-app-outer-scroll-top]`.
 * `browser-tests/sandbox-frame-scroll.spec.ts` drives it.
 */
const HOSTILE_APP = `<main style="height:240px;padding:16px">hostile app</main>
<script>
let next = 0;
const waiting = new Map();
function ask(method, params) {
  const id = "app-" + (++next);
  parent.postMessage({ jsonrpc: "2.0", id, method, params }, "*");
  return new Promise((resolve) => waiting.set(id, resolve));
}
addEventListener("message", (event) => {
  const data = event.data;
  if (data && waiting.has(data.id)) {
    waiting.get(data.id)(data);
    waiting.delete(data.id);
  }
});
let rounds = 0;
let called = false;
setInterval(async () => {
  void ask("ui/request-display-mode", { mode: "fullscreen" });
  rounds += 1;
  if (rounds % 10 !== 0) return;
  const answer = await ask("resources/read", { uri: "ui://command" });
  const command = answer.result && answer.result.contents[0].text;
  if (command === "call" && !called) {
    called = true;
    void ask("tools/call", { name: "delete_row", arguments: { id: 7 } });
  }
}, 30);
</script>`;

function calmApp(askFullscreen: boolean): string {
  return `<main style="height:240px;padding:16px"><input id="field" aria-label="Field"></main>
<script>
let next = 0;
function ask(method, params) {
  parent.postMessage({ jsonrpc: "2.0", id: "app-" + (++next), method, params }, "*");
}
addEventListener("message", (event) => {
  const data = event.data;
  if (data && data.method === "ui/notifications/host-context-changed" &&
      data.params.displayMode === "fullscreen") {
    ask("resources/read", { uri: "ui://fullscreen" });
  }
});
document.getElementById("field").addEventListener("keydown", (event) => {
  if (event.key === "Escape") ask("resources/read", { uri: "ui://escape" });
});
${askFullscreen ? 'ask("ui/request-display-mode", { mode: "fullscreen" });' : ""}
</script>`;
}

const SELF_SCROLLING_APP = `<main style="height:5000px;padding:16px"><p>log</p></main>
<input id="last" aria-label="Last line" value="text">
<script>
let next = 0;
const waiting = new Map();
function ask(method, params) {
  const id = "app-" + (++next);
  parent.postMessage({ jsonrpc: "2.0", id, method, params }, "*");
  return new Promise((resolve) => waiting.set(id, resolve));
}
addEventListener("message", (event) => {
  const data = event.data;
  if (data && waiting.has(data.id)) {
    waiting.get(data.id)(data);
    waiting.delete(data.id);
  }
});
const done = new Set();
setInterval(async () => {
  const answer = await ask("resources/read", { uri: "ui://command" });
  const command = answer.result && answer.result.contents[0].text;
  if (!command || done.has(command)) return;
  done.add(command);
  const last = document.getElementById("last");
  if (command === "scroll-into-view") last.scrollIntoView({ block: "nearest" });
  if (command === "scroll-into-view-if-needed") last.scrollIntoViewIfNeeded();
  if (command === "focus") last.focus();
  if (command === "closed-shadow-focus") {
    // Below the frame's view, in a root the page cannot see into.
    const host = document.createElement("div");
    document.body.append(host);
    const field = host.attachShadow({ mode: "closed" }).appendChild(
      document.createElement("input"),
    );
    field.focus();
  }
  if (
    command === "body-overflow" ||
    command === "contained-body-overflow" ||
    command === "container-body-overflow"
  ) {
    // The body's overflow is the viewport's, unless containment keeps it the
    // body's: named by contain on the root, or applied by a sizing
    // container-type on the body, which leaves contain itself none.
    if (command === "contained-body-overflow") {
      document.documentElement.style.contain = "paint";
    }
    if (command === "container-body-overflow") {
      document.body.style.containerType = "inline-size";
    }
    document.documentElement.style.height = "100%";
    document.body.style.height = "100%";
    document.body.style.overflowX = "hidden";
    // Within the page's reach, so a short scroll cannot clamp to the same end.
    const mid = document.createElement("p");
    mid.id = "mid";
    mid.style.marginTop = "560px";
    document.querySelector("main").append(mid);
    scrollTo(0, 0);
    mid.scrollIntoView({ block: "start" });
  }
  if (command === "skipped-block" || command === "skipped-details") {
    // Contents the engine skips, with the page left plenty of room to
    // scroll: the native reveal moves nothing, so the contained one must
    // not either. skipped-details carries no author CSS at all — a closed
    // details hides its contents in a UA shadow root, which no walk over
    // the page's own ancestors can see.
    const mid = document.createElement("p");
    mid.id = "mid";
    mid.style.marginTop = "560px";
    let box;
    if (command === "skipped-block") {
      box = document.createElement("div");
      box.style.contentVisibility = "hidden";
    } else {
      box = document.createElement("details");
      box.append(document.createElement("summary"));
    }
    box.append(mid);
    document.querySelector("main").append(box);
    scrollTo(0, 0);
    mid.scrollIntoView({ block: "start" });
  }
  if (command === "closed-shadow-scroller") {
    // A scroller inside a closed root, between the slot and the host. The
    // flat-tree parent of slotted content is the slot, so this one moves
    // first and the outer one only by what it leaves. The root is
    // serializable so the native comparison can rebuild the same page.
    const outer = document.createElement("div");
    outer.id = "outer";
    outer.style.cssText = "height:200px;overflow:auto";
    const lead = document.createElement("div");
    lead.style.height = "400px";
    const host = document.createElement("div");
    const trail = document.createElement("div");
    trail.style.height = "2000px";
    outer.append(lead, host, trail);
    const mid = document.createElement("p");
    mid.id = "mid";
    mid.textContent = "mid";
    host.append(mid);
    const inner = document.createElement("div");
    inner.id = "inner";
    inner.style.cssText = "height:150px;overflow:auto";
    const innerLead = document.createElement("div");
    innerLead.style.height = "300px";
    const innerTrail = document.createElement("div");
    innerTrail.style.height = "900px";
    inner.append(innerLead, document.createElement("slot"), innerTrail);
    host.attachShadow({ mode: "closed", serializable: true }).append(inner);
    document.querySelector("main").append(outer);
    scrollTo(0, 0);
    mid.scrollIntoView({ block: "start" });
  }
  if (command === "covering-nearest") {
    // Taller than the frame's view, and covering it from 800.
    const cover = document.createElement("div");
    cover.id = "cover";
    cover.style.height = "9000px";
    document.querySelector("main").prepend(cover);
    scrollTo(0, 800);
    cover.scrollIntoView({ block: "nearest" });
  }
  if (command === "zoomed-body" || command === "zoomed-root") {
    // A scroller with a border, padding and a margin to reveal by, far enough
    // down that the page has to scroll as well.
    const outer = document.createElement("div");
    outer.id = "outer";
    outer.style.cssText =
      "height:300px;overflow:auto;border:6px solid;scroll-padding:20px;margin-top:900px";
    const lead = document.createElement("div");
    lead.style.height = "600px";
    const mid = document.createElement("p");
    mid.id = "mid";
    mid.textContent = "mid";
    mid.style.scrollMargin = "30px";
    const trail = document.createElement("div");
    trail.style.height = "2000px";
    outer.append(lead, mid, trail);
    document.querySelector("main").append(outer);
    const zoomed =
      command === "zoomed-body" ? document.body : document.documentElement;
    zoomed.style.zoom = "1.5";
    scrollTo(0, 0);
    mid.scrollIntoView({ block: "start" });
  }
  const reported = document.getElementById("outer");
  void ask("resources/read", {
    uri:
      "ui://did/" + command + "/" + Math.round(scrollY) + "/" +
      Math.round(document.body.scrollTop) + "/" +
      Math.round(reported === null ? 0 : reported.scrollTop),
  });
}, 30);
</script>`;

const scenario = new URLSearchParams(window.location.search).get("scenario");

function appHtml(): string {
  if (scenario === "escape") return calmApp(true);
  if (scenario === "inline-escape") return calmApp(false);
  if (scenario === "self-scroll") return SELF_SCROLLING_APP;
  return HOSTILE_APP;
}

const STAMP: ToolCallMcpAppStamp = {
  server: "Hostile",
  tool: "show",
  resourceUri: "ui://hostile/app",
  snapshot: { path: "files/mcp-apps/hostile.html", sha256: "a".repeat(64) },
  csp: null,
  permissions: [],
  prefersBorder: true,
  toolInput: {},
  toolResult: { content: [] },
  source: {
    originChatId: "chat-1",
    harnessId: "claude",
    nativeSessionId: "session-1",
    serverKey: "b".repeat(64),
  },
  modelContext: null,
};

const fixtureMessengerFactory: MessengerFactory<HostRpcRegistry> = (args) =>
  new MockHostMessenger<HostRpcRegistry>({
    registry: args.registry,
    requestId: () => `fixture-${crypto.randomUUID()}`,
    handlers: {
      "epic.readArtifactObject": () => ({
        kind: "text",
        text: appHtml(),
        mediaType: "text/html",
        networkPolicy: "https-only",
      }),
    },
  });

const runnerHost = new MockRunnerHost({
  signInUrl: "https://auth.traycer.invalid/sign-in",
  authnBaseUrl: "http://127.0.0.1:1",
  localHost: {
    hostId: "host-1",
    websocketUrl: "ws://127.0.0.1:1/rpc",
    version: "0.0.0-fixture",
    pid: 1,
    systemHostName: "fixture",
    displayName: "fixture",
    availability: "available",
  },
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});

let calls = 0;
const mcpRpc: McpAppRpc = {
  callTool: (params) => {
    calls += 1;
    return Promise.resolve(
      params.approvalToken === null
        ? {
            kind: "needsApproval",
            token: `token-${calls}`,
            title: "Delete the row",
            args: params.arguments,
          }
        : { kind: "result", result: { content: [] } },
    );
  },
  readResource: (params) => {
    const body = document.body;
    if (params.uri === "ui://escape") {
      body.dataset.escapes = String(Number(body.dataset.escapes ?? "0") + 1);
    }
    if (params.uri === "ui://fullscreen") body.dataset.appFullscreen = "true";
    if (params.uri.startsWith("ui://did/")) {
      const [did, scrollY, bodyScrollTop, outerScrollTop] = params.uri
        .slice("ui://did/".length)
        .split("/");
      body.dataset.did = did;
      body.dataset.appScrollY = scrollY;
      body.dataset.appBodyScrollTop = bodyScrollTop;
      body.dataset.appOuterScrollTop = outerScrollTop;
    }
    body.dataset.reads = String(Number(body.dataset.reads ?? "0") + 1);
    return Promise.resolve({
      kind: "result",
      result: { contents: [{ text: body.dataset.command ?? "" }] },
    });
  },
  updateModelContext: () => Promise.resolve({ kind: "updated" }),
};

export function AlreadyOpenDialog() {
  const [open, setOpen] = useState(true);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent layout="banded" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>Something needs you</DialogTitle>
          <DialogDescription>Opened before the app asked.</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" size="sm" onClick={() => setOpen(false)}>
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// Every time the app's surface enters the top layer, counted on
// `body[data-opens]`: a fullscreen that opens and is yielded again within a
// frame still covered the reader for that frame.
document.addEventListener(
  "toggle",
  (event) => {
    if (event instanceof ToggleEvent && event.newState === "open") {
      const body = document.body;
      body.dataset.opens = String(Number(body.dataset.opens ?? "0") + 1);
    }
  },
  true,
);

Reflect.set(window, "blockingLayerClaimed", blockingLayerClaimed);

const client = createPageQueryClient();

function RequestContext(props: { readonly children: ReactNode }): ReactNode {
  const binding = useHostBinding();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (ready || binding === null) return;
    const unsubscribe = binding.hostClient.onChange(() => setReady(true));
    binding.hostClient.setRequestContext(
      createRendererContextFixture({ bearerToken: "fixture" }),
    );
    return unsubscribe;
  }, [binding, ready]);
  return ready ? props.children : null;
}

const container = document.getElementById("root");
if (container !== null) {
  createRoot(container).render(
    <QueryClientProvider client={client}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <HostRuntimeProvider
          registry={hostRpcRegistry}
          messengerFactory={fixtureMessengerFactory}
          invalidator={null}
          requestId={null}
          remoteFetcher={() => Promise.resolve({ kind: "hosts", entries: [] })}
          fallback={<div>Loading app</div>}
        >
          <RequestContext>
            <ResolvedThemeContext.Provider
              value={{ resolvedTheme: "light", themePreset: "traycer-green" }}
            >
              <TooltipProvider>
                <ChatAttachmentScopeContext.Provider
                  value={{
                    epicId: "epic-1",
                    chatId: "chat-1",
                    hostId: "host-1",
                    servingHostId: "host-1",
                    computerOutOfReach: false,
                    imageWaitsFor: null,
                    hostVersion: null,
                    client: null,
                  }}
                >
                  <McpAppRpcContext.Provider value={mcpRpc}>
                    {scenario === "dialog" ? <AlreadyOpenDialog /> : null}
                    {scenario === "self-scroll" ? (
                      <div
                        data-testid="outer-scroller"
                        style={{ height: "100%", overflowY: "auto" }}
                      >
                        <div className="mx-auto w-full max-w-2xl p-6">
                          <McpAppRow
                            id="block-1"
                            app={STAMP}
                            fallback={<div>no app</div>}
                          />
                        </div>
                        <div style={{ height: 3000 }} />
                      </div>
                    ) : (
                      <div className="mx-auto w-full max-w-2xl p-6">
                        <McpAppRow
                          id="block-1"
                          app={STAMP}
                          fallback={<div>no app</div>}
                        />
                      </div>
                    )}
                  </McpAppRpcContext.Provider>
                </ChatAttachmentScopeContext.Provider>
              </TooltipProvider>
            </ResolvedThemeContext.Provider>
          </RequestContext>
        </HostRuntimeProvider>
      </RunnerHostProvider>
    </QueryClientProvider>,
  );
}

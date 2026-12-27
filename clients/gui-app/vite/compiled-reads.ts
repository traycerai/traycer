import { parseSync, Visitor, type ESTree } from "vite";

const wakes = new Set([
  // The early return always reads the current theme.
  "sidebar-artwork.tsx/SidebarArtwork/useThemeRevision",
  // The following store selectors re-read the surface or pending bot.
  "use-agent-focus-request.ts/AgentFocusRequestEffects/useChatTileSurfaceRevision",
  "use-courier-chat.ts/useIsCourierChat/useNewTaskBotsVersion",
  "chat-history-fact.ts/useOptimisticCreateHistory/useNewTaskBotsVersion",
  "use-chat-powers.ts/useChatPowersForAddress/useNewTaskBotsVersion",
  // Effect-only hooks start a timer or issue reads.
  "browser-touch-selection.tsx/BrowserTouchLayer/useLongPressTick",
  "configuration-source-boundary.tsx/ConfigurationSourceBoundary/useConfigurationRevision",
  "use-environment-reads.ts/useEnvironmentStatusRead/useRereadOnRevision",
  // The tab items change with their locks, and host results with their queries.
  "split-slot-chooser.tsx/SplitSlotChooserContent/useSyncExternalStore",
  "one-plan-move-dialog.tsx/useComputerPlacement/useSyncExternalStore",
  // The next subscription reads the entry.
  "environment-mcp-servers.tsx/useServerListReading/useSyncExternalStore",
  // The claim and retry checks run on every draw.
  "use-host-claim.ts/useHostClaim/useSyncExternalStore",
  "use-status-bar-rate-limit-segments.ts/useStatusBarRateLimitSegments/useSyncExternalStore",
]);

const trigger = /^use(?:SyncExternalStore|[A-Z]\w*(?:Version|Tick|Revision))$/;

// Inspect the final JS. A source dependency array alone does not say
// whether the compiler retained the value. Limit the second check to known
// mutable getters directly inside a memo block. This cannot prove freshness
// for general getters, reducer increments, aliases or reads inside helpers.
// Only files sent through compiledAsShipped are checked.
export function compiledReadProblems(file: string, code: string): string[] {
  if (
    !code.includes("react/compiler-runtime") ||
    !/use(?:SyncExternalStore|[A-Z]\w*(?:Version|Tick|Revision))\(|\.getActiveHost(?:Id)?\(/.test(
      code,
    )
  )
    return [];
  const problems: string[] = [];
  const { program } = parseSync("compiled.js", code);
  const runtime = program.body.find(
    (node) =>
      node.type === "ImportDeclaration" &&
      node.source.value === "react/compiler-runtime",
  );
  if (runtime?.type !== "ImportDeclaration") return [];
  const factory = runtime.specifiers[0]?.local.name;
  const name = file.split(/[/\\]/).at(-1) ?? file;
  function check(fn: ESTree.Function | ESTree.ArrowFunctionExpression) {
    const body = fn.body;
    if (body?.type !== "BlockStatement") return;
    const memo = cacheName(body, factory);
    if (memo === null) return;
    const label = fn.id?.name ?? "anonymous";
    for (const step of body.body) {
      if (readsCachedHost(step, memo, code, name + "/" + label))
        problems.push(`${label}: cached active host`);
      const hook = discardedHook(step, code, body.end);
      if (hook !== null && !wakes.has(`${name}/${label}/${hook}`))
        problems.push(`${label}: discarded ${hook}`);
    }
  }
  new Visitor({
    FunctionDeclaration: check,
    FunctionExpression: check,
    ArrowFunctionExpression: check,
  }).visit(program);
  return problems;
}

function cacheName(
  body: ESTree.BlockStatement,
  factory: string | undefined,
): string | null {
  const first = body.body.at(0);
  const cache =
    first?.type === "VariableDeclaration" ? first.declarations[0] : null;
  if (
    cache?.init?.type !== "CallExpression" ||
    cache.init.callee.type !== "Identifier" ||
    cache.init.callee.name !== factory ||
    cache.id.type !== "Identifier"
  )
    return null;
  return cache.id.name;
}

function readsCachedHost(
  step: ESTree.Statement,
  memo: string,
  code: string,
  owner: string,
): boolean {
  if (
    step.type !== "IfStatement" ||
    step.consequent.type !== "BlockStatement" ||
    !code.slice(step.test.start, step.test.end).includes(memo + "[")
  )
    return false;
  for (const write of step.consequent.body) {
    if (
      write.type !== "ExpressionStatement" ||
      write.expression.type !== "AssignmentExpression"
    )
      continue;
    const value = write.expression.right;
    // Storing an event handler does not invoke it. An immediately
    // called closure is part of render, like any other call.
    const direct =
      value.type === "CallExpression" &&
      (value.callee.type === "ArrowFunctionExpression" ||
        value.callee.type === "FunctionExpression");
    const expression = code.slice(value.start, value.end);
    if (!direct && /=>|\bfunction\b/.test(expression)) continue;
    if (!/\.getActiveHost(?:Id)?\(/.test(expression)) continue;
    if (!ignoresCallerId(owner, expression)) return true;
  }
  return false;
}

function ignoresCallerId(owner: string, expression: string): boolean {
  // With no pool this call is skipped. With a pool both History methods
  // are account-wide, so only the serving decision selects the peer.
  if (owner === "use-pool-tier.ts/useAnsweringHostClient")
    return expression.includes("hostRpcServingTierHostId(");
  // Team secrets use the authn cache. A version change invalidates across
  // all hosts before this prop's extra host-scoped invalidation runs.
  return (
    owner === "secrets-settings-panel.tsx/TeamSecretsSettingsPanel" &&
    expression.includes("SecretsListPanel,") &&
    expression.includes("hostId: client.getActiveHostId()")
  );
}

function discardedHook(
  step: ESTree.Statement,
  code: string,
  end: number,
): string | null {
  const binding =
    step.type === "VariableDeclaration" ? step.declarations[0] : null;
  const call =
    step.type === "ExpressionStatement" ? step.expression : binding?.init;
  if (call?.type !== "CallExpression" || call.callee.type !== "Identifier")
    return null;
  const hook = call.callee.name;
  if (!trigger.test(hook)) return null;
  if (!binding) return hook;
  if (binding.id.type !== "Identifier") return null;
  // A discarded expression or a cache write alone is not a consumer.
  const uses = code
    .slice(step.end, end)
    .replace(/\bvoid\s+[\w$]+;|[\w$]+\[\d+\] = [\w$]+;/g, "")
    .split(/[^a-zA-Z0-9_$]+/);
  return uses.includes(binding.id.name) ? null : hook;
}

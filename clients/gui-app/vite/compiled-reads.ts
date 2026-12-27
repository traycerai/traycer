import { parseSync, Visitor, type ESTree } from "vite";

const trigger = /^use(?:SyncExternalStore|[A-Z]\w*(?:Version|Tick|Revision))$/;

// Only files sent through compiledAsShipped are checked. Look for a direct
// host read inside a compiler cache branch or a lost, explicit memo input in
// a named function. Bare wake-ups (including effect-only hooks), generic
// getters, reducer increments, aliases and reads through helpers need tests.
export function compiledReadProblems(
  file: string,
  code: string,
  source: string,
): string[] {
  if (
    !code.includes("react/compiler-runtime") ||
    !/use(?:SyncExternalStore|[A-Z]\w*(?:Version|Tick|Revision))\b|getActiveHost(?:Id)?\b/.test(
      code,
    )
  )
    return [];
  const problems: string[] = [];
  const { program } = parseSync("compiled.js", code, { preserveParens: false });
  const factory = imported(program, "react/compiler-runtime", "c");
  if (!factory) return [];
  const name = file.split(/[/\\]/).at(-1) ?? file;
  let inputs: Set<string> | undefined;
  function check(fn: ESTree.Function | ESTree.ArrowFunctionExpression) {
    const body = fn.body;
    if (body?.type !== "BlockStatement") return;
    const memo = cacheName(body, factory);
    if (memo === null) return;
    const label = fn.id?.name ?? "anonymous";
    if (
      code.includes("getActiveHost") &&
      readsCachedHost(program, body, memo, name + "/" + label)
    )
      problems.push(`${label}: cached active host`);
    for (const step of body.body) {
      const hook = directHook(step);
      if (!hook) continue;
      inputs ??= sourceMemoInputs(file, source);
      if (
        inputs.has(label + "/" + hook) &&
        discarded(step, body, program, memo)
      )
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

function imported(program: ESTree.Program, source: string, name: string) {
  for (const node of program.body) {
    if (node.type !== "ImportDeclaration" || node.source.value !== source)
      continue;
    for (const spec of node.specifiers) {
      if (spec.type === "ImportSpecifier" && named(spec.imported, name))
        return spec.local.name;
    }
  }
  return null;
}

function cacheName(
  body: ESTree.BlockStatement,
  factory: string | null,
): string | null {
  const first = body.body.at(0);
  const cache =
    first?.type === "VariableDeclaration" ? first.declarations[0] : null;
  if (
    cache?.init?.type !== "CallExpression" ||
    !named(cache.init.callee, factory) ||
    cache.id.type !== "Identifier"
  )
    return null;
  return cache.id.name;
}

function cacheRead(node: ESTree.Node, memo: string) {
  return (
    node.type === "MemberExpression" &&
    node.computed &&
    named(node.object, memo)
  );
}

function readsCachedHost(
  program: ESTree.Program,
  body: ESTree.BlockStatement,
  memo: string,
  owner: string,
) {
  const branches = body.body.flatMap((step) => {
    if (step.type !== "IfStatement") return [];
    let test = step.test;
    while (test.type === "LogicalExpression") test = test.left;
    return test.type === "BinaryExpression" && cacheRead(test.left, memo)
      ? [step.consequent]
      : [];
  });
  // A cached handler runs later. A directly invoked closure runs in render.
  let deferredUntil = 0;
  const immediate = new Set<ESTree.Node>();
  const ignored = new Set<ESTree.Node>();
  function closure(fn: ESTree.Node) {
    if (!immediate.has(fn)) deferredUntil = Math.max(deferredUntil, fn.end);
  }
  let found = false;
  new Visitor({
    FunctionDeclaration: closure,
    ArrowFunctionExpression: closure,
    FunctionExpression: closure,
    CallExpression(call) {
      if (call.start < deferredUntil) return;
      const { callee } = call;
      immediate.add(callee);
      const exception = unusedCallerId(owner, call, program);
      if (exception) ignored.add(exception);
      if (callee.type !== "MemberExpression" || callee.computed) return;
      if (
        named(callee.property, "getActiveHost") ||
        (named(callee.property, "getActiveHostId") && !ignored.has(call))
      )
        found = true;
    },
  }).visit({ ...program, body: branches });
  return found;
}

function named(node: ESTree.Node | undefined, name: string | null) {
  return node?.type === "Identifier" && node.name === name;
}

function unusedCallerId(
  owner: string,
  call: ESTree.CallExpression,
  program: ESTree.Program,
) {
  const first = call.arguments.at(0);
  const second = call.arguments.at(1);
  // The two pooled History methods ignore only the requester argument.
  if (
    owner === "use-pool-tier.ts/useAnsweringHostClient" &&
    named(call.callee, "hostRpcServingTierHostId") &&
    second?.type === "LogicalExpression" &&
    second.operator === "??" &&
    second.left.type === "ChainExpression"
  )
    return callerId(second.left.expression, "surfaceClient");
  // Team Undo invalidates all authn reads before the extra hostId refresh.
  if (
    owner === "secrets-settings-panel.tsx/TeamSecretsSettingsPanel" &&
    named(first, "SecretsListPanel") &&
    named(call.callee, imported(program, "react/jsx-runtime", "jsx")) &&
    second?.type === "ObjectExpression"
  ) {
    const prop = second.properties.find(
      (p) => p.type === "Property" && !p.computed && named(p.key, "hostId"),
    );
    if (prop?.type === "Property") return callerId(prop.value, "client");
  }
  return null;
}

function callerId(node: ESTree.Node, client: string) {
  return node.type === "CallExpression" &&
    node.arguments.length === 0 &&
    node.callee.type === "MemberExpression" &&
    named(node.callee.object, client)
    ? node
    : null;
}

function directHook(step: ESTree.Statement) {
  if (
    step.type !== "VariableDeclaration" &&
    step.type !== "ExpressionStatement"
  )
    return null;
  const call =
    step.type === "VariableDeclaration"
      ? step.declarations[0].init
      : step.expression;
  if (call?.type !== "CallExpression" || call.callee.type !== "Identifier")
    return null;
  return trigger.test(call.callee.name) ? call.callee.name : null;
}

// Match a single subscription per function and hook. Multiple invocations
// cannot safely be paired by name after the compiler rewrites the bindings.
function sourceMemoInputs(file: string, source: string) {
  const inputs = new Set<string>();
  if (!source.includes("useMemo") && !source.includes("useCallback"))
    return inputs;
  const { program } = parseSync(file, source);
  new Visitor({
    FunctionDeclaration(fn) {
      if (!fn.id || !fn.body) return;
      const label = fn.id.name;
      const bindings = new Map<string, string | null>();
      const deps = new Set<string>();
      for (const step of fn.body.body) {
        const hook = directHook(step);
        const variable =
          step.type === "VariableDeclaration" ? step.declarations[0] : null;
        if (hook) {
          bindings.set(
            hook,
            !bindings.has(hook) && variable?.id.type === "Identifier"
              ? variable.id.name
              : null,
          );
        }
        const expr =
          step.type === "ReturnStatement" ? step.argument : variable?.init;
        if (expr?.type === "CallExpression") addMemoInputs(expr, deps);
      }
      bindings.forEach((id, hook) => {
        if (id && deps.has(id)) inputs.add(label + "/" + hook);
      });
    },
  }).visit(program);
  return inputs;
}

function addMemoInputs(call: ESTree.CallExpression, deps: Set<string>) {
  if (!named(call.callee, "useMemo") && !named(call.callee, "useCallback"))
    return;
  const list = call.arguments.at(1);
  if (list?.type !== "ArrayExpression") return;
  for (const dep of list.elements)
    if (dep?.type === "Identifier") deps.add(dep.name);
}

function discarded(
  step: ESTree.Statement,
  body: ESTree.BlockStatement,
  program: ESTree.Program,
  memo: string,
) {
  if (step.type !== "VariableDeclaration") return true;
  const binding = step.declarations[0].id;
  if (binding.type !== "Identifier") return false;
  // A discarded expression or a cache write alone is not a consumer.
  let used = false;
  const ignored = new Set<ESTree.Node>();
  new Visitor({
    UnaryExpression(node) {
      if (node.operator === "void") ignored.add(node.argument);
    },
    AssignmentExpression(node) {
      if (cacheRead(node.left, memo)) ignored.add(node.right);
    },
    Identifier(node) {
      if (node.name === binding.name && !ignored.has(node)) used = true;
    },
  }).visit({
    ...program,
    body: body.body.filter((item) => item.start >= step.end),
  });
  return !used;
}

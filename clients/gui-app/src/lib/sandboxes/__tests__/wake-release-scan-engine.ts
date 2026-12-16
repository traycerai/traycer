/**
 * The engine behind `wake-release-scan.test.ts`: a static check that every
 * place that turns a woken sandbox into an effect (a chat create, a seeded
 * send, a terminal tile, a Pool `onReady`, a CLI attach) is dominated by the
 * release gate that proves the wake, in the same function.
 *
 * It reads the AST, not the text. A gate that is only imported, only named in
 * a comment or string, called after the effect, called in a different
 * function, negated the wrong way, or weakened by `|| true` does not count.
 * Each guard condition is evaluated for POLARITY: the sink must be reachable
 * only when the gate answered yes.
 */
import * as ts from "typescript";

/** How a gate must relate to its sink. */
export type GateForm =
  /**
   * An earlier `if` in the sink's own function that leaves (`return` or
   * `throw`) unless the gate said yes.
   */
  | "early"
  /**
   * The sink is only reachable when the gate said yes: an `if` then-branch, the
   * right side of `&&` / `||`, or a conditional's arm.
   */
  | "scoped"
  /**
   * An earlier plain statement in the sink's own block (or an enclosing one of
   * the same function) calls the gate, awaited when `awaited` says so. An `if`
   * sibling counts only when its condition names one of `branchOn`.
   */
  | "stmt-before"
  /** The gate is called somewhere inside the sink call's own arguments. */
  | "arg-call"
  /** The gate's name is read as a value in the sink call's own arguments. */
  | "arg-value"
  /** A property named like the gate is passed in the sink call's arguments. */
  | "arg-key";

export interface Site {
  readonly file: string;
  /** Nearest named function around the sink. */
  readonly fn: string;
  /** Final name of the sink callee. */
  readonly sink: string;
  readonly form: GateForm;
  /** Any one of these names satisfies the form. */
  readonly gates: readonly string[];
  /**
   * An ordinary site: `gates` may then be a plain identifier (a classification
   * such as `connectionOnly`), not a call. Say why it needs no wake proof.
   */
  readonly ordinary?: string;
  /** Identifiers whose `!== null` / `!== undefined` means "no wake to prove". */
  readonly applicable?: readonly string[];
  /** Only the calls whose argument text matches (one of several in a function). */
  readonly argsMatch?: RegExp;
  /** Only calls whose receiver text (`a.b` of `a.b.sink()`) matches. */
  readonly receiver?: RegExp;
  /** The sink's arguments from this index must mention a name matching this. */
  readonly argFrom?: { readonly index: number; readonly pattern: RegExp };
  /** For `stmt-before`: the gate call must be awaited. */
  readonly awaited?: boolean;
  /** For `stmt-before`: an `if` naming one of these may hold the gate call. */
  readonly branchOn?: readonly string[];
  /**
   * For `early` and `scoped`: the guard must come after the first call named
   * `call` (with a matching receiver) before the sink in its own function.
   * An earlier guard of the same gate is not the one that stands here.
   */
  readonly after?: { readonly call: string; readonly receiver?: RegExp };
  /** The sink's argument at `index` is exactly this text, not merely related. */
  readonly exactArg?: { readonly index: number; readonly text: string };
}

export type Requirement =
  /** A variable, function or property named `name` must call one of `contains`. */
  | {
      readonly kind: "calls";
      readonly file: string;
      readonly name: string;
      readonly contains: readonly string[];
    }
  /** `name` must be a gate by its own definition: it returns yes only when `from` did. */
  | {
      readonly kind: "derives";
      readonly file: string;
      readonly name: string;
      readonly from: readonly string[];
    }
  /** A return in `fn` is an `&&` chain holding each of these calls, as written. */
  | {
      readonly kind: "conjuncts";
      readonly file: string;
      readonly fn: string;
      readonly calls: readonly string[];
    }
  /** `fn` holds a property named `key`, its value matching `value`. */
  | {
      readonly kind: "has-key";
      readonly file: string;
      readonly fn: string;
      readonly key: string;
      readonly value: RegExp;
    }
  /** `fn` spreads exactly `text` into an object. */
  | {
      readonly kind: "spread-of";
      readonly file: string;
      readonly fn: string;
      readonly text: string;
    }
  /** `fn` holds a call whose text is exactly `call`: one link of its own. */
  | {
      readonly kind: "in-fn";
      readonly file: string;
      readonly fn: string;
      readonly call: string;
    }
  /**
   * In `fn`, `call` (with exactly `args`) is made, and its answer is vetoed by
   * an early exit on `veto`, before the first call to each of `before`.
   */
  | {
      readonly kind: "veto-before";
      readonly file: string;
      readonly fn: string;
      readonly call: string;
      readonly args: string;
      readonly veto: string;
      readonly before: readonly string[];
    };

export interface Violation {
  readonly file: string;
  readonly message: string;
}

type FnLike =
  | ts.FunctionDeclaration
  | ts.FunctionExpression
  | ts.ArrowFunction
  | ts.MethodDeclaration
  | ts.ConstructorDeclaration
  | ts.GetAccessorDeclaration
  | ts.SetAccessorDeclaration;

function isFnLike(node: ts.Node): node is FnLike {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isConstructorDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node)
  );
}

export function parse(text: string, fileName: string): ts.SourceFile {
  const kind = fileName.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(
    fileName,
    text,
    ts.ScriptTarget.Latest,
    true,
    kind,
  );
}

function nameText(name: ts.Node | undefined): string | null {
  if (name === undefined) return null;
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return name.text;
  return null;
}

/** A function's own name, or the binding it is assigned to. */
function fnName(fn: FnLike): string | null {
  if (
    (ts.isFunctionDeclaration(fn) || ts.isFunctionExpression(fn)) &&
    fn.name !== undefined
  )
    return fn.name.text;
  if (ts.isMethodDeclaration(fn)) return nameText(fn.name);
  let node: ts.Node = fn;
  while (
    ts.isParenthesizedExpression(node.parent) ||
    ts.isConditionalExpression(node.parent) ||
    ts.isAsExpression(node.parent) ||
    ts.isBinaryExpression(node.parent)
  )
    node = node.parent;
  const parent = node.parent;
  if (ts.isVariableDeclaration(parent)) return nameText(parent.name);
  if (ts.isPropertyAssignment(parent)) return nameText(parent.name);
  if (ts.isPropertyDeclaration(parent)) return nameText(parent.name);
  return null;
}

function nearestFn(node: ts.Node): FnLike | null {
  if (ts.isSourceFile(node)) return null;
  for (
    let at: ts.Node | undefined = node.parent;
    !ts.isSourceFile(at);
    at = at.parent
  )
    if (isFnLike(at)) return at;
  return null;
}

/** The nearest enclosing function that has a name. */
export function nearestNamed(node: ts.Node): string | null {
  if (ts.isSourceFile(node)) return null;
  for (
    let at: ts.Node | undefined = node.parent;
    !ts.isSourceFile(at);
    at = at.parent
  ) {
    if (!isFnLike(at)) continue;
    const name = fnName(at);
    if (name !== null) return name;
  }
  return null;
}

function calleeName(call: ts.CallExpression): string | null {
  const callee = call.expression;
  if (ts.isIdentifier(callee)) return callee.text;
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
  return null;
}

function receiverText(call: ts.CallExpression): string {
  return ts.isPropertyAccessExpression(call.expression)
    ? call.expression.expression.getText()
    : "";
}

export function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  ts.forEachChild(node, (child) => walk(child, visit));
}

export function callsOf(
  source: ts.SourceFile,
  name: string,
): readonly ts.CallExpression[] {
  const found: ts.CallExpression[] = [];
  walk(source, (node) => {
    if (ts.isCallExpression(node) && calleeName(node) === name)
      found.push(node);
  });
  return found;
}

/* ------------------------------------------------------------------ */
/* Polarity                                                           */
/* ------------------------------------------------------------------ */

interface Gates {
  readonly names: ReadonlySet<string>;
  /** An ordinary classification may be a plain identifier, not a call. */
  readonly identifiers: boolean;
  readonly applicable: ReadonlySet<string>;
}

function unwrap(expression: ts.Expression): ts.Expression {
  let at = expression;
  while (
    ts.isParenthesizedExpression(at) ||
    ts.isNonNullExpression(at) ||
    ts.isAsExpression(at)
  )
    at = at.expression;
  return at;
}

function boolLiteral(expression: ts.Expression): boolean | null {
  const at = unwrap(expression);
  if (at.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (at.kind === ts.SyntaxKind.FalseKeyword) return false;
  return null;
}

function nullish(expression: ts.Expression): boolean {
  const at = unwrap(expression);
  return (
    at.kind === ts.SyntaxKind.NullKeyword ||
    (ts.isIdentifier(at) && at.text === "undefined")
  );
}

/** `x !== null` or `x !== undefined` about an identifier the site calls applicable. */
function notApplicable(expression: ts.Expression, gates: Gates): boolean {
  const at = unwrap(expression);
  if (!ts.isBinaryExpression(at)) return false;
  const op = at.operatorToken.kind;
  if (
    op !== ts.SyntaxKind.ExclamationEqualsEqualsToken &&
    op !== ts.SyntaxKind.ExclamationEqualsToken
  )
    return false;
  if (!nullish(at.left) && !nullish(at.right)) return false;
  const other = nullish(at.right) ? at.left : at.right;
  // The argument itself, not another object's property of the same name.
  const text = unwrap(other);
  return ts.isIdentifier(text) && gates.applicable.has(text.text);
}

/** `true` means: the expression being true proves the gate said yes. */
function yes(expression: ts.Expression, gates: Gates): boolean {
  const at = unwrap(expression);
  if (ts.isAwaitExpression(at)) return yes(at.expression, gates);
  if (ts.isCallExpression(at)) {
    const name = calleeName(at);
    return name !== null && gates.names.has(name);
  }
  if (ts.isIdentifier(at)) return gates.identifiers && gates.names.has(at.text);
  if (ts.isPrefixUnaryExpression(at)) {
    return at.operator === ts.SyntaxKind.ExclamationToken
      ? no(at.operand, gates)
      : false;
  }
  if (ts.isBinaryExpression(at)) {
    const op = at.operatorToken.kind;
    if (op === ts.SyntaxKind.AmpersandAmpersandToken)
      return yes(at.left, gates) || yes(at.right, gates);
    if (op === ts.SyntaxKind.BarBarToken)
      return yes(at.left, gates) && yes(at.right, gates);
    return compared(at, gates, true);
  }
  return false;
}

function compared(
  at: ts.BinaryExpression,
  gates: Gates,
  positive: boolean,
): boolean {
  const op = at.operatorToken.kind;
  const equal =
    op === ts.SyntaxKind.EqualsEqualsEqualsToken ||
    op === ts.SyntaxKind.EqualsEqualsToken;
  const unequal =
    op === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
    op === ts.SyntaxKind.ExclamationEqualsToken;
  if (!equal && !unequal) return false;
  const right = boolLiteral(at.right);
  const literal = right ?? boolLiteral(at.left);
  if (literal === null) return false;
  const other = right !== null ? at.left : at.right;
  return (positive === equal) === literal
    ? yes(other, gates)
    : no(other, gates);
}

/** `true` means: the expression being false proves the gate said yes. */
function no(expression: ts.Expression, gates: Gates): boolean {
  const at = unwrap(expression);
  if (ts.isAwaitExpression(at)) return no(at.expression, gates);
  if (ts.isCallExpression(at) || ts.isIdentifier(at)) return false;
  if (ts.isPrefixUnaryExpression(at)) {
    return at.operator === ts.SyntaxKind.ExclamationToken
      ? yes(at.operand, gates)
      : false;
  }
  if (ts.isBinaryExpression(at)) {
    const op = at.operatorToken.kind;
    if (op === ts.SyntaxKind.BarBarToken)
      return no(at.left, gates) || no(at.right, gates);
    if (op === ts.SyntaxKind.AmpersandAmpersandToken) {
      const left = no(at.left, gates) || notApplicable(at.left, gates);
      const right = no(at.right, gates) || notApplicable(at.right, gates);
      return left && right;
    }
    return compared(at, gates, false);
  }
  return false;
}

/** Does `node` call a gate, or (an ordinary classification) name it? */
function containsGate(node: ts.Node, gates: Gates): boolean {
  let found = false;
  walk(node, (inner) => {
    if (found) return;
    if (ts.isCallExpression(inner)) {
      const name = calleeName(inner);
      if (name !== null && gates.names.has(name)) found = true;
    } else if (gates.identifiers && ts.isIdentifier(inner)) {
      if (gates.names.has(inner.text)) found = true;
    }
  });
  return found;
}

function returnedExpressions(fn: FnLike): readonly ts.Expression[] {
  const body = fn.body;
  if (body === undefined) return [];
  if (!ts.isBlock(body)) return [body];
  const found: ts.Expression[] = [];
  const visit = (node: ts.Node): void => {
    if (node !== body && isFnLike(node)) return;
    if (ts.isReturnStatement(node) && node.expression !== undefined)
      found.push(node.expression);
    ts.forEachChild(node, visit);
  };
  visit(body);
  return found;
}

/**
 * The base gates plus every local function that answers yes only when one of
 * them did: `const issueCurrent = () => owner() && release?.() !== false`.
 */
function declaredFunction(node: ts.Node) {
  if (ts.isFunctionDeclaration(node)) return node;
  if (!ts.isVariableDeclaration(node) || !node.initializer) return null;
  const value = node.initializer;
  return ts.isArrowFunction(value) || ts.isFunctionExpression(value)
    ? value
    : null;
}

export function expandGates(
  source: ts.SourceFile,
  base: readonly string[],
  at: ts.Node | undefined,
): ReadonlySet<string> {
  const names = new Set(base);
  for (let round = 0; round < 4; round += 1) {
    const size = names.size;
    walk(source, (node) => {
      const fn = declaredFunction(node);
      if (!fn) return;
      const name = fnName(fn);
      if (name === null || names.has(name)) return;
      // A local that derives a gate is one only where it is in scope: the
      // function that declares it, not every other function of the file.
      if (at !== undefined && !within(at, nearestFn(node) ?? source)) return;

      const returned = returnedExpressions(fn);
      const gates: Gates = {
        names,
        identifiers: false,
        applicable: new Set(),
      };
      if (returned.length > 0 && returned.every((e) => yes(e, gates))) {
        const binding = at && directBinding(source, name, at);
        if (binding && binding !== node) return;
        names.add(name);
      }
    });
    if (size === names.size) break;
  }
  return names;
}

/* ------------------------------------------------------------------ */
/* Guards                                                             */
/* ------------------------------------------------------------------ */

/** A call that exits its function: `return`, `throw`, at the branch's top level. */
function exits(branch: ts.Statement): boolean {
  if (ts.isReturnStatement(branch) || ts.isThrowStatement(branch)) return true;
  if (ts.isBlock(branch))
    return branch.statements.some(
      (statement) =>
        ts.isReturnStatement(statement) || ts.isThrowStatement(statement),
    );
  return false;
}

function within(inner: ts.Node, outer: ts.Node): boolean {
  return inner.pos >= outer.pos && inner.end <= outer.end;
}

/** Every condition that makes a sink unreachable unless the gate said yes, nearest block first. */
function earlyGuards(sink: ts.Node, gates: Gates): readonly ts.Expression[] {
  const own = nearestFn(sink);
  const found: ts.Expression[] = [];
  let child: ts.Node = sink;
  for (
    let at: ts.Node | undefined = sink.parent;
    !ts.isSourceFile(at);
    at = at.parent
  ) {
    if (at === own) return found;
    if (ts.isBlock(at) || ts.isSourceFile(at) || ts.isCaseClause(at)) {
      for (const statement of at.statements) {
        if (statement.end > child.pos) break;
        if (
          ts.isIfStatement(statement) &&
          exits(statement.thenStatement) &&
          no(statement.expression, gates)
        )
          found.push(statement.expression);
      }
    }
    child = at;
  }
  return found;
}

/** Where the last call `after` names ends, before the sink, in its own function. */
function afterMarkerEnd(sink: ts.Node, after: Site["after"]): number {
  if (after === undefined) return -1;
  const own = nearestFn(sink);
  let best = -1;
  walk(own ?? sink.getSourceFile(), (node) => {
    if (
      ts.isCallExpression(node) &&
      calleeName(node) === after.call &&
      (after.receiver === undefined ||
        after.receiver.test(receiverText(node))) &&
      nearestFn(node) === own &&
      node.end <= sink.getStart()
    )
      // The refusal branch undoes the first optimistic input.set before returning.
      best =
        after.call === "set" && best !== -1 ? best : Math.max(best, node.end);
  });
  return best === -1 ? Number.POSITIVE_INFINITY : best;
}

/** The first early guard the site accepts, past its `after` marker if it names one. */
function earlyGuard(
  sink: ts.Node,
  gates: Gates,
  after: Site["after"],
): ts.Expression | null {
  const marker = afterMarkerEnd(sink, after);
  return (
    earlyGuards(sink, gates).find((guard) => guard.getStart() >= marker) ?? null
  );
}

/** The condition whose branch the sink sits in, true only on a gate yes. */
function scopedGuard(
  sink: ts.Node,
  gates: Gates,
  after: Site["after"],
): ts.Expression | null {
  const guard = nearestScopedGuard(sink, gates);
  if (guard === null || after === undefined) return guard;
  return guard.getStart() >= afterMarkerEnd(sink, after) ? guard : null;
}

function nearestScopedGuard(sink: ts.Node, gates: Gates): ts.Expression | null {
  const own = nearestFn(sink);
  let child: ts.Node = sink;
  for (
    let at: ts.Node | undefined = sink.parent;
    !ts.isSourceFile(at);
    at = at.parent
  ) {
    if (at === own) return null;
    if (ts.isIfStatement(at)) {
      if (within(child, at.thenStatement) && yes(at.expression, gates))
        return at.expression;
      if (
        at.elseStatement !== undefined &&
        within(child, at.elseStatement) &&
        no(at.expression, gates)
      )
        return at.expression;
    }
    const guard = expressionGuard(at, child, gates);
    if (guard) return guard;
    child = at;
  }
  return null;
}

function expressionGuard(
  at: ts.Node,
  child: ts.Node,
  gates: Gates,
): ts.Expression | null {
  if (ts.isBinaryExpression(at)) {
    const op = at.operatorToken.kind;
    if (
      op === ts.SyntaxKind.AmpersandAmpersandToken &&
      within(child, at.right) &&
      yes(at.left, gates)
    )
      return at.left;
    if (
      op === ts.SyntaxKind.BarBarToken &&
      within(child, at.right) &&
      no(at.left, gates)
    )
      return at.left;
  }
  if (ts.isConditionalExpression(at)) {
    if (within(child, at.whenTrue) && yes(at.condition, gates))
      return at.condition;
    if (within(child, at.whenFalse) && no(at.condition, gates))
      return at.condition;
  }
  return null;
}

function executedGate(node: ts.Node, gates: Gates, awaited: boolean): boolean {
  if (!ts.isExpressionStatement(node)) return false;
  const expression = unwrap(node.expression);
  if (awaited !== ts.isAwaitExpression(expression)) return false;
  const call = ts.isAwaitExpression(expression)
    ? unwrap(expression.expression)
    : expression;
  if (!ts.isCallExpression(call)) return false;
  const name = calleeName(call);
  if (name === null) return false;
  if (gates.names.has("refuseStaleIssue"))
    return (
      squash(call.getText()) === "refuseStaleIssue(asPending(variables),client)"
    );
  if (gates.names.has("confirmSandboxWake"))
    return (
      squash(call.getText()) ===
      "untilAborted(confirmSandboxWake(read.signal),read.signal)"
    );
  if (gates.names.has("confirm"))
    return squash(call.getText()) === "untilAborted(confirm(signal),signal)";
  if (gates.names.has(name)) return true;
  return (
    name === "prove" &&
    call.arguments.length === 1 &&
    yes(call.arguments[0], gates)
  );
}

function allowedBranch(test: ts.Expression, names: readonly string[]): boolean {
  const text = squash(test.getText());
  if (names.includes("ack"))
    return text === 'ack!==undefined&&plan.effects.includes("retry")';
  if (names.includes("attachment"))
    return text === "confirmSandboxWake!==undefined&&attachment!==null";
  return names.some(
    (name) =>
      text === name ||
      text === name + "!==undefined" ||
      text === name + "!==null",
  );
}

function statementBefore(
  sink: ts.Node,
  gates: Gates,
  awaited: boolean,
  branchOn: readonly string[],
): boolean {
  const own = nearestFn(sink);
  const holds = (node: ts.Node): boolean => {
    if (ts.isIfStatement(node))
      return (
        allowedBranch(node.expression, branchOn) &&
        executedGate(node.thenStatement, gates, awaited)
      );
    return executedGate(node, gates, awaited);
  };
  let child: ts.Node = sink;
  for (
    let at: ts.Node | undefined = sink.parent;
    !ts.isSourceFile(at);
    at = at.parent
  ) {
    if (at === own) return false;
    if (ts.isBlock(at) || ts.isSourceFile(at) || ts.isCaseClause(at)) {
      if (
        at.statements.some(
          (statement) => statement.end <= child.pos && holds(statement),
        )
      )
        return true;
    }
    child = at;
  }
  return false;
}

/** An identifier read as a value: not the key of a property assignment. */
function isValueRead(node: ts.Identifier): boolean {
  const parent = node.parent;
  return !(ts.isPropertyAssignment(parent) && parent.name === node);
}

function argsContain(
  call: ts.CallExpression,
  gates: Gates,
  mode: "call" | "value" | "key",
): boolean {
  return call.arguments.some((argument) => {
    let found = false;
    walk(argument, (inner) => {
      if (found) return;
      if (mode === "call") {
        if (ts.isCallExpression(inner)) {
          const name = calleeName(inner);
          if (name !== null && gates.names.has(name)) found = true;
        }
      } else if (mode === "key") {
        if (
          (ts.isPropertyAssignment(inner) ||
            ts.isShorthandPropertyAssignment(inner)) &&
          gates.names.has(nameText(inner.name) ?? "")
        )
          found = true;
      } else if (
        ts.isIdentifier(inner) &&
        gates.names.has(inner.text) &&
        isValueRead(inner)
      ) {
        found = true;
      }
    });
    return found;
  });
}

function argumentsMention(
  call: ts.CallExpression,
  from: number,
  pattern: RegExp,
): boolean {
  return call.arguments.slice(from).some((argument) => {
    let found = false;
    walk(argument, (inner) => {
      if (ts.isIdentifier(inner) && pattern.test(inner.text)) found = true;
    });
    return found;
  });
}

function gatesOf(
  source: ts.SourceFile,
  site: Site,
  at: ts.Node | undefined,
): Gates {
  return {
    names: expandGates(source, site.gates, at),
    identifiers: site.ordinary !== undefined,
    applicable: new Set(site.applicable ?? []),
  };
}

function boundWake(call: ts.CallExpression, fn: string): boolean {
  const binding = call.arguments.at(1);
  if (!binding || !ts.isObjectLiteralExpression(binding)) return false;
  const reservation = fn === "wake" ? "reservation" : "granted";
  const fields = binding.properties.map((prop) => squash(prop.getText()));
  return (
    fields.includes("target:proof.origin") &&
    fields.includes(
      "actionCurrent:()=>" + reservation + "()&&canIssueRetryWake(send)",
    ) &&
    binding.properties.every(ts.isPropertyAssignment)
  );
}

function forwardsAcceptance(call: ts.CallExpression): boolean {
  const callback = call.arguments.at(1);
  if (!callback || !ts.isArrowFunction(callback) || !ts.isBlock(callback.body))
    return false;
  const statements = callback.body.statements;
  if (
    statements.length !== 3 ||
    squash(statements[0].getText()) !== "accepted=retryRequest.id;"
  )
    return false;
  const capture = statements.at(-2);
  const result = statements.at(-1);
  return (
    !!capture &&
    !!result &&
    ts.isVariableStatement(capture) &&
    squash(capture.getText()) ===
      "constscope=beginDispatchWake({...send,retryRequest},row,auth,queryClient,);" &&
    ts.isReturnStatement(result) &&
    squash(result.getText()) ===
      "returnscope===null?null:{...retryRequest,accepted:scope};"
  );
}

function refusesStaleIssue(source: ts.SourceFile): boolean {
  return functionsNamed(source, "refuseStaleIssue").some((fn) => {
    if (!fn.body || !ts.isBlock(fn.body)) return false;
    const guard = fn.body.statements.at(0);
    if (
      !guard ||
      !ts.isIfStatement(guard) ||
      squash(guard.expression.getText()) !==
        "input.issueCurrent?.(client)===false"
    )
      return false;
    const branch = guard.thenStatement;
    return ts.isBlock(branch) && branch.statements.some(ts.isThrowStatement);
  });
}

function linkedArguments(call: ts.CallExpression, site: Site): boolean {
  if (
    site.sink === "sendAction" &&
    site.fn === "sendAction" &&
    !directFrame(call)
  )
    return false;
  if (site.sink === "startSandboxWake" && !boundWake(call, site.fn))
    return false;
  if (site.sink === "requestDispatchRetry" && !forwardsAcceptance(call))
    return false;
  if (site.sink === "putDraftBlobs" && !refusesStaleIssue(call.getSourceFile()))
    return false;
  if (site.exactArg !== undefined) {
    const argument = call.arguments.at(site.exactArg.index);
    if (
      argument === undefined ||
      squash(argument.getText()) !== squash(site.exactArg.text)
    )
      return false;
  }
  return true;
}
function satisfies(call: ts.CallExpression, site: Site, gates: Gates): boolean {
  if (!linkedArguments(call, site)) return false;
  switch (site.form) {
    case "early":
      return earlyGuard(call, gates, site.after) !== null;
    case "scoped":
      return scopedGuard(call, gates, site.after) !== null;
    case "stmt-before":
      return statementBefore(
        call,
        gates,
        site.awaited === true,
        site.branchOn ?? [],
      );
    case "arg-call":
      return argsContain(call, gates, "call");
    case "arg-value":
      return argsContain(call, gates, "value");
    case "arg-key":
      return argsContain(call, gates, "key");
  }
}

function matchingCalls(
  source: ts.SourceFile,
  site: Site,
): readonly ts.CallExpression[] {
  return callsOf(source, site.sink).filter(
    (call) =>
      nearestNamed(call) === site.fn &&
      (site.receiver === undefined || site.receiver.test(receiverText(call))) &&
      (site.argsMatch === undefined ||
        site.argsMatch.test(call.arguments.map((a) => a.getText()).join(","))),
  );
}

function labelOf(site: Site): string {
  return `${site.sink} in ${site.fn} (${site.form} via ${site.gates.join("|")})`;
}

/* ------------------------------------------------------------------ */
/* Requirements                                                       */
/* ------------------------------------------------------------------ */

function functionsNamed(source: ts.SourceFile, name: string): FnLike[] {
  const found: FnLike[] = [];
  walk(source, (node) => {
    if (isFnLike(node) && fnName(node) === name) found.push(node);
  });
  return found;
}

/** A Retry must use the mailbox check on its own path. */
function retryResult(fn: FnLike): readonly ts.Expression[] {
  if (!fn.body || !ts.isBlock(fn.body)) return [];
  const direct = nodes(fn.body)
    .filter(ts.isReturnStatement)
    .filter((node) => nearestFn(node) === fn);
  if (fnName(fn) === "canIssueRetryWake") {
    const result = direct[0];
    return direct.length === 1 && result.parent === fn.body && result.expression
      ? [result.expression]
      : [];
  }
  const [refusal, retry] = direct;
  if (
    direct.length !== 3 ||
    refusal.expression?.kind !== ts.SyntaxKind.FalseKeyword
  )
    return [];
  const branch = retry.parent;
  if (
    !ts.isIfStatement(branch) ||
    branch.parent !== fn.body ||
    branch.thenStatement !== retry ||
    squash(branch.expression.getText()) !== "send.retryHandledId!==undefined"
  )
    return [];
  return retry.expression ? [retry.expression] : [];
}

/** Read only the current callback of the action passed to the two releases. */
function authorityCallback(
  fn: FnLike,
  release: ts.Expression,
): ts.Expression | null {
  const binding = directBinding(fn.getSourceFile(), "action", release);
  if (
    !binding ||
    !ts.isVariableDeclaration(binding) ||
    binding.parent.parent.parent !== fn.body ||
    !binding.initializer ||
    !ts.isConditionalExpression(binding.initializer)
  )
    return null;
  const action = binding.initializer.whenFalse;
  if (!ts.isObjectLiteralExpression(action)) return null;
  const current = action.properties.at(-1);
  if (
    !current ||
    !ts.isPropertyAssignment(current) ||
    nameText(current.name) !== "current" ||
    !ts.isArrowFunction(current.initializer) ||
    ts.isBlock(current.initializer.body)
  )
    return null;
  return current.initializer.body;
}

function authorityResults(fn: FnLike): readonly ts.Expression[] {
  const results = returnedExpressions(fn);
  if (results.length !== 1 || !ts.isArrowFunction(results[0])) return [];
  const releases = returnedExpressions(results[0]).filter(
    (expr) => boolLiteral(expr) !== false,
  );
  if (releases.length !== 1) return [];
  const callback = authorityCallback(fn, releases[0]);
  if (!callback) return [];
  const required = new Set(
    conjunctsOf(callback).map((part) => squash(part.getText())),
  );
  return required.has("auth.signInCurrent(chosen)") &&
    required.has("current(auth)")
    ? releases
    : [];
}

function returnsWithin(fn: FnLike): readonly ts.Expression[] {
  if (fnName(fn) === "usePendingWakeAuthority") return authorityResults(fn);
  if (
    fnName(fn) === "dispatchClaimCurrent" ||
    fnName(fn) === "canIssueRetryWake"
  )
    return retryResult(fn);
  const found: ts.Expression[] = [];
  walk(fn, (node) => {
    if (ts.isReturnStatement(node) && node.expression !== undefined)
      found.push(node.expression);
    else if (ts.isArrowFunction(node) && !ts.isBlock(node.body))
      found.push(node.body);
  });
  return found;
}

function squash(text: string): string {
  return text.replace(/\s+/g, "");
}

function conjunctsOf(expression: ts.Expression): ts.Expression[] {
  const at = unwrap(expression);
  if (
    ts.isBinaryExpression(at) &&
    at.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
  )
    return [...conjunctsOf(at.left), ...conjunctsOf(at.right)];
  return [at];
}

/** A definition: a variable, function or property named `name`. */
function definitionsNamed(
  source: ts.SourceFile,
  name: string,
): readonly ts.Node[] {
  const found: ts.Node[] = [];
  walk(source, (node) => {
    if (
      ts.isVariableDeclaration(node) &&
      nameText(node.name) === name &&
      node.initializer !== undefined
    )
      found.push(node.initializer);
    else if (
      ts.isFunctionDeclaration(node) &&
      node.name?.text === name &&
      node.body !== undefined
    )
      found.push(node.body);
    else if (ts.isPropertyAssignment(node) && nameText(node.name) === name)
      found.push(node.initializer);
  });
  return found;
}

function directBinding(
  source: ts.SourceFile,
  name: string,
  at: ts.Node,
): ts.Node | undefined {
  const candidates = nodes(source).filter(
    (node) =>
      (ts.isVariableDeclaration(node) ||
        ts.isFunctionDeclaration(node) ||
        ts.isParameter(node)) &&
      nameText(node.name) === name,
  );
  let scope = at;
  while (!ts.isSourceFile(scope)) {
    const match = candidates.find((node) =>
      ts.isVariableDeclaration(node)
        ? node.parent.parent.parent === scope
        : node.parent === scope,
    );
    if (match) return match;
    scope = scope.parent;
  }
  return undefined;
}

function checkRequirement(
  source: ts.SourceFile,
  requirement: Requirement,
): string | null {
  switch (requirement.kind) {
    case "calls": {
      const bodies = definitionsNamed(source, requirement.name);
      if (bodies.length === 0)
        return `definition not found: ${requirement.name}`;
      const gates: Gates = {
        names: new Set(requirement.contains),
        identifiers: false,
        applicable: new Set(),
      };
      return bodies.some((body) => containsGate(body, gates))
        ? null
        : `${requirement.name} does not call ${requirement.contains.join(" or ")}`;
    }
    case "derives": {
      const derived = expandGates(source, requirement.from, undefined);
      return derived.has(requirement.name)
        ? null
        : `${requirement.name} is not a gate: it can answer yes without ${requirement.from.join(" or ")}`;
    }
    case "conjuncts": {
      const fns = functionsNamed(source, requirement.fn);
      if (fns.length === 0) return `function not found: ${requirement.fn}`;
      const missing = new Set(requirement.calls.map(squash));
      for (const fn of fns)
        for (const returned of returnsWithin(fn))
          for (const part of conjunctsOf(returned))
            missing.delete(squash(part.getText()));
      return missing.size === 0
        ? null
        : `${requirement.fn} no longer requires ${[...missing].join(" and ")} in a returned && chain`;
    }
    case "veto-before":
      return checkVeto(source, requirement);
    default:
      return checkLink(source, requirement);
  }
}

function checkVeto(
  source: ts.SourceFile,
  requirement: Extract<Requirement, { kind: "veto-before" }>,
): string | null {
  const fns = functionsNamed(source, requirement.fn);
  if (fns.length === 0) return `function not found: ${requirement.fn}`;
  for (const fn of fns) {
    const parts = vetoParts(fn, requirement);
    if (parts === null) continue;
    const { call, veto } = parts;
    if (call.end > veto.getStart()) continue;
    let ordered = true;
    for (const name of requirement.before) {
      const sinks = callsInside(fn, name);
      if (
        sinks.length === 0 ||
        sinks.some((sink) => sink.getStart() < veto.end)
      )
        ordered = false;
    }
    if (ordered) return null;
  }
  return `${requirement.fn} does not veto ${requirement.call}(${requirement.args}) on ${requirement.veto} before ${requirement.before.join(" and ")}`;
}

function nodes(scope: ts.Node): ts.Node[] {
  const result: ts.Node[] = [];
  walk(scope, (node) => result.push(node));
  return result;
}

/** Importing a saved Retry must stop before installing any new observer. */
function refusesLostRetry(clause: ts.Node): boolean {
  const group = clause.parent;
  if (!ts.isParenthesizedExpression(group)) return false;
  const condition = group.parent;
  if (
    !ts.isBinaryExpression(condition) ||
    condition.operatorToken.kind !== ts.SyntaxKind.AmpersandAmpersandToken ||
    condition.right !== group ||
    condition.left.getText() !== "saved"
  )
    return false;
  const guard = condition.parent;
  const fn = nearestFn(guard);
  if (
    !ts.isIfStatement(guard) ||
    !fn ||
    fnName(fn) !== "beginDispatchWake" ||
    guard.parent !== fn.body ||
    !ts.isReturnStatement(guard.thenStatement) ||
    guard.thenStatement.expression?.kind !== ts.SyntaxKind.NullKeyword
  )
    return false;
  const installs = callsInside(fn, "publishDispatchWake");
  return (
    installs.length > 0 && installs.every((call) => call.getStart() > guard.end)
  );
}

function necessaryRefusal(node: ts.Node, fn: string): boolean {
  const negated = node.parent;
  if (
    !ts.isPrefixUnaryExpression(negated) ||
    negated.operator !== ts.SyntaxKind.ExclamationToken
  )
    return false;
  let clause: ts.Node = negated;
  while (
    ts.isBinaryExpression(clause.parent) &&
    clause.parent.operatorToken.kind === ts.SyntaxKind.BarBarToken
  )
    clause = clause.parent;
  if (fn === "beginDispatchWake") return refusesLostRetry(clause);
  if (!ts.isIfStatement(clause.parent) || clause.parent.expression !== clause)
    return false;
  return fn === "stageRelease"
    ? squash(clause.parent.thenStatement.getText()) === "retire();"
    : ts.isThrowStatement(clause.parent.thenStatement);
}

function checkLink(
  source: ts.SourceFile,
  requirement: Extract<
    Requirement,
    { kind: "has-key" | "spread-of" | "in-fn" }
  >,
): string | null {
  const parts = functionsNamed(source, requirement.fn).flatMap(nodes);
  if (requirement.kind === "in-fn") {
    const valid = parts.some(
      (node) =>
        ts.isCallExpression(node) &&
        squash(node.getText()) === squash(requirement.call) &&
        necessaryRefusal(node, requirement.fn),
    );
    return valid
      ? null
      : requirement.fn + " no longer calls " + requirement.call;
  }
  if (requirement.kind === "spread-of") {
    const valid = parts.some(
      (node) =>
        ts.isSpreadAssignment(node) &&
        squash(node.expression.getText()) === squash(requirement.text),
    );
    return valid
      ? null
      : requirement.fn + " no longer spreads " + requirement.text;
  }
  const valid = parts.some((node) => {
    if (
      !ts.isPropertyAssignment(node) &&
      !ts.isShorthandPropertyAssignment(node)
    )
      return false;
    const value = ts.isPropertyAssignment(node) ? node.initializer : node.name;
    return (
      nameText(node.name) === requirement.key &&
      requirement.value.test(value.getText())
    );
  });
  return valid ? null : requirement.fn + " does not carry " + requirement.key;
}

export function onlyThrough(
  source: ts.SourceFile,
  binding: string,
  key: string,
  hook: string,
) {
  const uses = nodes(source).filter(
    (node) =>
      ts.isIdentifier(node) &&
      node.text === binding &&
      !ts.isVariableDeclaration(node.parent),
  );
  if (uses.length !== 1) return false;
  const property = uses[0].parent;
  if (
    !ts.isPropertyAssignment(property) ||
    nameText(property.name) !== key ||
    property.initializer !== uses[0]
  )
    return false;
  const call = property.parent.parent;
  return ts.isCallExpression(call) && calleeName(call) === hook;
}

function directFrame(call: ts.CallExpression): boolean {
  const owner = nearestFn(call);
  if (!owner) return false;
  return nodes(owner).some(
    (node) =>
      ts.isVariableDeclaration(node) &&
      nameText(node.name) === "frame" &&
      node.end < call.pos &&
      nearestFn(node) === owner &&
      node.initializer !== undefined &&
      squash(node.initializer.getText()) ===
        "input.dispatchIsCurrent===undefined?input.frame:guardHostDispatch({...input.frame},input.dispatchIsCurrent)",
  );
}

function callsInside(fn: FnLike, name: string): ts.CallExpression[] {
  const found: ts.CallExpression[] = [];
  walk(fn, (node) => {
    if (ts.isCallExpression(node) && calleeName(node) === name)
      found.push(node);
  });
  return found;
}

/** The call and the early exit a `veto-before` requirement names, if `fn` holds both. */
function vetoParts(
  fn: FnLike,
  requirement: Extract<Requirement, { kind: "veto-before" }>,
): { readonly call: ts.CallExpression; readonly veto: ts.IfStatement } | null {
  if (!fn.body || !ts.isBlock(fn.body)) return null;
  const statement = fn.body.statements.find(
    (node) =>
      ts.isVariableStatement(node) &&
      squash(node.getText()) ===
        "constrequest=beforePublish?beforePublish(allocated):allocated;",
  );
  const call = callsInside(fn, requirement.call).find(
    (node) => statement && within(node, statement),
  );
  const veto = fn.body.statements.find(ts.isIfStatement);
  if (
    !call ||
    !veto ||
    squash(veto.expression.getText()) !== squash(requirement.veto) ||
    squash(veto.thenStatement.getText()) !== "returnnull;"
  )
    return null;
  return { call, veto };
}

/* ------------------------------------------------------------------ */
/* The scan                                                           */
/* ------------------------------------------------------------------ */

/**
 * Check one source against its registered sites, requirements and sink census.
 * `families` are every sink name that must be classified in this file.
 */
export function scanSource(input: {
  readonly file: string;
  readonly text: string;
  readonly sites: readonly Site[];
  readonly requirements?: readonly Requirement[];
  readonly families: readonly string[];
}): readonly Violation[] {
  const { file, sites, text } = input;
  const source = parse(text, file);
  const violations: Violation[] = [];
  const add = (message: string) => violations.push({ file, message });
  const matchedCalls = new Set<ts.CallExpression>();

  for (const site of sites) {
    const label = labelOf(site);
    const calls = matchingCalls(source, site);
    if (calls.length === 0) {
      add(`site not found: ${label}`);
      continue;
    }
    for (const call of calls) {
      matchedCalls.add(call);
      if (!satisfies(call, site, gatesOf(source, site, call)))
        add(`ungated: ${label}`);
      if (
        site.argFrom !== undefined &&
        !argumentsMention(call, site.argFrom.index, site.argFrom.pattern)
      )
        add(
          `${site.sink} in ${site.fn} does not pass a release from argument ${site.argFrom.index}`,
        );
    }
  }

  for (const family of input.families) {
    for (const call of callsOf(source, family)) {
      if (matchedCalls.has(call)) continue;
      add(
        `unclassified ${family} call in ${nearestNamed(call) ?? "<module>"} at line ${
          source.getLineAndCharacterOfPosition(call.getStart()).line + 1
        }`,
      );
    }
  }

  for (const requirement of input.requirements ?? []) {
    const problem = checkRequirement(source, requirement);
    if (problem !== null) add(problem);
  }
  return violations;
}

/* ------------------------------------------------------------------ */
/* Mutations                                                          */
/* ------------------------------------------------------------------ */

interface Edit {
  readonly start: number;
  readonly end: number;
  readonly with: string;
}

function apply(text: string, edits: readonly Edit[]): string {
  // Outermost edits only: an edit inside another goes with it.
  const outer = edits.filter(
    (edit) =>
      !edits.some(
        (other) =>
          other !== edit &&
          other.start <= edit.start &&
          other.end >= edit.end &&
          (other.start < edit.start || other.end > edit.end),
      ),
  );
  let result = text;
  for (const edit of [...outer].sort((a, b) => b.start - a.start))
    result = result.slice(0, edit.start) + edit.with + result.slice(edit.end);
  return result;
}

/**
 * The source with the site's gate removed from its function and the import
 * left alone: a gate call becomes `true`; a gate read as a value becomes
 * `undefined`; a gate key is renamed. A function that is still imported does
 * not satisfy the scan.
 */
export function bypass(text: string, file: string, site: Site): string {
  const source = parse(text, file);
  const names = expandGates(source, site.gates, undefined);
  const edits: Edit[] = [];
  const valueMode = site.form === "arg-value" || site.ordinary !== undefined;
  walk(source, (node) => {
    if (nearestNamed(node) !== site.fn) return;
    if (valueMode || site.form === "arg-key") {
      if (
        ts.isIdentifier(node) &&
        names.has(node.text) &&
        !ts.isParameter(node.parent)
      ) {
        const key =
          ts.isPropertyAssignment(node.parent) && node.parent.name === node;
        if (site.form === "arg-key" && !key) return;
        edits.push({
          start: node.getStart(),
          end: node.end,
          with: site.form === "arg-key" ? "ignored" : "undefined",
        });
      }
      return;
    }
    if (!ts.isCallExpression(node)) return;
    const name = calleeName(node);
    if (name === null || !names.has(name)) return;
    edits.push({ start: node.getStart(), end: node.end, with: "true" });
  });
  return apply(text, edits);
}

/**
 * The source with the first matching sink's guard condition made wrong:
 * `invert` negates it; `weaken` lets it through (`&& false` on an early exit,
 * `|| true` on a scoped branch). The gate is still called.
 */
export function mutateGuard(
  text: string,
  file: string,
  site: Site,
  how: "invert" | "weaken",
): string {
  const source = parse(text, file);
  for (const call of matchingCalls(source, site)) {
    const gates = gatesOf(source, site, call);
    const condition =
      site.form === "early"
        ? earlyGuard(call, gates, site.after)
        : scopedGuard(call, gates, site.after);
    if (condition === null) continue;
    const original = condition.getText();
    const weaken =
      site.form === "early" || no(condition, gates) ? "&& false" : "|| true";
    const replacement =
      how === "invert" ? `!(${original})` : `(${original}) ${weaken}`;
    return apply(text, [
      { start: condition.getStart(), end: condition.end, with: replacement },
    ]);
  }
  return text;
}

/** The source with one requirement broken, everything else intact. */
function moveAcceptance(
  source: ts.SourceFile,
  requirement: Extract<Requirement, { kind: "veto-before" }>,
): string {
  for (const fn of functionsNamed(source, requirement.fn)) {
    const parts = vetoParts(fn, requirement);
    if (!parts || !fn.body || !ts.isBlock(fn.body)) continue;
    const declaration = fn.body.statements.find((statement) =>
      within(parts.call, statement),
    );
    const write = callsInside(fn, "setItem").at(-1);
    if (!declaration || !write) continue;
    const end = write.parent.end;
    return apply(source.text, [
      { start: declaration.getStart(), end: parts.veto.end, with: "" },
      {
        start: end,
        end,
        with: declaration.getText() + "\n" + parts.veto.getText(),
      },
    ]);
  }
  return source.text;
}
export function breakRequirement(
  text: string,
  file: string,
  requirement: Requirement,
): string {
  const source = parse(text, file);
  const edits: Edit[] = [];
  switch (requirement.kind) {
    case "calls":
    case "derives": {
      const names =
        requirement.kind === "calls"
          ? new Set(requirement.contains)
          : new Set(requirement.from);
      const bodies = definitionsNamed(source, requirement.name);
      for (const body of bodies)
        walk(body, (node) => {
          if (!ts.isCallExpression(node)) return;
          const name = calleeName(node);
          if (name !== null && names.has(name))
            edits.push({
              start: node.getStart(),
              end: node.end,
              with: "true",
            });
        });
      break;
    }
    case "conjuncts": {
      for (const part of functionsNamed(source, requirement.fn)
        .flatMap(returnsWithin)
        .flatMap(conjunctsOf))
        if (requirement.calls.map(squash).includes(squash(part.getText())))
          edits.push({
            start: part.getStart(),
            end: part.end,
            with: "true",
          });
      break;
    }
    case "has-key": {
      for (const fn of functionsNamed(source, requirement.fn))
        walk(fn, (node) => {
          if (
            (ts.isPropertyAssignment(node) ||
              ts.isShorthandPropertyAssignment(node)) &&
            nameText(node.name) === requirement.key
          )
            edits.push({
              start: node.name.getStart(),
              end: node.name.end,
              with: "renamed",
            });
        });
      break;
    }
    case "spread-of": {
      for (const fn of functionsNamed(source, requirement.fn))
        walk(fn, (node) => {
          if (
            ts.isSpreadAssignment(node) &&
            squash(node.expression.getText()) === squash(requirement.text)
          )
            edits.push({
              start: node.expression.getStart(),
              end: node.expression.end,
              with: "{}",
            });
        });
      break;
    }
    case "in-fn": {
      for (const fn of functionsNamed(source, requirement.fn))
        walk(fn, (node) => {
          if (
            ts.isCallExpression(node) &&
            squash(node.getText()) === squash(requirement.call)
          )
            edits.push({
              start: node.getStart(),
              end: node.end,
              with: "true",
            });
        });
      break;
    }
    case "veto-before":
      return moveAcceptance(source, requirement);
  }
  return apply(text, edits);
}

/** Is `name` still imported by this source? A bypass keeps its import. */
export function importsName(text: string, file: string, name: string): boolean {
  let found = false;
  walk(parse(text, file), (node) => {
    if (ts.isImportSpecifier(node) && node.name.text === name) found = true;
  });
  return found;
}

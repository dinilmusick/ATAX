import * as acorn from 'acorn';

export const MAX_SCRIPT_LINES = 200;

export interface ScriptConstraintCheck {
  valid: boolean;
  lineCount: number;
  maxLines: number;
  error: string | null;
}

export interface ScriptExecutionOptions {
  timeoutMs?: number;
  maxSteps?: number;
  maxCallDepth?: number;
  context?: Record<string, unknown>;
}

export interface ScriptExecutionResult {
  ok: boolean;
  output: string | null;
  value?: unknown;
  logs: string[];
  error: string | null;
  durationMs: number;
}

interface AstNode {
  type: string;
  [key: string]: unknown;
}

const BANNED_PROPERTIES = new Set(['__proto__', 'constructor', 'prototype']);

export function countScriptLines(code: string): number {
  if (!code) return 0;
  return code.split(/\r\n|\r|\n/).length;
}

function findDisallowedImportInAst(root: AstNode): string | null {
  const visited = new Set<unknown>();

  function visit(node: unknown): string | null {
    if (!node || typeof node !== 'object') return null;
    if (visited.has(node)) return null;
    visited.add(node);

    if (Array.isArray(node)) {
      for (const item of node) {
        const hit = visit(item);
        if (hit) return hit;
      }
      return null;
    }

    const ast = node as AstNode;
    switch (ast.type) {
      case 'ImportDeclaration':
      case 'ImportExpression':
        return 'External imports are not allowed in the inbuilt JS sandbox (max 200 lines, standalone scripts only). Use GitHub Actions, Cloud Shell, or Railway capabilities for library execution.';
      case 'ExportNamedDeclaration':
      case 'ExportDefaultDeclaration':
      case 'ExportAllDeclaration':
        return 'Module exports are not supported in standalone inbuilt JS sandbox scripts.';
      case 'CallExpression': {
        const callee = ast.callee as AstNode | undefined;
        if (callee?.type === 'Identifier' && callee.name === 'require') {
          return 'External library require() calls are not allowed in the inbuilt JS sandbox. Use external execution capabilities for library-dependent scripts.';
        }
        if (
          callee?.type === 'MemberExpression' &&
          !callee.computed &&
          (callee.property as AstNode | undefined)?.type === 'Identifier' &&
          (callee.property as AstNode).name === 'require'
        ) {
          return 'External library require() calls are not allowed in the inbuilt JS sandbox. Use external execution capabilities for library-dependent scripts.';
        }
        break;
      }
      default:
        break;
    }

    for (const [k, v] of Object.entries(ast)) {
      if (k === 'loc' || k === 'start' || k === 'end' || k === 'type') continue;
      if (v && typeof v === 'object') {
        const hit = visit(v);
        if (hit) return hit;
      }
    }
    return null;
  }

  return visit(root);
}

export function validateScriptConstraints(code: string): ScriptConstraintCheck {
  const source = typeof code === 'string' ? code : '';
  const lineCount = countScriptLines(source);
  if (lineCount > MAX_SCRIPT_LINES) {
    return {
      valid: false,
      lineCount,
      maxLines: MAX_SCRIPT_LINES,
      error: `Script exceeds ${MAX_SCRIPT_LINES}-line limit (${lineCount}/${MAX_SCRIPT_LINES} lines). Heavy scripts belong in external execution capabilities (Cloud Shell, Railway, GitHub Actions).`,
    };
  }

  if (!source.trim()) {
    return { valid: true, lineCount, maxLines: MAX_SCRIPT_LINES, error: null };
  }

  try {
    const ast = acorn.parse(source, {
      ecmaVersion: 2022,
      sourceType: 'script',
      allowReturnOutsideFunction: true,
      allowAwaitOutsideFunction: true,
    }) as unknown as AstNode;
    const importError = findDisallowedImportInAst(ast);
    if (importError) {
      return { valid: false, lineCount, maxLines: MAX_SCRIPT_LINES, error: importError };
    }
    return { valid: true, lineCount, maxLines: MAX_SCRIPT_LINES, error: null };
  } catch (err) {
    try {
      const moduleAst = acorn.parse(source, {
        ecmaVersion: 2022,
        sourceType: 'module',
      }) as unknown as AstNode;
      const importError = findDisallowedImportInAst(moduleAst);
      if (importError) {
        return { valid: false, lineCount, maxLines: MAX_SCRIPT_LINES, error: importError };
      }
    } catch {
      // Fall through to report standard syntax error below
    }
    const message = err instanceof Error ? err.message : String(err);
    if (message.includes('sourceType: module')) {
      return {
        valid: false,
        lineCount,
        maxLines: MAX_SCRIPT_LINES,
        error:
          'External imports and module exports are not allowed in the inbuilt JS sandbox (max 200 lines, standalone scripts only).',
      };
    }
    return {
      valid: false,
      lineCount,
      maxLines: MAX_SCRIPT_LINES,
      error: `SyntaxError: ${message}`,
    };
  }
}

class ReturnSignal {
  readonly value: unknown;
  constructor(value: unknown) {
    this.value = value;
  }
}

class BreakSignal {
  readonly label: string | null;
  constructor(label: string | null = null) {
    this.label = label;
  }
}

class ContinueSignal {
  readonly label: string | null;
  constructor(label: string | null = null) {
    this.label = label;
  }
}

class SandboxThrow {
  readonly value: unknown;
  constructor(value: unknown) {
    this.value = value;
  }
}

class AwaitSuspendSignal {
  readonly promise: Promise<unknown>;
  readonly slotId: number;
  constructor(promise: Promise<unknown>, slotId: number) {
    this.promise = promise;
    this.slotId = slotId;
  }
}

interface AsyncReplayState {
  nextSlot: number;
  resolved: Map<number, { ok: boolean; value: unknown }>;
}

interface BindingSlot {
  value: unknown;
  kind: 'var' | 'let' | 'const';
}

class ScopeEnv {
  readonly bindings = new Map<string, BindingSlot>();
  readonly parent: ScopeEnv | null;
  readonly isFunctionScope: boolean;

  constructor(parent: ScopeEnv | null, isFunctionScope = false) {
    this.parent = parent;
    this.isFunctionScope = isFunctionScope;
  }

  getFunctionScope(): ScopeEnv {
    let curr: ScopeEnv | null = this;
    while (curr && !curr.isFunctionScope) {
      curr = curr.parent;
    }
    return curr || this;
  }

  declare(name: string, value: unknown, kind: 'var' | 'let' | 'const'): void {
    const targetEnv = kind === 'var' ? this.getFunctionScope() : this;
    targetEnv.bindings.set(name, { value, kind });
  }

  resolve(name: string): ScopeEnv | null {
    let curr: ScopeEnv | null = this;
    while (curr) {
      if (curr.bindings.has(name)) return curr;
      curr = curr.parent;
    }
    return null;
  }

  get(name: string): unknown {
    const owner = this.resolve(name);
    if (!owner) {
      throw new ReferenceError(`${name} is not defined`);
    }
    return owner.bindings.get(name)?.value;
  }

  set(name: string, value: unknown): unknown {
    const owner = this.resolve(name);
    if (!owner) {
      throw new ReferenceError(`${name} is not defined`);
    }
    const slot = owner.bindings.get(name)!;
    if (slot.kind === 'const') {
      throw new TypeError(`Assignment to constant variable '${name}'`);
    }
    slot.value = value;
    return value;
  }
}

export function formatScriptValue(val: unknown): string {
  if (val === undefined) return 'undefined';
  if (val === null) return 'null';
  if (typeof val === 'string') return val;
  if (typeof val === 'number' || typeof val === 'boolean' || typeof val === 'bigint') {
    return String(val);
  }
  if (typeof val === 'function') {
    return `[Function ${val.name || 'anonymous'}]`;
  }
  if (val instanceof Error) {
    return `${val.name}: ${val.message}`;
  }
  try {
    const seen = new WeakSet<object>();
    const serialized = JSON.stringify(val, (_k, v) => {
      if (typeof v === 'object' && v !== null) {
        if (seen.has(v)) return '[Circular]';
        seen.add(v);
      }
      if (typeof v === 'bigint') return v.toString();
      if (typeof v === 'function') return '[Function]';
      return v;
    });
    return serialized ?? String(val);
  } catch {
    return String(val);
  }
}

function assertSafeProperty(prop: unknown): string | number | symbol {
  const key = String(prop);
  if (BANNED_PROPERTIES.has(key)) {
    throw new Error(`Access to restricted property '${key}' is blocked in sandbox`);
  }
  return typeof prop === 'symbol' || typeof prop === 'number' ? prop : key;
}

function executeSandboxedScriptInternal(
  code: string,
  options: ScriptExecutionOptions = {},
  asyncState?: AsyncReplayState
): ScriptExecutionResult | { suspended: AwaitSuspendSignal } {
  const start = Date.now();
  const timeoutMs = options.timeoutMs ?? 250;
  const maxSteps = options.maxSteps ?? 20_000;
  const maxCallDepth = options.maxCallDepth ?? 64;
  const logs: string[] = [];

  const constraint = validateScriptConstraints(code);
  if (!constraint.valid) {
    return {
      ok: false,
      output: null,
      logs: [],
      error: constraint.error,
      durationMs: Date.now() - start,
    };
  }

  if (!code || !code.trim()) {
    return {
      ok: true,
      output: 'undefined',
      value: undefined,
      logs: [],
      error: null,
      durationMs: Date.now() - start,
    };
  }

  let ast: AstNode;
  try {
    ast = acorn.parse(code, {
      ecmaVersion: 2022,
      sourceType: 'script',
      allowReturnOutsideFunction: true,
      allowAwaitOutsideFunction: true,
    }) as unknown as AstNode;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      output: null,
      logs: [],
      error: `SyntaxError: ${message}`,
      durationMs: Date.now() - start,
    };
  }

  let steps = 0;
  let callDepth = 0;

  function tick(): void {
    steps += 1;
    if (steps > maxSteps) {
      throw new Error(`Execution step limit exceeded (${maxSteps} steps)`);
    }
    if ((steps & 127) === 0 && Date.now() - start > timeoutMs) {
      throw new Error(`Script execution timed out (${timeoutMs}ms limit)`);
    }
  }

  function pushLog(prefix: string, args: unknown[]): void {
    if (logs.length >= 100) return;
    const line = args.map((arg) => formatScriptValue(arg)).join(' ');
    logs.push(prefix ? `${prefix} ${line}` : line);
  }

  const rootEnv = new ScopeEnv(null, true);
  const safeBuiltins: Array<[string, unknown]> = [
    ['undefined', undefined],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['Math', Math],
    ['JSON', JSON],
    ['Number', Number],
    ['String', String],
    ['Boolean', Boolean],
    ['Array', Array],
    ['Object', Object],
    ['Date', Date],
    ['RegExp', RegExp],
    ['Map', Map],
    ['Set', Set],
    ['Error', Error],
    ['TypeError', TypeError],
    ['RangeError', RangeError],
    ['URLSearchParams', URLSearchParams],
    ['parseInt', Number.parseInt],
    ['parseFloat', Number.parseFloat],
    ['isNaN', Number.isNaN],
    ['isFinite', Number.isFinite],
    ['encodeURIComponent', encodeURIComponent],
    ['decodeURIComponent', decodeURIComponent],
    [
      'console',
      Object.freeze({
        log: (...args: unknown[]) => pushLog('', args),
        info: (...args: unknown[]) => pushLog('[info]', args),
        warn: (...args: unknown[]) => pushLog('[warn]', args),
        error: (...args: unknown[]) => pushLog('[error]', args),
      }),
    ],
  ];

  for (const [key, val] of safeBuiltins) {
    rootEnv.declare(key, val, 'const');
  }

  if (options.context && typeof options.context === 'object') {
    for (const [k, v] of Object.entries(options.context)) {
      if (!BANNED_PROPERTIES.has(k)) {
        rootEnv.declare(k, v, 'const');
      }
    }
  }

  function bindPattern(
    pattern: AstNode,
    value: unknown,
    env: ScopeEnv,
    kind: 'var' | 'let' | 'const' | null
  ): void {
    const assignName = (name: string, val: unknown) => {
      if (kind) {
        env.declare(name, val, kind);
      } else {
        env.set(name, val);
      }
    };

    switch (pattern.type) {
      case 'Identifier': {
        assignName(String(pattern.name), value);
        return;
      }
      case 'AssignmentPattern': {
        const resolved = value === undefined ? evalExpr(pattern.right as AstNode, env, undefined) : value;
        bindPattern(pattern.left as AstNode, resolved, env, kind);
        return;
      }
      case 'ArrayPattern': {
        const arr = Array.isArray(value) ? value : Array.from((value as Iterable<unknown>) || []);
        const elements = (pattern.elements as Array<AstNode | null>) || [];
        for (let i = 0; i < elements.length; i += 1) {
          const el = elements[i];
          if (!el) continue;
          if (el.type === 'RestElement') {
            bindPattern(el.argument as AstNode, arr.slice(i), env, kind);
            break;
          }
          bindPattern(el, arr[i], env, kind);
        }
        return;
      }
      case 'ObjectPattern': {
        const obj = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
        const props = (pattern.properties as AstNode[]) || [];
        const usedKeys = new Set<string>();
        for (const prop of props) {
          if (prop.type === 'RestElement') {
            const rest: Record<string, unknown> = {};
            for (const [k, v] of Object.entries(obj)) {
              if (!usedKeys.has(k) && !BANNED_PROPERTIES.has(k)) {
                rest[k] = v;
              }
            }
            bindPattern(prop.argument as AstNode, rest, env, kind);
            continue;
          }
          const keyNode = prop.key as AstNode;
          const propKey = prop.computed
            ? String(assertSafeProperty(evalExpr(keyNode, env, undefined)))
            : String(
                assertSafeProperty(keyNode.type === 'Identifier' ? keyNode.name : keyNode.value)
              );
          usedKeys.add(propKey);
          const propVal = Object.prototype.hasOwnProperty.call(obj, propKey) ? obj[propKey] : undefined;
          bindPattern(prop.value as AstNode, propVal, env, kind);
        }
        return;
      }
      default:
        throw new Error(`Unsupported binding pattern: ${pattern.type}`);
    }
  }

  function createCallable(fnNode: AstNode, closureEnv: ScopeEnv): (...args: unknown[]) => unknown {
    const isArrow = fnNode.type === 'ArrowFunctionExpression';
    const params = (fnNode.params as AstNode[]) || [];
    const body = fnNode.body as AstNode;
    const idNode = fnNode.id as AstNode | null;
    const fnName = idNode && typeof idNode.name === 'string' ? idNode.name : '';

    const callable = function (this: unknown, ...args: unknown[]): unknown {
      callDepth += 1;
      if (callDepth > maxCallDepth) {
        callDepth -= 1;
        throw new RangeError(`Maximum call stack depth exceeded (${maxCallDepth})`);
      }
      try {
        const callEnv = new ScopeEnv(closureEnv, true);
        if (fnName && fnNode.type === 'FunctionExpression') {
          callEnv.declare(fnName, callable, 'const');
        }
        for (let i = 0; i < params.length; i += 1) {
          const p = params[i];
          if (p.type === 'RestElement') {
            bindPattern(p.argument as AstNode, args.slice(i), callEnv, 'let');
            break;
          }
          bindPattern(p, args[i], callEnv, 'let');
        }
        const thisVal = isArrow ? undefined : this;

        if (fnNode.expression) {
          return evalExpr(body, callEnv, thisVal);
        }
        try {
          hoistDeclarations(body, callEnv);
          evalStatements((body.body as AstNode[]) || [], callEnv, thisVal);
          return undefined;
        } catch (sig) {
          if (sig instanceof ReturnSignal) {
            return sig.value;
          }
          throw sig;
        }
      } finally {
        callDepth -= 1;
      }
    };

    return callable;
  }

  function hoistDeclarations(blockNode: AstNode, env: ScopeEnv): void {
    const body = (blockNode.body as AstNode[]) || [];
    for (const stmt of body) {
      if (stmt.type === 'FunctionDeclaration' && stmt.id) {
        const fnName = String((stmt.id as AstNode).name);
        env.declare(fnName, createCallable(stmt, env), 'var');
      } else if (stmt.type === 'VariableDeclaration' && stmt.kind === 'var') {
        const declarations = (stmt.declarations as AstNode[]) || [];
        for (const decl of declarations) {
          bindPattern(decl.id as AstNode, undefined, env, 'var');
        }
      }
    }
  }

  function resolveMemberKey(memberNode: AstNode, env: ScopeEnv, thisVal: unknown): string | number | symbol {
    const propNode = memberNode.property as AstNode;
    if (memberNode.computed) {
      return assertSafeProperty(evalExpr(propNode, env, thisVal));
    }
    return assertSafeProperty(propNode.name);
  }

  function evalMember(memberNode: AstNode, env: ScopeEnv, thisVal: unknown): {
    target: unknown;
    key: string | number | symbol;
    value: unknown;
  } {
    const obj = evalExpr(memberNode.object as AstNode, env, thisVal);
    if (memberNode.optional && (obj === null || obj === undefined)) {
      return { target: obj, key: '', value: undefined };
    }
    if (obj === null || obj === undefined) {
      throw new TypeError(`Cannot read properties of ${String(obj)}`);
    }
    const key = resolveMemberKey(memberNode, env, thisVal);
    const value = (obj as Record<string | number | symbol, unknown>)[key];
    return { target: obj, key, value };
  }

  function evalExpr(node: AstNode, env: ScopeEnv, thisVal: unknown): unknown {
    tick();
    switch (node.type) {
      case 'Literal':
        return node.value;
      case 'Identifier':
        return env.get(String(node.name));
      case 'ThisExpression':
        return thisVal;
      case 'TemplateLiteral': {
        const quasis = (node.quasis as AstNode[]) || [];
        const expressions = (node.expressions as AstNode[]) || [];
        let out = '';
        for (let i = 0; i < quasis.length; i += 1) {
          const rawVal = ((quasis[i].value as { cooked?: string; raw?: string })?.cooked ?? '');
          out += rawVal;
          if (i < expressions.length) {
            out += String(evalExpr(expressions[i], env, thisVal));
          }
        }
        return out;
      }
      case 'ArrayExpression': {
        const out: unknown[] = [];
        const elements = (node.elements as Array<AstNode | null>) || [];
        for (const el of elements) {
          if (!el) {
            out.push(undefined);
          } else if (el.type === 'SpreadElement') {
            const iter = evalExpr(el.argument as AstNode, env, thisVal) as Iterable<unknown>;
            out.push(...iter);
          } else {
            out.push(evalExpr(el, env, thisVal));
          }
        }
        return out;
      }
      case 'ObjectExpression': {
        const out: Record<string, unknown> = {};
        const props = (node.properties as AstNode[]) || [];
        for (const prop of props) {
          if (prop.type === 'SpreadElement') {
            const src = evalExpr(prop.argument as AstNode, env, thisVal);
            if (src && typeof src === 'object') {
              for (const [k, v] of Object.entries(src)) {
                if (!BANNED_PROPERTIES.has(k)) {
                  out[k] = v;
                }
              }
            }
            continue;
          }
          const keyNode = prop.key as AstNode;
          const key = prop.computed
            ? String(assertSafeProperty(evalExpr(keyNode, env, thisVal)))
            : String(
                assertSafeProperty(keyNode.type === 'Identifier' ? keyNode.name : keyNode.value)
              );
          out[key] = evalExpr(prop.value as AstNode, env, thisVal);
        }
        return out;
      }
      case 'FunctionExpression':
      case 'ArrowFunctionExpression':
        return createCallable(node, env);
      case 'SequenceExpression': {
        let last: unknown = undefined;
        for (const ex of (node.expressions as AstNode[]) || []) {
          last = evalExpr(ex, env, thisVal);
        }
        return last;
      }
      case 'UnaryExpression': {
        const op = String(node.operator);
        if (op === 'typeof') {
          const arg = node.argument as AstNode;
          if (arg.type === 'Identifier' && !env.resolve(String(arg.name))) {
            return 'undefined';
          }
          return typeof evalExpr(arg, env, thisVal);
        }
        if (op === 'delete') {
          const arg = node.argument as AstNode;
          if (arg.type === 'MemberExpression') {
            const { target, key } = evalMember(arg, env, thisVal);
            if (target && (typeof target === 'object' || typeof target === 'function')) {
              return delete (target as Record<string | number | symbol, unknown>)[key];
            }
            return true;
          }
          return false;
        }
        const val = evalExpr(node.argument as AstNode, env, thisVal);
        switch (op) {
          case '-':
            return -(val as number);
          case '+':
            return +(val as number);
          case '!':
            return !val;
          case '~':
            return ~(val as number);
          case 'void':
            return undefined;
          default:
            throw new Error(`Unsupported unary operator: ${op}`);
        }
      }
      case 'UpdateExpression': {
        const arg = node.argument as AstNode;
        const delta = node.operator === '++' ? 1 : -1;
        const prefix = Boolean(node.prefix);
        if (arg.type === 'Identifier') {
          const curr = Number(env.get(String(arg.name)));
          const next = curr + delta;
          env.set(String(arg.name), next);
          return prefix ? next : curr;
        }
        if (arg.type === 'MemberExpression') {
          const { target, key, value } = evalMember(arg, env, thisVal);
          const curr = Number(value);
          const next = curr + delta;
          (target as Record<string | number | symbol, unknown>)[key] = next;
          return prefix ? next : curr;
        }
        throw new Error('Invalid left-hand side expression in update');
      }
      case 'BinaryExpression': {
        const left = evalExpr(node.left as AstNode, env, thisVal);
        const right = evalExpr(node.right as AstNode, env, thisVal);
        switch (node.operator) {
          case '+':
            return (left as number) + (right as number);
          case '-':
            return (left as number) - (right as number);
          case '*':
            return (left as number) * (right as number);
          case '/':
            return (left as number) / (right as number);
          case '%':
            return (left as number) % (right as number);
          case '**':
            return (left as number) ** (right as number);
          case '==':
            // eslint-disable-next-line eqeqeq
            return left == right;
          case '!=':
            // eslint-disable-next-line eqeqeq
            return left != right;
          case '===':
            return left === right;
          case '!==':
            return left !== right;
          case '<':
            return (left as number) < (right as number);
          case '<=':
            return (left as number) <= (right as number);
          case '>':
            return (left as number) > (right as number);
          case '>=':
            return (left as number) >= (right as number);
          case '<<':
            return (left as number) << (right as number);
          case '>>':
            return (left as number) >> (right as number);
          case '>>>':
            return (left as number) >>> (right as number);
          case '&':
            return (left as number) & (right as number);
          case '|':
            return (left as number) | (right as number);
          case '^':
            return (left as number) ^ (right as number);
          case 'in':
            return (left as string) in (right as Record<string, unknown>);
          case 'instanceof':
            return typeof right === 'function' ? left instanceof (right as new () => unknown) : false;
          default:
            throw new Error(`Unsupported binary operator: ${String(node.operator)}`);
        }
      }
      case 'LogicalExpression': {
        const left = evalExpr(node.left as AstNode, env, thisVal);
        if (node.operator === '&&') {
          return left ? evalExpr(node.right as AstNode, env, thisVal) : left;
        }
        if (node.operator === '||') {
          return left ? left : evalExpr(node.right as AstNode, env, thisVal);
        }
        if (node.operator === '??') {
          return left !== null && left !== undefined
            ? left
            : evalExpr(node.right as AstNode, env, thisVal);
        }
        throw new Error(`Unsupported logical operator: ${String(node.operator)}`);
      }
      case 'ConditionalExpression':
        return evalExpr(node.test as AstNode, env, thisVal)
          ? evalExpr(node.consequent as AstNode, env, thisVal)
          : evalExpr(node.alternate as AstNode, env, thisVal);
      case 'AssignmentExpression': {
        const op = String(node.operator);
        const leftNode = node.left as AstNode;
        const computeNext = (curr: unknown): unknown => {
          if (op === '=') return evalExpr(node.right as AstNode, env, thisVal);
          if (op === '&&=') return curr ? evalExpr(node.right as AstNode, env, thisVal) : curr;
          if (op === '||=') return curr ? curr : evalExpr(node.right as AstNode, env, thisVal);
          if (op === '??=') {
            return curr !== null && curr !== undefined
              ? curr
              : evalExpr(node.right as AstNode, env, thisVal);
          }
          const rhs = evalExpr(node.right as AstNode, env, thisVal);
          switch (op) {
            case '+=':
              return (curr as number) + (rhs as number);
            case '-=':
              return (curr as number) - (rhs as number);
            case '*=':
              return (curr as number) * (rhs as number);
            case '/=':
              return (curr as number) / (rhs as number);
            case '%=':
              return (curr as number) % (rhs as number);
            case '**=':
              return (curr as number) ** (rhs as number);
            default:
              throw new Error(`Unsupported assignment operator: ${op}`);
          }
        };

        if (leftNode.type === 'Identifier') {
          const name = String(leftNode.name);
          const next =
            op === '='
              ? evalExpr(node.right as AstNode, env, thisVal)
              : computeNext(env.get(name));
          return env.set(name, next);
        }
        if (leftNode.type === 'MemberExpression') {
          const { target, key, value } = evalMember(leftNode, env, thisVal);
          if (!target || (typeof target !== 'object' && typeof target !== 'function')) {
            throw new TypeError('Cannot assign property on non-object');
          }
          const next = computeNext(value);
          (target as Record<string | number | symbol, unknown>)[key] = next;
          return next;
        }
        const rhsVal = evalExpr(node.right as AstNode, env, thisVal);
        bindPattern(leftNode, rhsVal, env, null);
        return rhsVal;
      }
      case 'ChainExpression':
        return evalExpr(node.expression as AstNode, env, thisVal);
      case 'MemberExpression':
        return evalMember(node, env, thisVal).value;
      case 'CallExpression': {
        const calleeNode = node.callee as AstNode;
        let callThis: unknown = undefined;
        let fn: unknown;
        if (calleeNode.type === 'MemberExpression') {
          const member = evalMember(calleeNode, env, thisVal);
          callThis = member.target;
          fn = member.value;
        } else {
          fn = evalExpr(calleeNode, env, thisVal);
        }
        if (node.optional && (fn === null || fn === undefined)) {
          return undefined;
        }
        if (typeof fn !== 'function') {
          throw new TypeError(`${formatScriptValue(fn)} is not a function`);
        }
        const callArgs: unknown[] = [];
        for (const arg of (node.arguments as AstNode[]) || []) {
          if (arg.type === 'SpreadElement') {
            const iter = evalExpr(arg.argument as AstNode, env, thisVal) as Iterable<unknown>;
            callArgs.push(...iter);
          } else {
            callArgs.push(evalExpr(arg, env, thisVal));
          }
        }
        return (fn as (...a: unknown[]) => unknown).apply(callThis, callArgs);
      }
      case 'NewExpression': {
        const ctor = evalExpr(node.callee as AstNode, env, thisVal);
        if (typeof ctor !== 'function') {
          throw new TypeError(`${formatScriptValue(ctor)} is not a constructor`);
        }
        const callArgs: unknown[] = [];
        for (const arg of (node.arguments as AstNode[]) || []) {
          if (arg.type === 'SpreadElement') {
            const iter = evalExpr(arg.argument as AstNode, env, thisVal) as Iterable<unknown>;
            callArgs.push(...iter);
          } else {
            callArgs.push(evalExpr(arg, env, thisVal));
          }
        }
        return Reflect.construct(ctor as new (...a: unknown[]) => unknown, callArgs);
      }
      case 'AwaitExpression': {
        if (!asyncState) {
          return evalExpr(node.argument as AstNode, env, thisVal);
        }
        const slotId = asyncState.nextSlot++;
        if (asyncState.resolved.has(slotId)) {
          const entry = asyncState.resolved.get(slotId)!;
          if (entry.ok) return entry.value;
          throw new SandboxThrow(entry.value);
        }
        const awaited = evalExpr(node.argument as AstNode, env, thisVal);
        if (
          awaited &&
          (typeof awaited === 'object' || typeof awaited === 'function') &&
          typeof (awaited as PromiseLike<unknown>).then === 'function'
        ) {
          throw new AwaitSuspendSignal(Promise.resolve(awaited), slotId);
        }
        asyncState.resolved.set(slotId, { ok: true, value: awaited });
        return awaited;
      }
      default:
        throw new Error(`Unsupported script expression: ${node.type}`);
    }
  }

  function evalStatements(
    stmts: AstNode[],
    env: ScopeEnv,
    thisVal: unknown
  ): unknown {
    let lastValue: unknown = undefined;
    for (const stmt of stmts) {
      const res = evalStatement(stmt, env, thisVal);
      if (res !== undefined) {
        lastValue = res;
      }
    }
    return lastValue;
  }

  function evalStatement(node: AstNode, env: ScopeEnv, thisVal: unknown, label?: string): unknown {
    tick();
    switch (node.type) {
      case 'EmptyStatement':
      case 'FunctionDeclaration':
        return undefined;
      case 'ExpressionStatement':
        return evalExpr(node.expression as AstNode, env, thisVal);
      case 'BlockStatement': {
        const blockEnv = new ScopeEnv(env, false);
        return evalStatements((node.body as AstNode[]) || [], blockEnv, thisVal);
      }
      case 'LabeledStatement': {
        const lbl = String((node.label as AstNode).name);
        try {
          return evalStatement(node.body as AstNode, env, thisVal, lbl);
        } catch (sig) {
          if (sig instanceof BreakSignal && sig.label === lbl) {
            return undefined;
          }
          throw sig;
        }
      }
      case 'VariableDeclaration': {
        const kind = node.kind as 'var' | 'let' | 'const';
        const declarations = (node.declarations as AstNode[]) || [];
        for (const decl of declarations) {
          const val = decl.init ? evalExpr(decl.init as AstNode, env, thisVal) : undefined;
          bindPattern(decl.id as AstNode, val, env, kind);
        }
        return undefined;
      }
      case 'ReturnStatement': {
        const val = node.argument ? evalExpr(node.argument as AstNode, env, thisVal) : undefined;
        throw new ReturnSignal(val);
      }
      case 'BreakStatement': {
        const lbl = node.label ? String((node.label as AstNode).name) : null;
        throw new BreakSignal(lbl);
      }
      case 'ContinueStatement': {
        const lbl = node.label ? String((node.label as AstNode).name) : null;
        throw new ContinueSignal(lbl);
      }
      case 'ThrowStatement':
        throw new SandboxThrow(evalExpr(node.argument as AstNode, env, thisVal));
      case 'TryStatement': {
        try {
          return evalStatement(node.block as AstNode, env, thisVal);
        } catch (err) {
          if (
            err instanceof ReturnSignal ||
            err instanceof BreakSignal ||
            err instanceof ContinueSignal ||
            err instanceof AwaitSuspendSignal
          ) {
            throw err;
          }
          const handler = node.handler as AstNode | null;
          if (handler) {
            const catchEnv = new ScopeEnv(env, false);
            const thrownVal = err instanceof SandboxThrow ? err.value : err;
            if (handler.param) {
              bindPattern(handler.param as AstNode, thrownVal, catchEnv, 'let');
            }
            return evalStatements(((handler.body as AstNode).body as AstNode[]) || [], catchEnv, thisVal);
          }
          throw err;
        } finally {
          if (node.finalizer) {
            evalStatement(node.finalizer as AstNode, env, thisVal);
          }
        }
      }
      case 'IfStatement': {
        if (evalExpr(node.test as AstNode, env, thisVal)) {
          return evalStatement(node.consequent as AstNode, env, thisVal);
        }
        if (node.alternate) {
          return evalStatement(node.alternate as AstNode, env, thisVal);
        }
        return undefined;
      }
      case 'SwitchStatement': {
        const disc = evalExpr(node.discriminant as AstNode, env, thisVal);
        const switchEnv = new ScopeEnv(env, false);
        const cases = (node.cases as AstNode[]) || [];
        let matched = false;
        let lastVal: unknown = undefined;
        try {
          for (const c of cases) {
            if (!matched) {
              if (!c.test) {
                matched = true;
              } else if (evalExpr(c.test as AstNode, switchEnv, thisVal) === disc) {
                matched = true;
              }
            }
            if (matched) {
              const res = evalStatements((c.consequent as AstNode[]) || [], switchEnv, thisVal);
              if (res !== undefined) lastVal = res;
            }
          }
        } catch (sig) {
          if (sig instanceof BreakSignal && !sig.label) {
            return lastVal;
          }
          throw sig;
        }
        return lastVal;
      }
      case 'WhileStatement': {
        let lastVal: unknown = undefined;
        while (evalExpr(node.test as AstNode, env, thisVal)) {
          tick();
          try {
            lastVal = evalStatement(node.body as AstNode, env, thisVal);
          } catch (sig) {
            if (sig instanceof BreakSignal && (!sig.label || sig.label === label)) break;
            if (sig instanceof ContinueSignal && (!sig.label || sig.label === label)) continue;
            throw sig;
          }
        }
        return lastVal;
      }
      case 'DoWhileStatement': {
        let lastVal: unknown = undefined;
        do {
          tick();
          try {
            lastVal = evalStatement(node.body as AstNode, env, thisVal);
          } catch (sig) {
            if (sig instanceof BreakSignal && (!sig.label || sig.label === label)) break;
            if (sig instanceof ContinueSignal && (!sig.label || sig.label === label)) continue;
            throw sig;
          }
        } while (evalExpr(node.test as AstNode, env, thisVal));
        return lastVal;
      }
      case 'ForStatement': {
        const loopEnv = new ScopeEnv(env, false);
        if (node.init) {
          const init = node.init as AstNode;
          if (init.type === 'VariableDeclaration') {
            evalStatement(init, loopEnv, thisVal);
          } else {
            evalExpr(init, loopEnv, thisVal);
          }
        }
        let lastVal: unknown = undefined;
        while (!node.test || evalExpr(node.test as AstNode, loopEnv, thisVal)) {
          tick();
          try {
            lastVal = evalStatement(node.body as AstNode, loopEnv, thisVal);
          } catch (sig) {
            if (sig instanceof BreakSignal && (!sig.label || sig.label === label)) break;
            if (sig instanceof ContinueSignal && (!sig.label || sig.label === label)) {
              if (node.update) evalExpr(node.update as AstNode, loopEnv, thisVal);
              continue;
            }
            throw sig;
          }
          if (node.update) {
            evalExpr(node.update as AstNode, loopEnv, thisVal);
          }
        }
        return lastVal;
      }
      case 'ForOfStatement':
      case 'ForInStatement': {
        const rhs = evalExpr(node.right as AstNode, env, thisVal);
        const iterable =
          node.type === 'ForInStatement'
            ? Object.keys((rhs && typeof rhs === 'object' ? rhs : {}) as Record<string, unknown>)
            : ((rhs || []) as Iterable<unknown>);
        let lastVal: unknown = undefined;
        for (const item of iterable) {
          tick();
          const iterEnv = new ScopeEnv(env, false);
          const left = node.left as AstNode;
          if (left.type === 'VariableDeclaration') {
            const decl = ((left.declarations as AstNode[]) || [])[0];
            bindPattern(decl.id as AstNode, item, iterEnv, left.kind as 'var' | 'let' | 'const');
          } else {
            bindPattern(left, item, iterEnv, null);
          }
          try {
            lastVal = evalStatement(node.body as AstNode, iterEnv, thisVal);
          } catch (sig) {
            if (sig instanceof BreakSignal && (!sig.label || sig.label === label)) break;
            if (sig instanceof ContinueSignal && (!sig.label || sig.label === label)) continue;
            throw sig;
          }
        }
        return lastVal;
      }
      default:
        throw new Error(`Unsupported statement type: ${node.type}`);
    }
  }

  try {
    hoistDeclarations(ast, rootEnv);
    const completion = evalStatements((ast.body as AstNode[]) || [], rootEnv, undefined);
    return {
      ok: true,
      output: formatScriptValue(completion),
      value: completion,
      logs,
      error: null,
      durationMs: Date.now() - start,
    };
  } catch (err) {
    if (err instanceof AwaitSuspendSignal) {
      return { suspended: err };
    }
    if (err instanceof ReturnSignal) {
      return {
        ok: true,
        output: formatScriptValue(err.value),
        value: err.value,
        logs,
        error: null,
        durationMs: Date.now() - start,
      };
    }
    const unwrapped = err instanceof SandboxThrow ? err.value : err;
    const message = unwrapped instanceof Error ? unwrapped.message : formatScriptValue(unwrapped);
    return {
      ok: false,
      output: null,
      logs,
      error: message,
      durationMs: Date.now() - start,
    };
  }
}

export function executeSandboxedScript(
  code: string,
  options: ScriptExecutionOptions = {}
): ScriptExecutionResult {
  const res = executeSandboxedScriptInternal(code, options);
  if ('suspended' in res) {
    return {
      ok: false,
      output: null,
      logs: [],
      error: 'Async await requires executeSandboxedScriptAsync.',
      durationMs: 0,
    };
  }
  return res;
}

export async function executeSandboxedScriptAsync(
  code: string,
  options: ScriptExecutionOptions = {}
): Promise<ScriptExecutionResult> {
  const start = Date.now();
  const resolved = new Map<number, { ok: boolean; value: unknown }>();
  const maxAwaits = 64;
  for (let i = 0; i <= maxAwaits; i++) {
    const res = executeSandboxedScriptInternal(code, options, {
      nextSlot: 0,
      resolved,
    });
    if (!('suspended' in res)) {
      return { ...res, durationMs: Date.now() - start };
    }
    try {
      const value = await res.suspended.promise;
      resolved.set(res.suspended.slotId, { ok: true, value });
    } catch (err) {
      resolved.set(res.suspended.slotId, { ok: false, value: err });
    }
  }
  return {
    ok: false,
    output: null,
    logs: [],
    error: `Script exceeded maximum ${maxAwaits} async await operations.`,
    durationMs: Date.now() - start,
  };
}

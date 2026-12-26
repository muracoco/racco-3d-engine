import { readShader } from "./shader-reader.js";
import { createProgramGraph } from "./programs.js";

// Compatibility and authoring path. A packaged program library never imports this interpreter.
export function createShaderCompiler(THREE, T) {
  return createProgramGraph(THREE, T, interpret);
}

function hasReturn(stmt) {
    return stmt.mode === "return" || stmt.yes?.some(hasReturn) || stmt.no?.some(hasReturn) || stmt.body?.some(hasReturn);
  }

function interpret(source, defines, { T, global, binding, intrinsic, binary, prefix }) {
  const program = readShader(source, defines);
  const functions = new Map();
  for (const decl of program) {
    if (decl.mode === "function") functions.set(decl.name, decl);
    else if (["attribute", "uniform", "varying"].includes(decl.mode)) {
      for (const field of decl.vars) global[field.name] = binding(decl.type, field, decl.mode);
    }
  }
  let loopId = 0;
  function evaluate(expr, scope) {
    const { op, name } = expr;
    if (op === "ref") {
      if (scope[name] === undefined) throw Error("Unknown shader variable " + name);
      return scope[name];
    }
    if (op === "number") return /u$/i.test(name) ? T.uint(Number(name.slice(0, -1))) : T.float(Number(name.replace(/f$/, "")));
    if (op === "call") {
      const args = expr.args.map(arg => evaluate(arg, scope));
      return functions.has(name) ? call(functions.get(name), args) : intrinsic(name, args);
    }
    if (op === "prefix") return prefix[name](evaluate(expr.value, scope));
    const a = evaluate(expr.left, scope);
    if (op === "field") return a[name];
    if (op === "?") return T.select(a, evaluate(expr.yes, scope), evaluate(expr.no, scope));
    const b = evaluate(expr.right, scope);
    if (op === "index") return a.element(T.int(b));
    if (binary[op]) return binary[op](a, b);
    return a.assign(op === "=" ? b : binary[op[0]](a, b));
  }

  function run(body, scope, output, early) {
    for (const stmt of body) {
      switch (stmt.mode) {
        case "expr": for (const value of stmt.values) evaluate(value, scope); break;
        case "block": run(stmt.body, Object.create(scope), output, early); break;
        case "const":
        case "var":
          for (const field of stmt.vars) {
            const node = T[stmt.type](field.value ? evaluate(field.value, scope) : 0);
            scope[field.name] = stmt.mode === "const" ? node : node.toVar();
          }
          break;
        case "if": {
          const branch = T.If(evaluate(stmt.test, scope), () => { run(stmt.yes, Object.create(scope), output, early); });
          if (stmt.no.length) branch.Else(() => { run(stmt.no, Object.create(scope), output, early); });
          break;
        }
        case "for": {
          const name = "raccoLoop" + loopId++;
          T.Loop({ name, type: stmt.type, start: T.int(evaluate(stmt.init.value, scope)),
            end: T.int(evaluate(stmt.test.right, scope)), condition: stmt.test.op }, vars => {
            const child = Object.create(scope);
            child[stmt.init.name] = vars[name];
            run(stmt.body, child, output, early);
          });
          break;
        }
        case "discard": T.Discard(); break;
        case "break": T.Break(); break;
        case "continue": T.Continue(); break;
        case "return": {
          const result = stmt.value && evaluate(stmt.value, scope);
          if (!early) return result;
          if (result) output.assign(result);
          T.Break();
          return;
        }
      }
    }
  }

  function call(fn, args) {
    const local = Object.create(global);
    fn.params.forEach(({ name, direction, type }, index) => {
      // GLSL "in" parameters are values. Do not let a helper that mutates
      // one clobber its caller, including when the caller passed a swizzle.
      const copy = direction === "in" && type !== "sampler2D"
        && new RegExp(String.raw`\b${name}(?:\.\w+)?\s*[+*/-]?=(?!=)`).test(source);
      local[name] = copy ? T[type](args[index]).toVar() : args[index];
    });
    if (!fn.body.slice(0, -1).some(hasReturn) && (fn.body.at(-1)?.mode === "return" || !fn.body.some(hasReturn)))
      return run(fn.body, local);
    // An inlined helper may return before its last expression. One iteration
    // gives it a local exit without terminating the caller or losing out args.
    const output = fn.type === "void" ? null : T[fn.type](0).toVar();
    T.Loop({ name: "raccoScope" + loopId++, end: 1 }, () => { run(fn.body, local, output, true); });
    return output;
  }

  return () => {
    run(program, global);
    const main = functions.get("main");
    if (!main) throw Error("Expected shader main");
    call(main, []);
  };
}

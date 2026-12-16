// Our two renderers share the authored equations. Read just the declarations,
// arithmetic and control flow used by the game's materials. No code evaluation,
// extra compiler binary or network requests. Reject unsupported syntax at source.
const types = /^(?:void|float|int|uint|bool|[iub]?vec[234]|mat[234]|sampler2D|samplerCube)$/;
const precedence = [
  ["=", "+=", "-=", "*=", "/=", "^=", "|="], ["?"], ["||"], ["&&"], ["|"], ["^"], ["&"],
  ["==", "!="], [">", "<", ">=", "<="], ["<<", ">>"], ["+", "-"], ["*", "/", "%"]
];
const ranks = new Map(precedence.flatMap((operators, i) => operators.map(op => [op, i + 1])));
const cache = new Map();

function preprocess(source, defines) {
  const macros = new Map(Object.entries(defines));
  const branches = [true];
  const lines = [];
  const expand = line => line.replace(/\b[A-Za-z_]\w*\b/g, key => macros.get(key) ?? key);
  for (const original of source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "").split("\n")) {
    const line = original.trim();
    if (!line) continue;
    const [, directive, name, value] = line.match(/^#(\w+)\s*(\w*)\s*(.*)$/) ?? [];
    const enabled = branches.at(-1);
    if (directive === "ifdef" || directive === "ifndef") {
      branches.push(enabled && macros.has(name) === (directive === "ifdef"));
    } else if (directive === "if") {
      const match = value.match(/^(==|!=)\s*(\d+)$/);
      if (!match) throw Error("Unsupported shader condition " + line);
      branches.push(enabled && (String(macros.get(name) ?? 0) === match[2]) === (match[1] === "=="));
    } else if (directive === "else") {
      branches[branches.length - 1] = branches.at(-2) && !enabled;
    } else if (directive === "endif") branches.pop();
    else if (enabled && directive === "define") macros.set(name, expand(value));
    else if (enabled && directive === "undef") macros.delete(name);
    else if (enabled && directive !== "include") lines.push(expand(line));
  }
  return lines.join("\n").replace(/#include\s*<\w+>/g, "");
}

export function readShader(source, defines = {}) {
  const key = JSON.stringify(defines) + source;
  if (cache.has(key)) return cache.get(key);
  const code = preprocess(source, defines).replace(/\b(?:highp|mediump|lowp)\s+/g, "");
  const tokens = code.match(/\b0x[0-9a-f]+u?|(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?[uf]?|[a-z_]\w*|<<|>>|\+\+|--|==|&&|\|\||[+\-*/<>!^|]=|[^\s]/gi) ?? [];
  let i = 0;
  function fail(reason) {
    throw Error(reason + " near " + tokens.slice(Math.max(i - 8, 0), i).join(" ") + " ▶ " + tokens.slice(i, i + 9).join(" "));
  }
  function take(value) {
    if (tokens[i] !== value) return false;
    ++i;
    return true;
  }
  function expect(value) { if (!take(value)) fail("Expected " + value); }
  function list(end, read) {
    const items = [];
    if (take(end)) return items;
    do { items.push(read()); } while (take(","));
    expect(end);
    return items;
  }
  function expression(min = 1) {
    const name = tokens[i++];
    let left;
    if (name === "(") { left = expression(); expect(")"); }
    else if (["-", "+", "!", "~"].includes(name)) left = { op: "prefix", name, value: expression(13) };
    else if (take("(")) left = { op: "call", name, args: list(")", () => expression()) };
    else if (/^[.0-9]/.test(name)) left = { op: "number", name };
    else if (/^\w+$/.test(name)) left = { op: "ref", name };
    else fail("Expected operand");
    for (;;) {
      if (take(".")) left = { op: "field", left, name: tokens[i++] };
      else if (take("[")) { left = { op: "index", left, right: expression() }; expect("]"); }
      else {
        const op = tokens[i], rank = ranks.get(op);
        if (!rank || rank < min) return left;
        ++i;
        if (op === "?") {
          const yes = expression(); expect(":");
          left = { op, left, yes, no: expression(rank) };
        } else left = { op, left, right: expression(rank === 1 ? 1 : rank + 1) };
      }
    }
  }
  function declaration() {
    const mode = ["uniform", "varying", "attribute", "const"].includes(tokens[i]) ? tokens[i++] : "var";
    const type = tokens[i++];
    if (!types.test(type)) fail("Unknown type " + type);
    if (tokens[i + 1] === "(") {
      const name = tokens[i++]; ++i;
      const params = list(")", () => {
        const direction = ["in", "out", "inout"].includes(tokens[i]) ? tokens[i++] : "in";
        return { direction, type: tokens[i++], name: tokens[i++] };
      });
      return { mode: "function", type, name, params, body: block() };
    }
    const vars = list(";", () => {
      const name = tokens[i++];
      const size = take("[") ? expression() : null;
      if (size) expect("]");
      return { name, size, value: take("=") ? expression() : null };
    });
    return { mode, type, vars };
  }
  function block() {
    if (!take("{")) return [statement()];
    const items = [];
    while (!take("}")) items.push(statement());
    return items;
  }
  function statement() {
    if (take(";")) return { mode: "empty" };
    if (take("if")) {
      expect("("); const test = expression(); expect(")");
      const yes = block(), no = take("else") ? block() : [];
      return { mode: "if", test, yes, no };
    }
    if (take("for")) {
      expect("(");
      const { type, vars: [init] } = declaration(), test = expression();
      expect(";"); expect(init.name); expect("++"); expect(")");
      return { mode: "for", type, init, test, body: block() };
    }
    if (take("return")) {
      const value = tokens[i] === ";" ? null : expression();
      expect(";");
      return { mode: "return", value };
    }
    if (["break", "continue", "discard"].includes(tokens[i])) {
      const mode = tokens[i++]; expect(";");
      return { mode };
    }
    if (tokens[i] === "{") return { mode: "block", body: block() };
    if (tokens[i] === "const" || (types.test(tokens[i]) && tokens[i + 1] !== "(")) return declaration();
    const values = list(";", () => expression());
    return { mode: "expr", values };
  }
  const program = [];
  while (i < tokens.length) {
    if (take(";")) continue;
    if (take("precision")) { i += 2; expect(";"); continue; }
    program.push(declaration());
  }
  // Material variants can differ by literal. Bound the per-tab source cache.
  if (cache.size >= 180) cache.delete(cache.keys().next().value);
  cache.set(key, program);
  return program;
}

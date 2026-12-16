import { readShader } from "./shader-reader.js";

// Bind once to a single r181 module graph. No global Three or renderer.
export function createShaderCompiler(THREE, T) {
  const { Matrix4, Vector2, InstancedBufferAttribute, InstancedInterleavedBuffer } = THREE;

  // Build real TSL nodes. Varyings, uniforms and texture bindings are owned by
  // r181 and are shared between the vertex and fragment graphs for this draw.
  const packHalf = T.wgslFn("fn raccoPack(value: vec2<f32>) -> u32 { return pack2x16float(value); }");
  const unpackHalf = T.wgslFn("fn raccoUnpack(value: u32) -> vec2<f32> { return unpack2x16float(value); }");
  const binary = {
    "+": T.add, "-": T.sub, "*": T.mul, "/": T.div, "%": T.modInt,
    "<": T.lessThan, "<=": T.lessThanEqual, ">": T.greaterThan, ">=": T.greaterThanEqual,
    "==": T.equal, "!=": T.notEqual, "&&": T.and, "||": T.or,
    "&": T.bitAnd, "|": T.bitOr, "^": T.bitXor, "<<": T.shiftLeft, ">>": T.shiftRight
  };
  const prefix = { "-": T.negate, "+": value => value, "!": T.not, "~": T.bitNot };
  // Custom vertex shaders bypass NodeMaterial.setupPosition. Bind the real
  // instance attributes for both uniform-buffer and attribute-backed draws.
  const instanceMatrix = T.Fn(({ object }) => {
    const stream = object.instanceMatrix;
    if (!stream) return T.mat4();
    if (stream.count <= 1000) return T.buffer(stream.array, "mat4", stream.count).element(T.instanceIndex);
    const buffer = new InstancedInterleavedBuffer(stream.array, 16, 1);
    return T.mat4(...[0,4,8,12].map(offset => T.instancedDynamicBufferAttribute(buffer, "vec4", 16, offset)));
  }, "mat4").once()();
  const instanceColor = T.Fn(({ object }) => {
    const stream = object.instanceColor;
    if (!stream) return T.vec3(1);
    const buffer = new InstancedBufferAttribute(stream.array, 3);
    return T.vec3(T.instancedDynamicBufferAttribute(buffer, "vec3", 3, 0));
  }, "vec3").once()();
  const builtins = {
    instanceMatrix, instanceColor,
    position: T.positionGeometry, normal: T.normalGeometry, uv: T.uv(), cameraPosition: T.cameraPosition,
    projectionMatrix: T.cameraProjectionMatrix, modelViewMatrix: T.modelViewMatrix, modelMatrix: T.modelWorldMatrix,
    viewMatrix: T.cameraViewMatrix, normalMatrix: T.modelNormalMatrix, gl_VertexID: T.vertexIndex,
    true: T.bool(true), false: T.bool(false), PI: T.float(Math.PI)
  };

  // WebGPU clip-space z is 0..w. The shared reconstruction code takes
  // OpenGL NDC (-1..1), so fold that conversion into inverse camera matrices.
  const clipToNative = new Matrix4().makeScale(1, 1, .5).setPosition(0, 0, .5);
  function samplerType(texture) {
    return (texture.isDepthTexture ? 4 : texture.isRenderTargetTexture ? 2 : 0)
      + (texture.isStorageTexture ? 1 : 0) + (texture.isDepthTexture && texture.renderTarget?.samples ? 8 : 0);
  }

  function sample(name, [texture, coordinate, level, dy]) {
    const source = texture.value;
    const framebuffer = source.isRenderTargetTexture || source.isDepthTexture;
    let uv = coordinate;
    if (framebuffer) uv = name === "texelFetch"
      ? T.ivec2(uv.x, T.int(T.textureSize(texture, level).y).sub(1).sub(uv.y)) : uv.flipY();
    let node;
    if (name === "texelFetch") node = texture.load(uv).level(level);
    else if (source.isDepthTexture) {
      // r181 can first emit textureDimensions in a disabled conditional,
      // then reuse its uninitialized value at a later depth read. Supply
      // this attachment's live extent and load nearest depth explicitly.
      const extent = texture.raccoExtent;
      node = texture.load(T.ivec2(uv.mul(extent).clamp(T.vec2(0), extent.sub(1))));
    }
    else {
      node = texture.sample(uv);
      if (name === "textureLod") node = node.level(level);
      else if (name === "textureGrad") node = node.grad(level, dy);
      else if (level) node = node.bias(level);
    }
    // Reprojection targets can share a placeholder during warmup. Bind by
    // uniform, not by the UUID of whichever texture happens to be first.
    node.getUniformHash = () => texture.uuid;
    return node.setUpdateMatrix(false);
  }

  function intrinsic(name, args) {
    const [a, b] = args;
    switch (name) {
      case "texture":
      case "texture2D":
      case "textureLod":
      case "textureGrad":
      case "texelFetch": return sample(name, args);
      case "atan": return b ? T.atan(a, b) : T.atan(a);
      case "mat3":
        if (!b) return T.mat3(a.element(0).xyz, a.element(1).xyz, a.element(2).xyz);
        break;
      case "inverseTransformDirection": return T.normalize(T.vec4(a, 0).mul(b).xyz);
      case "packHalf2x16": return packHalf(a);
      case "unpackHalf2x16": return unpackHalf(a);
      case "unpackNormal": return a.mul(2).sub(1);
    }
    if (!T[name]) throw Error("Unsupported shader operation " + name);
    return T[name](...args);
  }

  function hasReturn(stmt) {
    return stmt.mode === "return" || stmt.yes?.some(hasReturn) || stmt.no?.some(hasReturn) || stmt.body?.some(hasReturn);
  }

  return function buildGraph({ uniforms, fallback, defines, points, fullscreen }) {
    const shared = new Map(), textures = [];
    function binding(type, { name, size }, mode) {
      if (shared.has(name)) return shared.get(name);
      let node;
      if (mode === "varying") node = fullscreen && name === "vUv" ? T.uv().flipY() : T.varyingProperty(type);
      else if (mode === "attribute") node = T.attribute(name, type);
      else {
        const value = uniforms[name]?.value;
        if (type === "sampler2D") {
          node = T.texture(value ?? fallback).setUpdateMatrix(false);
          if (node.value.isDepthTexture) {
            const size = new Vector2();
            const update = () => size.set(node.value.image.width, node.value.image.height);
            node.raccoExtent = T.uniform(update()).onObjectUpdate(update);
          }
          textures.push({ name, node, type: samplerType(node.value) });
        } else if (type === "mat4" && (name === "inverseProjection" || name === "inverseVP")) {
          const converted = new Matrix4();
          const update = () => converted.multiplyMatrices(uniforms[name].value, clipToNative);
          node = T.uniform(update()).onObjectUpdate(update);
        } else if (size) node = T.uniformArray(value, type);
        else node = T.uniform(value ?? 0, value?.isColor ? "color" : type).onObjectUpdate(() => uniforms[name]?.value);
      }
      shared.set(name, node);
      return node;
    }

    function graph(source, vertex, surface = false) {
      const program = readShader(source, defines);
      const global = Object.create(builtins);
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

      function apply(inputs) {
        const scope = Object.create(global);
        if (vertex) {
          global.gl_Position = T.vec4(0).toVar();
          global.gl_PointSize = T.float(1).toVar();
          if (points) global.position = T.attribute("raccoCenter", "vec3");
        } else {
          global.gl_FragColor = T.vec4(0).toVar();
          global.gl_FragCoord = T.vec4(T.screenCoordinate.x, T.screenSize.y.sub(T.screenCoordinate.y), T.Fn(builder => T.expression(builder.getBuiltin("position", "fragCoord", "vec4<f32>") + ".z", "float"))(), 1);
          global.gl_PointCoord = T.uv().flipY();
          global.gl_FrontFacing = T.frontFacing;
        }
        if (surface) Object.assign(global, inputs);
        run(program, global);
        const main = functions.get("main");
        if (!main) throw Error("Expected shader main");
        call(main, []);
        if (surface) return;
        if (!vertex) return scope.gl_FragColor;
        const clip = scope.gl_Position;
        if (!points) return clip;
        const offset = T.positionGeometry.xy.mul(scope.gl_PointSize.max(1)).div(T.screenSize).mul(clip.w);
        return T.vec4(clip.xy.add(offset), clip.zw);
      }
      return surface ? apply : T.Fn(() => apply())();
    }

    return { graph, rebind() {
      for (const { name, type } of textures) if (samplerType(uniforms[name]?.value ?? fallback) !== type) return true;
      return false;
    }, sync() {
      for (const { name, node } of textures) {
        const texture = uniforms[name]?.value ?? fallback;
        if (node.value !== texture) node.value = texture;
      }
    } };
  };
}

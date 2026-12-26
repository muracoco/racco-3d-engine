// Authoring only. Emit static ES modules of TSL node factories. No eval,
// Function constructor, shader source or syntax trees in a deployed library.
import { readShader } from './shader-reader.js';
import { programKey } from './programs.js';

const quote = JSON.stringify;
const returns = s => s.mode === 'return' || s.yes?.some(returns) || s.no?.some(returns) || s.body?.some(returns);
const localName = s => {
  if (!/^[a-z_]\w*$/i.test(s)) throw Error('Invalid shader identifier');
  return '_' + s;
};

export function emitProgram(source, defines = {}) {
  const program = readShader(source, defines);
  const methods = new Map(program.filter(s => s.mode === 'function').map(s => [s.name,s]));
  if (!methods.has('main')) throw Error('Missing shader main');
  let serial = 0;
  function expr(e, names) {
    const x = child => expr(child, names);
    const { name, op } = e;
    const id = quote(name);
    if (op === 'number') return /u$/i.test(name) ? 'T.uint('+ Number(name.slice(0,-1))+')' : 'T.float('+Number(name.replace(/f$/, ''))+')';
    if (op === 'ref') return names.has(name) ? names.get(name) : 'g['+id+']';
    if (op === 'prefix') return 'p['+id+']('+x(e.value)+')';
    if (op === 'call') {
      const args = e.args.map(x).join(',');
      return methods.has(name) ? 'f'+localName(name)+'('+args+')' : 'i('+id+',['+args+'])';
    }
    const a = x(e.left);
    if (op === 'field') return a+'['+id+']';
    if (op === '?') return 'T.select('+[a,x(e.yes),x(e.no)].join(',')+')';
    const b = x(e.right);
    if (op === 'index') return a+'.element(T.int('+b+'))';
    if (op === '=') return a+'.assign('+b+')';
    if (['+=','-=','*=','/=','^=','|='].includes(op)) return a+'.assign(b['+quote(op[0])+']('+a+','+b+'))';
    return 'b['+quote(op)+']('+a+','+b+')';
  }

  function body(list, names, early = false, top = false) {
    let out = '';
    const x = e => expr(e,names);
    const block = (list, scope = new Map(names)) => '{'+body(list,scope,early)+'}';
    for (const s of list) {
      switch (s.mode) {
        case 'empty': case 'function': case 'varying': case 'uniform': case 'attribute': break;
        case 'expr': for (const e of s.values) out += x(e)+';'; break;
        case 'const': case 'var':
          for (const v of s.vars) {
            const id = localName(v.name) + '$' + serial++;
            const target = top ? 'g['+quote(v.name)+']' : 'const '+id;
            out += target+'=T['+quote(s.type)+']('+(v.value ? x(v.value) : '0')+')'+(s.mode==='var'?'.toVar()':'')+';';
            if (!top) names.set(v.name,id);
          }
          break;
        case 'block': out += block(s.body); break;
        case 'if':
          out += 'T.If('+x(s.test)+',()=>'+block(s.yes)+')'+(s.no.length?'.Else(()=>'+block(s.no)+')':'')+';';
          break;
        case 'for': {
          const id = localName(s.init.name) + '$' + serial++;
          const scope = new Map(names).set(s.init.name, id);
          out += '{const k="raccoLoop"+seq++;T.Loop({name:k,type:'+quote(s.type)+',start:T.int('+x(s.init.value)+'),end:T.int('+x(s.test.right)+'),condition:'+quote(s.test.op)+'},v=>{const '+id+'=v[k];'+body(s.body,scope,early)+'});}';
          break;
        }
        case 'break': out+='T.Break();';break;
        case 'continue': out+='T.Continue();';break;
        case 'discard': out+='T.Discard();';break;
        case 'return':
          out += early ? (s.value?'ret.assign('+x(s.value)+');':'')+'T.Break();return;' : 'return '+(s.value?x(s.value):'')+';';
          break;
        default: throw Error('Unsupported declaration '+s.mode);
      }
    }
    return out;
  }
  let code='({T,global:g,binding:u,intrinsic:i,binary:b,prefix:p})=>{let seq=0;';
  for (const s of program) if (['varying','attribute','uniform'].includes(s.mode)) {
    for (const v of s.vars) code+='g['+quote(v.name)+']=u('+quote(s.type)+','+quote({name:v.name,size:!!v.size})+','+quote(s.mode)+');';
  }
  for (const m of methods.values()) {
    const names = new Map(m.params.map(f=>[f.name,localName(f.name)]));
    const early = m.body.slice(0,-1).some(returns) || (m.body.at(-1)?.mode!=='return' && m.body.some(returns));
    code += 'function f'+localName(m.name)+'('+[...names.values()].join(',')+'){';
    for (const {name,direction,type} of m.params) {
      if (direction !== 'in' || type === 'sampler2D' || !new RegExp('\\b'+name+'(?:\\.\\w+)?\\s*[+*/-]?=(?!=)').test(source)) continue;
      const id = localName(name);
      code+=id+'=T['+quote(type)+']('+id+').toVar();';
    }
    if (early) code += 'const ret='+(m.type==='void'?'null':'T['+quote(m.type)+'](0).toVar()')+';T.Loop({name:"raccoScope"+seq++,end:1},()=>{';
    code += body(m.body,names,early);
    if (early) code += '});return ret;';
    code += '}';
  }
  return code+'return ()=>{'+body(program,new Map(),false,true)+'f_main();}}';
}

export function emitProgramLibrary(entries) {
  const programs = new Map(), factories = new Map();
  for (const {source, defines} of entries) {
    const key = programKey(source,defines);
    const fn = emitProgram(source,defines);
    if (programs.has(key) && programs.get(key)!==fn) throw Error('Conflicting program '+key);
    programs.set(key,fn);
  }
  let code='';
  const keys = [...programs.keys()].sort();
  for (const key of keys) {
    const fn = programs.get(key);
    if (!factories.has(fn)) {
      const name='program'+factories.size;
      factories.set(fn,name);
      code += 'const '+name+'='+fn+';\n';
    }
  }
  return code+'export const programs={'+keys.map(k=>quote(k)+':'+factories.get(programs.get(k))).join(',')+'};\n';
}

import { halton } from "./temporal.js";
export async function captureStill({
  THREE,
  renderer,
  camera,
  width,
  height,
  draw,
  prepare,
  sample,
  present,
  restore,
  signal,
  progress
}) {
  const native = renderer.racco;
  const gl = native ? null : renderer.getContext();
  if (gl && !gl.getExtension('EXT_color_buffer_float')) throw new Error('HDR render targets unavailable');
  const limit = native ? renderer.capabilities.maxTextureSize : Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE), gl.getParameter(gl.MAX_RENDERBUFFER_SIZE), ...gl.getParameter(gl.MAX_VIEWPORT_DIMS));
  if (limit < 3840) throw new Error('4K exceeds device resolution');
  const scale = 3840 / Math.max(width, height);
  const w = Math.round(width * scale),
    h = Math.round(height * scale);
  const projection = camera.projectionMatrix.clone(),
    inverse = camera.projectionMatrixInverse.clone();
  const originalTarget = renderer.getRenderTarget(),
    clear = renderer.getClearColor(new THREE.Color()),
    alpha = renderer.getClearAlpha();
  const autoClear = renderer.autoClear;
  const viewport = renderer.getViewport(new THREE.Vector4()),
    scissor = renderer.getScissor(new THREE.Vector4());
  const scissorTest = renderer.getScissorTest();
  const makeTarget = type => new THREE.WebGLRenderTarget(w, h, {
    type,
    depthBuffer: false,
    stencilBuffer: false,
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter
  });
  const sum = makeTarget(THREE.HalfFloatType);
  let result;
  const blend = new THREE.ShaderMaterial({
    uniforms: {
      source: {
        value: null
      }
    },
    transparent: true,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneFactor,
    vertexShader: 'varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.,1.);}',
    fragmentShader: 'uniform sampler2D source;varying vec2 vUv;void main(){gl_FragColor=vec4(texture2D(source,vUv).rgb/32.,1./32.);}'
  });
  let canceled = false;
  function cancel(event) {
    if (event.code === 'Escape') {
      canceled = true;
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }
  window.addEventListener('keydown', cancel, true);
  try {
    function check() {
      if (canceled || signal?.aborted || document.hidden || native?.lost || gl?.isContextLost())
        throw new DOMException('撮影を中断しました', 'AbortError');
    }
    function bind(target) {
      renderer.setRenderTarget(target);
      if (gl && gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('4K framebuffer unavailable');
    }
    check();
    bind(sum);
    renderer.setClearColor(0, 0);
    renderer.clear();
    renderer.setRenderTarget(originalTarget);
    renderer.setClearColor(clear, alpha);
    await prepare(w, h);
    for (let i = 0; i < 32; i++) {
      check();
      camera.projectionMatrix.copy(projection);
      camera.projectionMatrix.elements[8] += (halton(i + 1, 2) - .5) * 2 / w;
      camera.projectionMatrix.elements[9] += (halton(i + 1, 3) - .5) * 2 / h;
      camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
      native?.beginFrame();
      blend.uniforms.source.value = sample(i);
      renderer.autoClear = false;
      try {
        draw(blend, sum);
      } finally {
        renderer.autoClear = autoClear;
      }
      // Bound outstanding 4K frames and allow cancellation to stop new
      // submissions between samples, even on a slow software adapter.
      if (native) await renderer.backend.device.queue.onSubmittedWorkDone();
      progress?.(i + 1);
      // Yield between samples so input can cancel a long exposure.
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    camera.projectionMatrix.copy(projection);
    camera.projectionMatrixInverse.copy(inverse);
    check();
    result = makeTarget(THREE.UnsignedByteType);
    if (gl) {
      const prior = renderer.getRenderTarget();
      bind(result);
      renderer.setRenderTarget(prior);
    }
    present(sum.texture, result);
    check();
    const output = document.createElement('canvas');
    output.width = w;
    output.height = h;
    const ctx = output.getContext('2d'), data = ctx.createImageData(w, h);
    const pixels = new Uint8Array(data.data.buffer, data.data.byteOffset, data.data.byteLength);
    // Native texture rows already have the order of an ImageData. Older
    // readers and GL return bottom first. Swap in place with one line.
    if (native?.readTopDown) await native.readTopDown(result, pixels);
    else {
      if (native) await native.readPixels(result, 0, 0, w, h, pixels);
      else renderer.readRenderTargetPixels(result, 0, 0, w, h, pixels);
      const row = w * 4, temp = new Uint8Array(row);
      for (let y = 0; y < Math.floor(h / 2); y++) {
        const a = y * row, b = (h - 1 - y) * row;
        temp.set(pixels.subarray(a, a + row));
        pixels.copyWithin(a, b, b + row);
        pixels.set(temp, b);
      }
    }
    check();
    if (gl && gl.getError() !== gl.NO_ERROR) throw new Error('4K readback failed');
    ctx.putImageData(data, 0, 0);
    return output;
  } finally {
    window.removeEventListener('keydown', cancel, true);
    camera.projectionMatrix.copy(projection);
    camera.projectionMatrixInverse.copy(inverse);
    renderer.autoClear = autoClear;
    try {
      // Always clear application capture state, even if the GPU vanished.
      restore({ lost: !!(native?.lost || gl?.isContextLost()) });
    } finally {
      try {
        if (!native?.lost && !gl?.isContextLost()) {
          renderer.setRenderTarget(originalTarget);
          renderer.setClearColor(clear, alpha);
          renderer.setViewport(viewport);
          renderer.setScissor(scissor);
          renderer.setScissorTest(scissorTest);
        }
      } finally {
        sum.dispose();
        result?.dispose();
        blend.dispose();
      }
    }
  }
};

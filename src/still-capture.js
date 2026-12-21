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
  const sum = makeTarget(THREE.HalfFloatType),
    result = makeTarget(THREE.UnsignedByteType);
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
    for (const target of [sum, result]) {
      renderer.setRenderTarget(target);
      if (gl && gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('4K framebuffer unavailable');
    }
    renderer.setRenderTarget(sum);
    renderer.setClearColor(0, 0);
    renderer.clear();
    renderer.setRenderTarget(originalTarget);
    renderer.setClearColor(clear, alpha);
    await prepare(w, h);
    for (let i = 0; i < 32; i++) {
      if (canceled || signal?.aborted || document.hidden || native?.lost || gl?.isContextLost()) throw new DOMException('撮影を中断しました', 'AbortError');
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
    present(sum.texture, result);
    const pixels = new Uint8Array(w * h * 4);
    if (native) await native.readPixels(result, 0, 0, w, h, pixels);
    else renderer.readRenderTargetPixels(result, 0, 0, w, h, pixels);
    if (native?.lost || (gl && (gl.isContextLost() || gl.getError() !== gl.NO_ERROR))) throw new Error('4K readback failed');
    const output = document.createElement('canvas');
    output.width = w;
    output.height = h;
    const ctx = output.getContext('2d'),
      data = ctx.createImageData(w, h),
      row = w * 4;
    for (let y = 0; y < h; y++) data.data.set(pixels.subarray(y * row, (y + 1) * row), (h - 1 - y) * row);
    ctx.putImageData(data, 0, 0);
    return output;
  } finally {
    window.removeEventListener('keydown', cancel, true);
    camera.projectionMatrix.copy(projection);
    camera.projectionMatrixInverse.copy(inverse);
    renderer.autoClear = autoClear;
    try {
      if (!native?.lost) restore();
    } finally {
      renderer.setRenderTarget(originalTarget);
      renderer.setClearColor(clear, alpha);
      renderer.setViewport(viewport);
      renderer.setScissor(scissor);
      renderer.setScissorTest(scissorTest);
      sum.dispose();
      result.dispose();
      blend.dispose();
    }
  }
};

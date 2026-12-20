// Transport for createFilePreload. WebKit can reuse these cacheable XHR
// blobs across navigations even when fetch() downloads them again. Only
// opt in for immutable assets. Use fetch for explicit reloads and workers
// without XHR. The preloader owns the timeout, cancellation and retries.
export function requestImmutableBlob(url, options) {
  const { signal, cache } = options;
  if (typeof XMLHttpRequest !== "function" || cache !== "force-cache") return fetch(url, options);
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const request = new XMLHttpRequest();
    request.open("GET", url);
    request.responseType = "blob";
    const cancel = () => request.abort();
    request.onabort = () => reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    request.onerror = () => reject(new TypeError("Could not load " + url));
    request.onload = () => {
      const { status, response } = request;
      resolve({ ok: status === 200 && !!response, status, blob: () => response });
    };
    request.onloadend = () => signal.removeEventListener("abort", cancel);
    request.send();
    signal.addEventListener("abort", cancel, { once: true });
  });
}

(() => {
  'use strict';

  const _parentPost = parent.postMessage.bind(parent);
  const _addListener = window.addEventListener.bind(window);
  const _removeListener = window.removeEventListener.bind(window);
  const _AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

  // Strip dangerous browser APIs across the full prototype chain before running any untrusted code.
  // 静态托管（GitHub Pages）拿不到响应头 CSP，这里就是唯一断网防线，所以除 fetch/XHR 外，
  // 也把「不经过 document 就能发起请求」的构造器（Image/Audio/Request/RTCPeerConnection 等）一起抹掉。
  const _windowBlocked = [
    'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'BroadcastChannel',
    'importScripts', 'indexedDB', 'caches', 'setTimeout', 'setInterval',
    'postMessage', 'Worker', 'SharedWorker', 'Blob', 'URL', 'WebTransport',
    'WebAssembly', 'navigator', 'location', 'Atomics', 'document', 'parent',
    'top', 'frames', 'opener', 'history', 'localStorage', 'sessionStorage',
    'Request', 'Response', 'Headers', 'FileReader', 'Image', 'Audio',
    'Notification', 'MessageChannel', 'createImageBitmap',
    'RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel',
  ];
  for (let _cur = window; _cur && _cur !== Object.prototype; _cur = Object.getPrototypeOf(_cur)) {
    for (const api of _windowBlocked) {
      try {
        Object.defineProperty(_cur, api, { value: undefined, writable: false, configurable: false });
      } catch {
        // Ignore non-configurable host properties
      }
    }
  }

  let _handled = false;
  const _onMessage = async (ev) => {
    if (_handled) return;
    const msg = ev && ev.data;
    if (!msg || typeof msg !== 'object' || typeof msg.__atlasNonce !== 'string' || !msg.__atlasNonce) {
      return;
    }
    _handled = true;
    _removeListener('message', _onMessage);
    const nonce = msg.__atlasNonce;

    if (msg.mode === 'eval') {
      try {
        const fn = new _AsyncFunction('payload', String(msg.code || ''));
        const result = await fn(msg.payload ?? {});
        _parentPost({ __atlasNonce: nonce, ok: true, result }, '*');
      } catch (err) {
        _parentPost(
          { __atlasNonce: nonce, ok: false, error: err && err.message ? err.message : String(err) },
          '*'
        );
      }
      return;
    }

    if (msg.mode === 'bootstrap') {
      const _shimSelf = {
        onmessage: null,
        postMessage(result) {
          _parentPost({ __atlasNonce: nonce, result }, '*');
        },
      };
      try {
        const boot = new Function('self', String(msg.bootstrapCode || ''));
        boot(_shimSelf);
        if (typeof _shimSelf.onmessage === 'function') {
          await _shimSelf.onmessage({ data: msg.payload });
        } else {
          _parentPost(
            {
              __atlasNonce: nonce,
              result: {
                ok: false,
                updatedVars: {},
                annotationOps: [],
                widgetOps: [],
                emitOps: [],
                edgeOps: [],
                logs: [],
                error: '沙箱引导未注册消息处理器',
              },
            },
            '*'
          );
        }
      } catch (err) {
        _parentPost(
          {
            __atlasNonce: nonce,
            result: {
              ok: false,
              updatedVars: {},
              annotationOps: [],
              widgetOps: [],
              emitOps: [],
              edgeOps: [],
              logs: [],
              error: err && err.message ? err.message : String(err),
            },
          },
          '*'
        );
      }
    }
  };

  _addListener('message', _onMessage);
  _parentPost({ __atlasSandboxReady: true }, '*');
})();

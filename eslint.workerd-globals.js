/**
 * THE GLOBALS A WORKER REPO'S SOURCE MAY USE, AND THE ONLY COPY OF THAT LIST.
 * DEV-STANDARDS §15.
 *
 * Place at:  eslint.workerd-globals.js  (repo root, beside eslint.config.js)
 * Test:      templates/workerd-globals.test.js  →  test/workerd-globals.test.js
 *
 * WHY THIS FILE EXISTS AT ALL. `templates/eslint.config.js` spreads
 * `globals.browser` for the extensions and static sites that are most of the
 * estate. Measured inside real workerd — `wrangler dev --local`, compat
 * 2026-06-01, no flags — that set is **1204 names of which 70 exist**. The other
 * 1134 are admitted to `no-undef` as globals that are not there.
 *
 * `name` and `close` are the sharp ones, and they are why this is a defect
 * rather than untidiness. Both are ordinary identifiers, so admitting them means
 * a reference to a local you forgot to declare resolves to a "global" that does
 * not exist at runtime, instead of failing lint. That is precisely the class of
 * bug `no-undef` exists to catch, switched off by the config that is supposed to
 * enforce it.
 *
 * DO NOT REACH FOR `globals.worker` INSTEAD. It sounds like the safe adaptation
 * and it is the same error under a friendlier name: it is the Web Workers SPEC
 * surface — WebGL, WebGPU, IndexedDB, USB, HID, WebTransport, canvas, audio and
 * video codecs — and workerd implements a corner of it. Measured in the same
 * probe: **347 names, 70 defined.** It admits all ten of the specimens the test
 * beside this file asserts are absent, `name` and `close` among them.
 *
 * WHY THE LIST IS CURATED RATHER THAN COMPUTED. There is no published set that
 * means "what workerd defines", because the answer is not fixed: it moves with
 * the adopting repo's `compatibility_date` and `compatibility_flags`. Measured
 * across three configurations in one probe:
 *
 *     compat 2026-01-01, no flags        browser 70/1204   worker 70/347   node 58/81
 *     compat 2026-01-01, nodejs_compat   browser 77/1204   worker 77/347   node 70/81
 *     compat 2024-01-01, no flags        browser 68/1204   worker 69/347   node 56/81
 *
 * So a number in a standard would be wrong for most repos that read it, and a
 * list is a claim each repo has to check for itself. That is what the test does.
 *
 * EVERY NAME BELOW IS A CLAIM ABOUT THE RUNTIME, and each was measured present
 * at compat 2026-06-01 with NO compatibility flags — the weakest configuration
 * in the estate (`herald`, `gh-events`, and `gh-office` are all flagless), so a
 * repo on a later date or with `nodejs_compat` is a superset and the list holds
 * there too. `workerd-globals.test.js` re-asserts all of it against the running
 * runtime, so a wrong entry fails CI instead of quietly widening `no-undef`.
 *
 * TO ADD A GLOBAL: put it here with its reason and let the test tell you whether
 * workerd agrees. Do NOT add a name because it "should" be there — that is the
 * exact reasoning this file was written to replace.
 */

export const WORKERD_GLOBALS = {
  // The fetch surface: every Worker's entry point and outbound calls.
  Response: 'readonly',
  Request: 'readonly',
  Headers: 'readonly',
  URL: 'readonly',
  URLSearchParams: 'readonly',
  fetch: 'readonly',
  FormData: 'readonly',
  // Bounding an outbound call. A Worker without a timeout is a Worker that
  // hangs on its slowest dependency.
  AbortController: 'readonly',
  AbortSignal: 'readonly',

  // Timers and scheduling.
  setTimeout: 'readonly',
  clearTimeout: 'readonly',
  setInterval: 'readonly',
  clearInterval: 'readonly',
  queueMicrotask: 'readonly',
  structuredClone: 'readonly',

  // WebCrypto: signing, HMAC, and key material.
  crypto: 'readonly',
  SubtleCrypto: 'readonly',
  CryptoKey: 'readonly',

  // Encoding. `atob`/`btoa` for base64 key material, TextEncoder/Decoder for
  // the byte conversions AES-GCM and HMAC need.
  atob: 'readonly',
  btoa: 'readonly',
  TextEncoder: 'readonly',
  TextDecoder: 'readonly',

  // Streams — response bodies, R2 objects, and the HTMLRewriter pipeline.
  ReadableStream: 'readonly',
  WritableStream: 'readonly',
  TransformStream: 'readonly',
  CompressionStream: 'readonly',
  DecompressionStream: 'readonly',
  Blob: 'readonly',
  File: 'readonly',

  // Events.
  Event: 'readonly',
  EventTarget: 'readonly',

  // Cloudflare-specific. `HTMLRewriter` and `WebSocketPair` exist in no other
  // runtime, which is what makes them useful as the test's runtime markers.
  HTMLRewriter: 'readonly',
  WebSocketPair: 'readonly',
  WebSocket: 'readonly',
  caches: 'readonly',

  // Diagnostics.
  console: 'readonly',
  performance: 'readonly',
  DOMException: 'readonly',
  // `navigator.userAgent` reports 'Cloudflare-Workers'; the test reads it to
  // prove it is running in workerd rather than Node.
  navigator: 'readonly',
};

/**
 * NOT WORKERD CLAIMS, AND DELIBERATELY NOT ASSERTED BY THE TEST.
 *
 * A repo's own tooling — `eslint.config.js`, vitest/astro/playwright configs,
 * `scripts/*.mjs` — runs under Node, not workerd, and needs these. Keeping them
 * in a separate export is what lets the test check `WORKERD_GLOBALS` strictly
 * without false failures from names that were never claims about the Worker.
 *
 * MEASURED, BECAUSE THE OBVIOUS ASSUMPTION IS WRONG: `process` and `Buffer` are
 * **undefined in workerd without `nodejs_compat`**. Do not move them up.
 */
export const NODE_TOOLING_GLOBALS = {
  process: 'readonly',
  Buffer: 'readonly',
};

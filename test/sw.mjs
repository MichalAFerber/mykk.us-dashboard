// What sw.js does with tabs that were open before a release. Exit 1 on any failure.
//
// Runs sw.js itself in Node with stand-ins for the browser's caches and tabs, so no
// request leaves this machine.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';

const source = readFileSync(join(process.cwd(), 'sw.js'), 'utf8');
const results = [];
const check = (name, ok, detail) => results.push([name, Boolean(ok), detail]);

// One browser: its caches last, and `start` runs the worker as if it had just been woken.
function browser(cacheNames, tabs) {
  const stores = new Map(cacheNames.map((name) => [name, new Map()]));
  const key = (request) => String(request.url || request);
  const open = async (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const store = stores.get(name);
    return {
      addAll: async () => {},
      match: async (request) => store.get(key(request))?.clone(),
      put: async (request, response) => { store.set(key(request), response); },
      delete: async (request) => store.delete(key(request)),
    };
  };
  for (const tab of tabs) tab.navigate = () => { tab.reloads = (tab.reloads || 0) + 1; return new Promise(() => {}); }; // it can take forever
  const start = () => {
    const handlers = {};
    const self = {
      addEventListener: (type, handler) => { handlers[type] = handler; },
      skipWaiting: async () => {},
      location: { origin: 'https://start.mykk.us' },
      clients: { claim: async () => {}, matchAll: async () => tabs.filter((t) => !t.closed), get: async (id) => tabs.find((t) => t.id === id && !t.closed) },
    };
    vm.runInNewContext(source, { self, caches: { open, keys: async () => [...stores.keys()], delete: async (name) => stores.delete(name) },
      fetch: async () => new Response('new'), Response, URL, Promise, setTimeout: (f) => setTimeout(f, 0) });
    return async (type, event = {}) => {
      const waits = [];
      handlers[type]?.({ ...event, waitUntil: (p) => waits.push(p), respondWith: (p) => waits.push(p) });
      const done = await Promise.race([Promise.all(waits).then(() => true), new Promise((r) => { setTimeout(r, 2000, false); })]);
      return done;
    };
  };
  return { start, stores };
}
const tab = (id, visibilityState) => ({ id, url: 'https://start.mykk.us/', visibilityState });
const opened = { request: { method: 'GET', mode: 'navigate', url: 'https://start.mykk.us/' } };

{
  const [hidden, visible] = [tab('a', 'hidden'), tab('b', 'visible')];
  const { start, stores } = browser(['mykk-shell-v1', 'mykk-runtime-v1'], [hidden, visible]);
  let send = start();
  const finished = await send('install') && await send('activate');
  check('release: a tab out of sight reloads at once', hidden.reloads === 1);
  check('release: the tab in use is left alone', !visible.reloads);
  check('release: activation doesn\'t wait for the reload', finished);
  check('release: the old caches go', ![...stores.keys()].some((name) => name.endsWith('-v1')), [...stores.keys()].join());
  await send('message');
  check('release: the tab in use is still left alone when tabs change', !visible.reloads);
  visible.visibilityState = 'hidden';
  send = start(); // the browser stops an idle worker and starts it again
  await send('message');
  check('release: it reloads once it is out of sight', visible.reloads === 1 && hidden.reloads === 1, `${visible.reloads} ${hidden.reloads}`);
  await send('message');
  await send('fetch', opened);
  check('release: each tab reloads only once', visible.reloads === 1 && hidden.reloads === 1, `${visible.reloads} ${hidden.reloads}`);
}
{
  const [left, closed] = [tab('a', 'visible'), tab('b', 'visible')];
  const { start } = browser(['mykk-shell-v1'], [left, closed]);
  const send = start();
  await send('install');
  await send('activate');
  left.visibilityState = 'hidden';
  closed.closed = true;
  await send('fetch', opened);
  check('release: opening a new tab reloads the one it covers', left.reloads === 1 && !closed.reloads);
}
{
  const first = tab('a', 'hidden');
  const send = browser([], [first]).start();
  await send('install');
  await send('activate');
  await send('message');
  check('first visit: nothing reloads', !first.reloads);
}

for (const [name, ok, detail] of results) console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || detail === undefined ? '' : `  (${detail})`}`);
const failed = results.filter(([, ok]) => !ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);

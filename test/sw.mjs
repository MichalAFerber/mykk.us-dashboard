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
let now = Date.parse('2026-01-05T12:00:00Z');
class Clock extends Date { static now() { return now; } }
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
      fetch: async () => new Response('new'), Response, URL, Promise, Date: Clock, setTimeout: (f) => setTimeout(f, 0) });
    return async (type, event = {}) => {
      const waits = [];
      handlers[type]?.({ source: { postMessage: (m) => replies.push(m) }, ...event, waitUntil: (p) => waits.push(p), respondWith: (p) => waits.push(p) });
      const done = await Promise.race([Promise.all(waits).then(() => true), new Promise((r) => { setTimeout(r, 2000, false); })]);
      return done;
    };
  };
  return { start, stores };
}
const replies = [];
const tab = (id, visibilityState) => ({ id, url: 'https://start.mykk.us/', visibilityState });
const opened = { request: { method: 'GET', mode: 'navigate', url: 'https://start.mykk.us/' } };

// New pages send a message every minute, and when the person changes tabs.
const minutes = async (send, n) => { for (let i = 0; i < n; i++) { now += 60000; await send('message'); } };

{
  const [hidden, visible] = [tab('a', 'hidden'), tab('b', 'visible')];
  const { start, stores } = browser(['mykk-shell-v1', 'mykk-runtime-v1'], [hidden, visible]);
  let send = start();
  const finished = await send('install') && await send('activate');
  check('release: activation finishes', finished);
  check('release: the old caches go', ![...stores.keys()].some((name) => name.endsWith('-v1')), [...stores.keys()].join());
  await send('fetch', opened);
  await minutes(send, 4);
  check('release: no tab reloads in the first minutes, since one may hold a half-typed form', !hidden.reloads && !visible.reloads);
  send = start(); // the browser stops an idle worker and starts it again
  await minutes(send, 2);
  check('release: a tab out of sight for five minutes reloads, and the one in use doesn\'t', hidden.reloads === 1 && !visible.reloads, `${hidden.reloads} ${visible.reloads}`);
  check('release: the pages are not told to stop while one is left', replies.length === 0);

  visible.visibilityState = 'hidden';
  await minutes(send, 3);
  visible.visibilityState = 'visible'; // back to it, to go on typing
  await minutes(send, 1);
  visible.visibilityState = 'hidden';
  await minutes(send, 4);
  check('release: going back to a tab starts its five minutes again', !visible.reloads);
  now += 3600000; // nobody was watching: it may have been used a second ago
  await send('message');
  check('release: so does an hour that nobody watched', !visible.reloads);
  await minutes(send, 6);
  check('release: then it reloads, once', visible.reloads === 1 && hidden.reloads === 1, `${visible.reloads} ${hidden.reloads}`);
  await send('message');
  check('release: and the pages can stop sending', replies.length > 0);
}
{
  const closed = tab('b', 'hidden');
  const { start } = browser(['mykk-shell-v1'], [closed]);
  const send = start();
  await send('install');
  await send('activate');
  closed.closed = true;
  await minutes(send, 7);
  check('release: a closed tab is forgotten', !closed.reloads);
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

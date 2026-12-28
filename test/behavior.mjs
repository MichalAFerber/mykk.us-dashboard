// What the dashboard does with a person's own data. Exit 1 on any failure.
//
// Serves the BUILT site (dist/, so run `bash build.sh` first) as start.mykk.us.
// NO REQUEST LEAVES THIS MACHINE: Google sign-in and Firestore are the stand-ins
// below, and everything else gets an empty answer. One browser context is one
// computer; two pages in a context are two tabs.
/* global settings, shortcuts, saveSettings, applySettings, openEditShortcut, updateIntegrationsVisibility, switchPage, addTodo, saveWidgetPositions, shortcutFolders, saveShortcutFolders, deletePage, planSync, defaultSettings, itemsIn, valuesSet */ // the page's own
import { chromium } from 'playwright';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const HOSTED = 'https://start.mykk.us';
const html = readFileSync(join(process.cwd(), 'dist', 'index.html'), 'utf8')
  // As build.sh does when the deploy has the real values.
  .replace(/apiKey: '[^']*'/, "apiKey: 'made-up'").replace(/projectId: '[^']*'/, "projectId: 'made-up'");
const PUSH_WAIT = 2600; // a save pushes 2 s later

// ---- The cloud: one document, with Firestore's own key order ----
let cloud = null;
let cloudVersion = 0;
const sorted = (v) => (Array.isArray(v) ? v.map(sorted)
  : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
const setCloud = (doc) => { cloud = doc && JSON.parse(JSON.stringify(doc)); cloudVersion++; };
const cloudNames = () => (cloud?.shortcuts || []).map((s) => s.name).join(',');

const FIREBASE = `(() => {
  const URL_ = 'https://cloud.test/doc';
  const listeners = [];
  let user = JSON.parse(localStorage.getItem('fake-user') || 'null');
  const setUser = (u) => { user = u; u ? localStorage.setItem('fake-user', JSON.stringify(u)) : localStorage.removeItem('fake-user'); listeners.forEach((f) => f(u)); };
  const read = async () => { const r = await fetch(URL_); if (!r.ok) throw new Error('unavailable'); return r.json(); };
  const snap = (doc) => ({ exists: !!doc, data: () => doc });
  const ref = { get: async () => snap((await read()).doc) };
  const db = {
    collection: () => ({ doc: () => ref }),
    async runTransaction(fn) {
      for (;;) {
        const { doc, version } = await read();
        let write = null;
        const result = await fn({ get: async () => snap(doc), set: (r, data, opts) => { write = { data, fields: opts.mergeFields }; } });
        if (!write) return result;
        const body = JSON.stringify({ version, doc: { ...doc, ...Object.fromEntries(write.fields.map((f) => [f, write.data[f]])) } });
        const res = await fetch(URL_, { method: 'POST', body });
        if (res.ok) return result;
      }
    },
  };
  const auth = { onAuthStateChanged: (f) => { listeners.push(f); setTimeout(() => f(user), 0); },
    signInWithPopup: async () => { setUser({ uid: localStorage.getItem('fake-uid') || 'u1', displayName: 'Ann Example', email: 'ann@example.test' }); return { user }; },
    signOut: async () => setUser(null) };
  window.firebase = { apps: [], initializeApp(o) { this.apps.push({ options: o }); return this.apps[0]; }, app() { return this.apps[0]; },
    auth: Object.assign(() => auth, { GoogleAuthProvider: function () {} }),
    firestore: Object.assign(() => db, { FieldValue: { serverTimestamp: () => Date.now() } }) };
})();`;

const browser = await chromium.launch({
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
  args: ['--host-resolver-rules=MAP * ~NOTFOUND'],
  ignoreDefaultArgs: ['--hide-scrollbars'], // people have scrollbars
});
const results = [];
const check = (name, ok, detail) => results.push([name, Boolean(ok), detail]);
const errors = [];

const RSS = { status: 'ok', items: [{ title: 'Made-up headline', link: 'https://news.example.test/1' }] };

// A computer: its own storage, its own answers to the page's questions.
async function computer({ store = {}, pro = null, version = '1.0.9', width = 1280, height = 800, now } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, serviceWorkers: 'block' });
  const pc = { context, asked: [], answer: true, offline: false, silent: false, delay: 0, feedServices: [], outside: [] };
  if (now) await context.clock.setFixedTime(new Date(now));
  await context.addInitScript(([data, active, ext]) => {
    if (location.origin !== 'https://start.mykk.us') return;
    if (!localStorage.getItem('seeded')) {
      localStorage.setItem('seeded', '1');
      for (const [k, v] of Object.entries(data)) localStorage.setItem(k, JSON.stringify(v));
    }
    if (active !== null) document.addEventListener('DOMContentLoaded', () => setTimeout(() => window.setPro(active), 0));
    window.setPro = (on) => document.dispatchEvent(new CustomEvent('mykk-extension-status',
      { detail: { installed: true, version: ext, subscription: { active: on, plan: on ? 'pro' : null } } }));
  }, [store, pro, version]);
  await context.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin === HOSTED) {
      return url.pathname === '/' ? route.fulfill({ contentType: 'text/html', body: html }) : route.fulfill({ status: 404 });
    }
    if (url.host === 'cloud.test') {
      const headers = { 'Access-Control-Allow-Origin': '*' };
      if (pc.offline) return route.abort();
      if (pc.silent) return; // no answer, ever
      if (pc.delay) await new Promise((r) => setTimeout(r, pc.delay));
      if (req.method() === 'POST') {
        const { doc, version } = JSON.parse(req.postData());
        if (version !== cloudVersion) return route.fulfill({ status: 409, headers });
        setCloud(doc);
        return route.fulfill({ status: 200, headers, body: '{}' });
      }
      return route.fulfill({ status: 200, headers, body: JSON.stringify({ doc: sorted(cloud), version: cloudVersion }) });
    }
    pc.outside.push(url.host);
    if (/rss2json|corsproxy|allorigins/.test(url.host)) {
      pc.feedServices.push(url.host);
      return route.fulfill({ contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(RSS) });
    }
    const type = { script: 'text/javascript', stylesheet: 'text/css' }[req.resourceType()];
    const body = url.pathname.endsWith('/firebase-app-compat.js') ? FIREBASE : '';
    return type ? route.fulfill({ contentType: type, body }) : route.fulfill({ status: 204 });
  });
  pc.tab = async ({ clock = false } = {}) => {
    const page = await context.newPage();
    if (clock) await page.clock.install(); // so that a test can skip a wait
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('dialog', (d) => { pc.asked.push(d.message()); return pc.answer ? d.accept() : d.dismiss(); });
    await page.goto(`${HOSTED}/`);
    await ready(page);
    return page;
  };
  return pc;
}
const ready = (page) => page.waitForFunction(() => document.getElementById('main-dashboard').style.visibility === '', null, { timeout: 15000 });
const mark = (id, name, extra = {}) => ({ id, name, url: `https://${name.toLowerCase()}.example.test/`, target: '_self', folder: null, ...extra });
const names = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('dashboard-shortcuts') || '[]').map((s) => s.name).join(','));
const shown = (page) => page.$$eval('#shortcuts-grid .shortcut-name', (els) => els.map((e) => e.textContent).join(','));
const status = (page) => page.evaluate(() => document.getElementById('cloud-sync-text').textContent);
const add = async (page, name) => {
  await page.evaluate(() => document.getElementById('add-shortcut-btn').click());
  await page.fill('#shortcut-name', name);
  await page.fill('#shortcut-url', `https://${name.toLowerCase()}.example.test/`);
  await page.click('#shortcut-form button[type=submit]');
};
const signIn = async (page) => {
  await page.evaluate(() => { document.getElementById('settings-btn').click(); document.getElementById('cloud-signin-btn').click(); });
  await page.waitForTimeout(400);
  await page.evaluate(() => document.getElementById('settings-back').click());
};
// The line on the page that says the two copies differ. Nothing if it's hidden.
const line = (page) => page.evaluate(() => { const el = document.getElementById('sync-notice'); return el && el.getClientRects().length ? el.querySelector('p').textContent : ''; });
const press = async (page, id) => { await page.evaluate((i) => document.getElementById(i)?.click(), id); await page.waitForTimeout(400); };
const until = async (fn, ms = 5000) => { for (let t = 0; t < ms; t += 100) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 100)); } return false; };
const cloudCopy = (...marks) => ({ settings: { theme: 'light', icsFeeds: [{ id: 'ics-1', name: 'Work', url: 'https://cal.example.test/a.ics', enabled: true }] }, shortcuts: marks, widgetPositions: {} });

// ---- Cloud sync: a sign-in pulls first, and nothing is replaced unasked ----
{
  setCloud(cloudCopy(mark(1, 'Work'), mark(2, 'Bank')));
  const pc = await computer();
  const page = await pc.tab();
  await signIn(page);
  check('sync: an unused computer gets the cloud copy at sign-in, with no question',
    await names(page) === 'Work,Bank' && await shown(page) === 'Work,Bank' && pc.asked.length === 0, `${await shown(page)} asked ${pc.asked}`);
  await add(page, 'Extra');
  check('sync: and its next change keeps the calendar feeds in the cloud',
    await until(() => cloudNames() === 'Work,Bank,Extra') && cloud.settings.icsFeeds.length === 1 && pc.asked.length === 0,
    `${cloudNames()} asked ${pc.asked}`);
  await page.reload(); await ready(page);
  await add(page, 'Later');
  check('sync: one computer on its own is never asked', await until(() => cloudNames().endsWith('Later')) && pc.asked.length === 0, pc.asked[0]);

  // Another computer pushes. This one hasn't pulled that yet.
  setCloud({ ...cloud, shortcuts: [...cloud.shortcuts, mark(9, 'Elsewhere')] });
  pc.answer = false;
  await add(page, 'Mine');
  await page.waitForTimeout(PUSH_WAIT);
  check('sync: a change made on another computer is not pushed over', cloudNames().endsWith('Elsewhere') && pc.asked.length === 0 && await line(page) !== '',
    `${cloudNames()} asked ${pc.asked.length}`);
  await press(page, 'sync-notice-pull');
  check('sync: Cancel keeps this computer\'s copy and says that sync is paused',
    (await names(page)).endsWith('Later,Mine') && (await status(page)).startsWith('Paused'), `${await names(page)} | ${await status(page)}`);
  await add(page, 'More');
  await page.waitForTimeout(PUSH_WAIT);
  check('sync: while paused, nothing is pushed and nobody is asked again', cloudNames().endsWith('Elsewhere') && pc.asked.length === 1);
  await press(page, 'cloud-push-btn');
  check('sync: Push asks before it replaces something this computer never had', cloudNames().endsWith('Elsewhere') && pc.asked.length === 2);
  await press(page, 'cloud-pull-btn');
  check('sync: Pull asks before it replaces something the cloud never had', (await names(page)).endsWith('More') && pc.asked.length === 3);
  pc.answer = true;
  await press(page, 'cloud-push-btn');
  check('sync: OK pushes', cloudNames().endsWith('Mine,More'), cloudNames());
  setCloud({ ...cloud, shortcuts: [...cloud.shortcuts, mark(8, 'Added')] });
  pc.asked.length = 0;
  await press(page, 'cloud-pull-btn');
  check('sync: Pull with nothing to lose here just pulls', (await names(page)).endsWith('More,Added') && pc.asked.length === 0, `${await names(page)} asked ${pc.asked}`);
  await page.evaluate(() => { settings.greetingName = 'Ann'; saveSettings(); });
  await press(page, 'cloud-push-btn');
  setCloud({ ...cloud, shortcuts: [mark(1, 'Newer')], settings: { ...cloud.settings, greetingName: 'Bea' } });
  await press(page, 'cloud-pull-btn');
  check('sync: Pull asks before bookmarks leave this computer, with both counts and their names', await names(page) === 'Newer' && pc.asked.length === 1 &&
    pc.asked[0].includes('This computer has 7 bookmarks; the cloud copy has 1.') && pc.asked[0].includes('7 bookmarks: Added, More, Mine, and 4 more'), pc.asked[0]);
  check('sync: that question names the settings it replaces too', /other settings/.test(pc.asked[0]), pc.asked[0]);

  pc.offline = true;
  await add(page, 'Offline');
  await page.waitForTimeout(PUSH_WAIT);
  const failed = await status(page);
  pc.offline = false;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  check('sync: a push that failed offline goes out when the connection returns',
    failed === 'Push failed' && await until(() => cloudNames() === 'Newer,Offline'), `${failed} | ${cloudNames()}`);
  await pc.context.close();
}
for (const ok of [false, true]) {
  setCloud(cloudCopy(mark(1, 'Work')));
  const pc = await computer({ store: { 'dashboard-shortcuts': [mark(1, 'Home')], 'dashboard-settings': { theme: 'dark' } } });
  pc.answer = ok;
  const page = await pc.tab();
  await signIn(page);
  await page.waitForTimeout(PUSH_WAIT);
  check(`sync: signing in where both have something asks once (${ok ? 'OK' : 'Cancel'})`,
    pc.asked.length === 1 && await names(page) === (ok ? 'Work' : 'Home') && cloudNames() === 'Work',
    `asked ${pc.asked.length}, here ${await names(page)}, cloud ${cloudNames()}`);
  check(`sync: and leaves the settings alone afterward (${ok ? 'OK' : 'Cancel'})`,
    await page.evaluate(() => settings.theme) === (ok ? 'light' : 'dark'));
  await pc.context.close();
}
{
  setCloud(cloudCopy(mark(1, 'Work')));
  const pc = await computer({ store: { 'fake-user': { uid: 'u1' }, 'dashboard-shortcuts': [mark(1, 'Home')] } });
  pc.answer = false;
  const page = await pc.tab();
  await add(page, 'New');
  await page.waitForTimeout(PUSH_WAIT);
  check('sync: someone already signed in before this version chooses before the first push',
    cloudNames() === 'Work' && await names(page) === 'Home,New' && pc.asked.length === 0 && await line(page) !== '', cloudNames());
  await pc.context.close();
}
{
  setCloud(null);
  const pc = await computer({ store: { 'dashboard-settings': { iframeWidgets: [{ id: 'iframe-1', name: 'A', url: '', enabled: true }], widgetSizes: { 'iframe-1': { cols: 3, rows: 3 } } } } });
  const page = await pc.tab();
  await signIn(page);
  await add(page, 'First');
  const pushed = await until(() => cloud?.settings?.widgetSizes?.['iframe-1']);
  await page.evaluate(() => { settings.iframeWidgets = []; delete settings.widgetSizes['iframe-1']; saveSettings(); });
  check('sync: a removed widget leaves the cloud too', pushed && await until(() => !cloud.settings.widgetSizes['iframe-1']) && pc.asked.length === 0);
  await pc.context.close();
}

{
  setCloud(null);
  const pc = await computer({ store: { 'fake-user': { uid: 'u1' } } });
  const [a, b] = [await pc.tab(), await pc.tab()];
  await a.evaluate(() => { settings.greetingName = 'Ann'; saveSettings(); });
  await until(() => cloud?.settings?.greetingName === 'Ann');
  await add(b, 'FromB');
  check('sync: a second tab doesn\'t push its older settings', await until(() => cloudNames().includes('FromB')) &&
    cloud.settings.greetingName === 'Ann' && pc.asked.length === 0, JSON.stringify([cloudNames(), cloud?.settings?.greetingName, pc.asked]));
  await pc.context.close();
}

{
  setCloud(null);
  const pc = await computer({ store: { 'fake-user': { uid: 'u1' } } });
  const page = await pc.tab();
  await add(page, 'One');
  await until(() => cloudNames().endsWith('One'));
  await page.evaluate(() => localStorage.setItem('dashboard-widget-grid-v2', '{"date":'));
  await add(page, 'Two');
  await page.waitForTimeout(PUSH_WAIT);
  check('sync: a damaged saved layout shows a sync error and leaves the cloud alone',
    await status(page) === 'Sync error' && cloudNames().endsWith('One'), `${await status(page)} | ${cloudNames()}`);
  await page.evaluate(() => localStorage.removeItem('dashboard-widget-grid-v2'));
  await add(page, 'Three');
  check('sync: and sync goes on once the layout is readable again', await until(() => cloudNames().endsWith('One,Two,Three')) &&
    await until(async () => await status(page) === 'Synced just now'), `${await status(page)} | ${cloudNames()}`);
  await pc.context.close();
}

// ---- Nothing goes missing, and nobody is asked when nothing would ----
const signedIn = { 'fake-user': { uid: 'u1' } };
const feed = (name) => ({ id: `rss-${name}`, name, url: '', enabled: true });
const feeds = (page) => page.evaluate(() => settings.rssFeeds.map((f) => f.name).join(','));
{
  // Another computer adds a dashboard page, which becomes the open one.
  setCloud(null);
  const pc = await computer({ pro: true, store: { ...signedIn, 'dashboard-shortcuts': [mark(1, 'One')], 'dashboard-settings': { rssFeeds: [feed('Home')] }, 'dashboard-widget-grid-v2': { search: { col: 1, row: 9 } } } });
  const page = await pc.tab();
  await add(page, 'Two');
  await until(() => cloudNames() === 'One,Two');
  const pages = [{ id: 'default', name: 'Home' }, { id: 'p2', name: 'Work' }];
  setCloud({ ...cloud, widgetPositions: {}, settings: { ...cloud.settings, pages, activePage: 'p2', rssFeeds: [feed('Work')] } });
  await press(page, 'cloud-pull-btn');
  const pulled = await feeds(page);
  check('sync: a pulled layout replaces the one on screen', await page.evaluate(() => document.querySelector('[data-widget="search"]').style.gridRowStart) === '');
  await page.evaluate(() => switchPage('default'));
  check('sync: a pull that brings another dashboard page keeps this one', pulled === 'Work' && await feeds(page) === 'Home' && pc.asked.length === 0 &&
    await page.evaluate(() => JSON.parse(localStorage.getItem('dashboard-widget-grid-v2')).search?.row === 9), `${pulled} then ${await feeds(page)}, asked ${pc.asked}`);
  await pc.context.close();
}
{
  // Main merged into the cloud copy, so it can still hold the size of a widget long gone.
  setCloud({ settings: { theme: 'light', widgetSizes: { 'iframe-9': { cols: 3, rows: 3 } } }, shortcuts: [mark(1, 'One')], widgetPositions: {} });
  const pc = await computer({ store: { ...signedIn, 'dashboard-shortcuts': [mark(1, 'One')], 'dashboard-settings': { theme: 'light' } } });
  const page = await pc.tab();
  await page.waitForTimeout(400);
  await add(page, 'Two');
  check('sync: the first change after this version is sent with no question', await until(() => cloudNames() === 'One,Two') && pc.asked.length === 0, pc.asked[0]);
  await add(page, 'Closing');
  await page.close();
  const again = await pc.tab({ clock: true });
  check('sync: a change left unsent by a closed page is sent when it opens again', await until(() => cloudNames() === 'One,Two,Closing') && pc.asked.length === 0, cloudNames());

  pc.offline = true;
  await add(again, 'Retried');
  await again.clock.runFor(PUSH_WAIT);
  const failed = await until(async () => await status(again) === 'Push failed');
  pc.offline = false;
  await again.clock.runFor(31000);
  check('sync: a failed push is tried again without waiting for the browser to go offline and back', failed && await until(() => cloudNames().endsWith('Retried')), cloudNames());

  pc.silent = true;
  await add(again, 'Unanswered');
  await again.clock.runFor(PUSH_WAIT);
  await again.waitForTimeout(300);
  await again.clock.runFor(21000);
  const gaveUp = await until(async () => await status(again) === 'Push failed');
  pc.silent = false;
  await add(again, 'After');
  await again.clock.runFor(PUSH_WAIT);
  check('sync: a request with no answer doesn\'t hold up the next one', gaveUp && await until(() => cloudNames().endsWith('Unanswered,After')), cloudNames());
  await again.evaluate(() => { document.querySelector('[data-widget="search"]').style.gridColumnStart = 2; document.querySelector('[data-widget="search"]').style.gridRowStart = 7; saveWidgetPositions(); });
  await again.clock.runFor(PUSH_WAIT);
  check('sync: moving a widget is sent too', await until(() => cloud.widgetPositions.search?.row === 7), JSON.stringify(cloud.widgetPositions));

  setCloud({ ...cloud, shortcuts: [] });
  pc.answer = false;
  await add(again, 'More');
  await again.clock.runFor(PUSH_WAIT);
  await until(() => line(again));
  await press(again, 'sync-notice-pull');
  check('sync: the question gives both counts when the cloud copy has no bookmarks', pc.asked.length === 1 &&
    pc.asked[0].includes('This computer has 7 bookmarks; the cloud copy has 0.'), pc.asked[0]);
  await pc.context.close();
}
{
  setCloud(null);
  const pc = await computer();
  const page = await pc.tab();
  await signIn(page);
  await page.evaluate(() => { settings.widgetSizes.search.cols = 9; saveSettings(); });
  await until(() => cloud?.settings.widgetSizes.search.cols === 9);
  await page.reload(); await ready(page);
  await add(page, 'First');
  check('sync: a first change to a widget\'s size leads to no question later', await until(() => cloudNames().endsWith('First')) && pc.asked.length === 0, pc.asked[0]);
  await pc.context.close();
}
for (const [what, store] of [['text', 'oops'], ['a list with a gap', [null, mark(1, 'Kept')]]]) {
  setCloud({ settings: { theme: 'light' }, shortcuts: store, widgetPositions: {} });
  const pc = await computer({ store: { 'dashboard-shortcuts': [mark(1, 'One')], 'dashboard-settings': { theme: 'dark', bgColor: '#123456' } } });
  const page = await pc.tab();
  await signIn(page);
  await page.reload();
  const opens = await ready(page).then(() => true, () => false);
  check(`sync: a cloud copy whose bookmarks are ${what} can't stop the page from opening`, opens && await shown(page) === (store === 'oops' ? 'One' : 'Kept'), opens && await shown(page));
  await pc.context.close();
}
{
  // A pull replaces the list while a bookmark is being edited.
  setCloud(null);
  const pc = await computer({ store: { ...signedIn, 'dashboard-shortcuts': [mark(1, 'One'), mark(2, 'Two')] } });
  const page = await pc.tab();
  await add(page, 'Three');
  await until(() => cloudNames() === 'One,Two,Three');
  setCloud({ ...cloud, shortcuts: [mark(1, 'CloudOne'), mark(2, 'CloudTwo')] });
  await add(page, 'Four');
  await until(() => line(page));
  await page.evaluate(() => openEditShortcut(2));
  await press(page, 'sync-notice-pull');
  await page.fill('#shortcut-name', 'Renamed');
  await page.click('#shortcut-form button[type=submit]');
  check('sync: an open form never saves over a different bookmark', await names(page) === 'CloudOne,CloudTwo,Renamed', await names(page));
  await pc.context.close();
}
for (const yes of [false, true]) {
  // One browser, two accounts.
  setCloud(null);
  const pc = await computer({ store: { ...signedIn, 'dashboard-settings': { weatherApiKey: 'made-up-key' } } });
  const page = await pc.tab();
  await add(page, 'Private');
  await until(() => cloudNames().endsWith('Private'));
  await press(page, 'cloud-signout-btn');
  await page.evaluate(() => localStorage.setItem('fake-uid', 'u2'));
  setCloud(null); // the second account has none
  pc.answer = yes;
  await signIn(page);
  await add(page, 'Next');
  await page.waitForTimeout(PUSH_WAIT);
  check(`accounts: a second account gets this computer's copy only after a yes (${yes ? 'OK' : 'Cancel'})`, pc.asked.length === 1 &&
    pc.asked[0].includes('last used with another account') && (yes ? cloudNames().endsWith('Private,Next') : cloud === null), cloudNames() + ' asked ' + pc.asked);
  await pc.context.close();
}

// ---- What a second reader found ----
{
  // Somebody adds a bookmark and goes on to type a search. A space or Enter would press OK.
  setCloud(null);
  const pc = await computer({ store: { ...signedIn, 'dashboard-shortcuts': [mark(1, 'One')] } });
  const page = await pc.tab();
  await add(page, 'Two');
  await until(() => cloudNames() === 'One,Two');
  setCloud({ ...cloud, shortcuts: [mark(1, 'One'), mark(9, 'Elsewhere')] });
  await add(page, 'Mine');
  await page.click('#search-input');
  await page.keyboard.type('weather in boston', { delay: 200 });
  await page.waitForTimeout(500);
  check('typing: no question opens by itself after an edit', pc.asked.length === 0 && await names(page) === 'One,Two,Mine' && cloudNames() === 'One,Elsewhere', `${await names(page)} asked ${pc.asked}`);
  check('typing: a line on the page says that the copies differ', await line(page) === 'This computer and your cloud copy are different. Choose Push or Pull.', await line(page));
  pc.answer = false;
  await press(page, 'sync-notice-pull');
  check('typing: its Pull button asks, and names what goes', pc.asked.length === 1 && pc.asked[0].includes('2 bookmarks: Mine, Two') && await line(page) === '' &&
    (await status(page)).startsWith('Paused'), pc.asked[0]);

  // The answer to a button can be slow, and typing has begun again by then.
  pc.asked.length = 0;
  pc.answer = true;
  pc.delay = 1500;
  await press(page, 'cloud-pull-btn');
  await page.click('#search-input');
  await page.keyboard.type('weather in boston', { delay: 120 });
  await page.waitForTimeout(500);
  check('typing: nor when the answer to Pull comes late', pc.asked.length === 0 && await names(page) === 'One,Two,Mine' && await line(page) !== '', `${await names(page)} asked ${pc.asked}`);
  pc.delay = 0;
  await press(page, 'sync-notice-pause');
  check('typing: the line\'s Pause sync button pauses it', (await status(page)).startsWith('Paused') && await line(page) === '');
  await pc.context.close();
}
{
  setCloud(null);
  const pc = await computer({ store: { ...signedIn, 'dashboard-shortcuts': [mark(1, 'One')] } });
  const page = await pc.tab({ clock: true });
  await add(page, 'Two');
  await page.clock.runFor(PUSH_WAIT);
  await until(() => cloudNames() === 'One,Two');
  pc.offline = true;
  await press(page, 'cloud-push-btn');
  await until(async () => await status(page) === 'Push failed');
  setCloud({ ...cloud, shortcuts: [mark(9, 'Elsewhere')] });
  pc.offline = false;
  await page.clock.runFor(31000);
  await page.waitForTimeout(400);
  check('typing: nor when a failed Push is tried again', pc.asked.length === 0 && cloudNames() === 'Elsewhere' && await line(page) !== '', `${cloudNames()} asked ${pc.asked}`);
  await pc.context.close();
}
{
  setCloud(null);
  const pages = [{ id: 'default', name: 'Home' }, { id: 'p2', name: 'Work' }];
  const pc = await computer({ pro: true, store: { ...signedIn, 'dashboard-shortcuts': [mark(1, 'One')], 'dashboard-page-p2': { widgetVisibility: { rssFeeds: [feed('OnWork')] } },
    'dashboard-settings': { pages, rssFeeds: [feed('OnHome')], customCss: '.a { color: red }', weatherApiKey: 'made-up-key' }, 'dashboard-widget-grid-v2': { search: { col: 1, row: 9 } } } });
  let page = await pc.tab();
  await add(page, 'Two');
  await until(() => cloudNames() === 'One,Two');
  pc.answer = false;
  await press(page, 'reset-defaults');
  const asked = pc.asked[0] || '';
  check('reset: the question names all that goes', ['2 RSS feeds: OnWork, OnHome', '1 dashboard page: Work', 'the widget layout', 'custom CSS', 'saved keys'].every((what) => asked.includes(what)), asked);
  check('reset: Cancel changes nothing', await feeds(page) === 'OnHome');
  pc.answer = true;
  const reloaded = page.waitForEvent('load');
  await press(page, 'reset-defaults');
  await reloaded; await ready(page);
  await page.waitForTimeout(PUSH_WAIT);
  await add(page, 'Three');
  await page.waitForTimeout(PUSH_WAIT);
  check('reset: the cloud copy stays as it was', cloudNames() === 'One,Two' && cloud.settings.rssFeeds.length === 1 && await feeds(page) === '' && await line(page) !== '', `${cloudNames()} ${await line(page)}`);
  await press(page, 'cloud-signout-btn');
  await signIn(page);
  await page.waitForTimeout(PUSH_WAIT);
  check('reset: and signing in again doesn\'t change that', cloudNames() === 'One,Two' && cloud.settings.rssFeeds.length === 1 && await feeds(page) === '', cloudNames());
  pc.asked.length = 0;
  await press(page, 'sync-notice-pull');
  check('reset: Pull brings it all back', await feeds(page) === 'OnHome' && await page.evaluate(() => settings.weatherApiKey) === 'made-up-key' && pc.asked.length === 1 && pc.asked[0].includes('1 bookmark: Three'), pc.asked[0]);
  await pc.context.close();
}
{
  // Reset in one tab, while the other one's change is on its way to the cloud.
  setCloud(null);
  const pc = await computer({ store: { ...signedIn, 'dashboard-shortcuts': [mark(1, 'One')], 'dashboard-settings': { rssFeeds: [feed('Mine')] } } });
  const [a, b] = [await pc.tab(), await pc.tab()];
  await add(a, 'Two');
  await until(() => cloudNames() === 'One,Two');
  pc.delay = 1500;
  await add(a, 'Three');
  await a.waitForTimeout(4000);
  const reloaded = b.waitForEvent('load');
  await press(b, 'reset-defaults');
  await reloaded; await ready(b);
  await until(() => cloudNames() === 'One,Two,Three');
  await b.waitForTimeout(500);
  pc.delay = 0;
  await add(b, 'Four');
  await b.waitForTimeout(PUSH_WAIT);
  check('reset: a push already on its way doesn\'t undo that', cloudNames() === 'One,Two,Three' && cloud.settings.rssFeeds.length === 1, `${cloudNames()} ${cloud.settings.rssFeeds.length}`);
  await pc.context.close();
}
{
  // The cloud copy holds one dashboard page. This one was rearranged here, and an older one comes back.
  setCloud(null);
  const pages = [{ id: 'default', name: 'Home' }, { id: 'p2', name: 'Work' }];
  const pc = await computer({ pro: true, store: { ...signedIn, 'dashboard-shortcuts': [mark(1, 'One')], 'dashboard-settings': { pages } } });
  const page = await pc.tab();
  await page.evaluate(() => switchPage('p2'));
  await page.evaluate(() => { document.querySelector('[data-widget="search"]').style.gridColumnStart = 1; document.querySelector('[data-widget="search"]').style.gridRowStart = 30; saveWidgetPositions(); });
  await until(() => cloud?.widgetPositions.search?.row === 30);
  await page.evaluate(() => switchPage('default'));
  await until(() => cloud.settings.activePage === 'default');
  setCloud({ ...cloud, settings: { ...cloud.settings, activePage: 'p2' }, widgetPositions: { search: { col: 1, row: 3 } }, shortcuts: [mark(1, 'One'), mark(2, 'Added')] });
  pc.answer = false;
  await press(page, 'cloud-pull-btn');
  check('pages: Pull asks before it replaces another dashboard page\'s layout', pc.asked.length === 1 && pc.asked[0].includes('the widget layout'), pc.asked[0]);
  await pc.context.close();
}
{
  setCloud(null);
  const pc = await computer({ store: signedIn });
  const page = await pc.tab();
  await add(page, 'One');
  await until(() => cloudNames().endsWith('One'));
  await page.evaluate(() => document.getElementById('settings-btn').click());
  await page.keyboard.press('Escape');
  await page.evaluate(() => document.getElementById('theme-toggle-btn').click());
  await add(page, 'Two');
  check('settings: sync goes on after Esc closes Settings', await until(() => cloudNames().endsWith('One,Two')) && pc.asked.length === 0, cloudNames());
  await page.evaluate(() => { document.getElementById('settings-btn').click(); settings.greetingName = 'Ann'; });
  await page.keyboard.press('Escape');
  check('settings: Esc asks about unsaved changes, as Back does', pc.asked.length === 1 && pc.asked[0].includes('unsaved changes') && await page.evaluate(() => JSON.parse(localStorage.getItem('dashboard-settings')).greetingName) === 'Ann', pc.asked[0]);
  await pc.context.close();
}
for (const how of ['deleted in the other tab', 'missing from a pulled copy']) {
  setCloud(null);
  const pages = [{ id: 'default', name: 'Home' }, { id: 'p2', name: 'Work' }];
  const pc = await computer({ pro: true, store: { ...signedIn, 'dashboard-shortcuts': [mark(1, 'One')], 'dashboard-settings': { pages, rssFeeds: [feed('OnHome')] }, 'dashboard-page-p2': { widgetVisibility: { rssFeeds: [feed('OnWork')] } } } });
  const [a, b] = [await pc.tab(), await pc.tab()];
  await add(a, 'Two');
  await until(() => cloudNames() === 'One,Two');
  const home = cloud;
  await b.evaluate(() => switchPage('p2'));
  await until(() => cloud.settings.activePage === 'p2');
  if (how.startsWith('deleted')) await a.evaluate(() => deletePage('p2'));
  else { setCloud({ ...home, settings: { ...home.settings, pages: [pages[0]] } }); await press(a, 'cloud-pull-btn'); }
  await b.evaluate(() => { settings.greetingName = 'Ann'; saveSettings(); });
  await b.waitForTimeout(600);
  const open = await b.evaluate(() => { const s = JSON.parse(localStorage.getItem('dashboard-settings')); return [s.activePage, s.greetingName, s.rssFeeds.map((f) => f.name).join(), settings.activePage].join(' '); });
  check(`pages: an open page ${how} gives way to Home`, open === 'default Ann OnHome default', open);
  await pc.context.close();
}
{
  // Two people, one browser. The second one's cloud copy opens on a page of its own.
  setCloud(null);
  const pc = await computer({ pro: true, store: { ...signedIn, 'dashboard-shortcuts': [mark(1, 'One')], 'dashboard-settings': { rssFeeds: [feed('Hers')] } } });
  const [page, other] = [await pc.tab(), await pc.tab()];
  await add(page, 'Two');
  await until(() => cloudNames() === 'One,Two');
  await press(page, 'cloud-signout-btn');
  await page.evaluate(() => localStorage.setItem('fake-uid', 'u2'));
  setCloud({ settings: { pages: [{ id: 'default', name: 'Home' }, { id: 'p9', name: 'Club' }], activePage: 'p9', rssFeeds: [feed('His')] }, shortcuts: [mark(1, 'His')], widgetPositions: {} });
  await signIn(page);
  check('accounts: the question names the first person\'s feeds', pc.asked.length === 1 && pc.asked[0].includes('1 RSS feed: Hers'), pc.asked[0]);
  await page.evaluate(() => switchPage('default'));
  await page.waitForTimeout(PUSH_WAIT);
  await other.evaluate(() => { settings.greetingName = 'Bob'; saveSettings(); });
  await page.waitForTimeout(PUSH_WAIT);
  check('accounts: and they don\'t reach the second person\'s dashboard or cloud copy', !(await feeds(page)).includes('Hers') && !(await feeds(other)).includes('Hers') && !JSON.stringify(cloud).includes('Hers'), JSON.stringify(cloud.settings.rssFeeds));
  await pc.context.close();
}
{
  // The first person signed in, but never chose Push or Pull.
  setCloud(cloudCopy(mark(1, 'Work')));
  const pc = await computer({ store: { 'dashboard-shortcuts': [mark(1, 'Hers')] } });
  const page = await pc.tab();
  pc.answer = false;
  pc.delay = 1000;
  await signIn(page);
  await page.keyboard.press('a'); // so the question becomes the line
  await until(() => line(page));
  pc.delay = 0;
  await press(page, 'cloud-signout-btn');
  await page.evaluate(() => { localStorage.setItem('fake-uid', 'u2'); });
  setCloud(null);
  pc.asked.length = 0;
  await signIn(page);
  await add(page, 'More');
  await page.waitForTimeout(PUSH_WAIT);
  check('accounts: a second person is asked even if the first never synced', cloud === null && pc.asked.length === 1 && pc.asked[0].includes('last used with another account'), `${cloudNames()} asked ${pc.asked}`);
  await pc.context.close();
}
{
  setCloud(cloudCopy(mark(1, 'Work')));
  const pc = await computer();
  const page = await pc.tab();
  await add(page, 'Recipe');
  pc.answer = false;
  await signIn(page);
  check('sync: a new computer\'s question names the person\'s own bookmark, not the built-in ones', pc.asked.length === 1 && /bookmarks?: Recipe/.test(pc.asked[0]), pc.asked[0]);
  await pc.context.close();
}
{
  setCloud(cloudCopy(mark(1, 'Work')));
  const pc = await computer();
  const page = await pc.tab();
  await page.evaluate(() => { document.getElementById('theme-toggle-btn').click(); document.getElementById('theme-toggle-btn').click(); });
  await signIn(page);
  check('sync: a new computer with nothing of its own is not asked', pc.asked.length === 0 && await names(page) === 'Work', pc.asked[0]);
  await pc.context.close();
}
{
  setCloud(cloudCopy(mark(1, 'Work')));
  const pc = await computer({ store: { 'dashboard-settings': { rssFeeds: [feed('Mine')] } } });
  const page = await pc.tab();
  pc.answer = false;
  await signIn(page);
  check('sync: a question about something else names the built-in bookmarks too', pc.asked.length === 1 && pc.asked[0].includes('1 RSS feed: Mine') && pc.asked[0].includes('6 bookmarks: '), pc.asked[0]);
  await pc.context.close();
}
{
  setCloud(null);
  const pc = await computer({ store: { ...signedIn, 'dashboard-shortcuts': [mark(1, 'One'), mark(2, 'Wiki')] } });
  const page = await pc.tab();
  await add(page, 'Three');
  await until(() => cloudNames() === 'One,Wiki,Three');
  await page.evaluate(() => openEditShortcut(2));
  setCloud({ ...cloud, shortcuts: [mark(1, 'One'), mark(2, 'Wiki', { url: 'https://other.example.test/' }), mark(3, 'Three')] });
  await press(page, 'cloud-pull-btn');
  await page.fill('#shortcut-name', 'Renamed');
  await page.click('#shortcut-form button[type=submit]');
  check('sync: nor over one with the same name and another address', await names(page) === 'One,Wiki,Three,Renamed', await names(page));

  await page.evaluate(() => { // Fill the store to its last character.
    let fill = 'x'.repeat(4000000);
    for (let step = 2000000; step >= 1; step = Math.floor(step / 2)) for (;;) { try { localStorage.setItem('filler', fill + 'x'.repeat(step)); fill += 'x'.repeat(step); } catch { break; } }
  });
  pc.asked.length = 0;
  await add(page, 'Full');
  await page.click('#shortcut-form button[type=submit]');
  const told = pc.asked.slice();
  await page.evaluate(() => localStorage.removeItem('filler'));
  await page.click('#shortcut-form button[type=submit]');
  check('bookmarks: with a full browser store, each press says it wasn\'t saved', told.length === 2 && /wasn't saved/.test(told[0]), told.join(' | '));
  check('bookmarks: and it is saved once when there is room', await names(page) === 'One,Wiki,Three,Renamed,Full', await names(page));
  await pc.context.close();
}
{
  // Settings is open while another tab adds a feed, and this tab saves before the person discards.
  setCloud(null);
  const pc = await computer({ store: { 'dashboard-settings': { rssFeeds: [feed('Old')] } } });
  const [a, b] = [await pc.tab(), await pc.tab()];
  await a.evaluate(() => document.getElementById('settings-btn').click());
  await b.evaluate((f) => { settings.rssFeeds.push(f); saveSettings(); }, feed('FromB'));
  await a.evaluate(() => { document.getElementById('theme-toggle-btn').click(); settings.greetingName = 'No'; });
  pc.answer = false;
  await press(a, 'settings-back');
  await a.evaluate(() => { settings.pageTitle = 'Mine'; saveSettings(); });
  const kept = await a.evaluate(() => { const s = JSON.parse(localStorage.getItem('dashboard-settings')); return [s.rssFeeds.map((f) => f.name).join(), s.greetingName].join(' '); });
  check('settings: discarding a change keeps what another tab saved', kept === 'Old,FromB ', kept);
  await pc.context.close();
}
{
  setCloud(null);
  const pc = await computer({ store: signedIn });
  const [a, b] = [await pc.tab(), await pc.tab()];
  await a.evaluate(() => { settings.stockSymbols = 'AAPL,GOOGL,MSFT,AMZN,IBM'; saveSettings(); });
  await b.evaluate(() => { settings.stockSymbols = 'AAPL,MSFT,AMZN,KO'; saveSettings(); });
  const symbols = await b.evaluate(() => JSON.parse(localStorage.getItem('dashboard-settings')).stockSymbols);
  check('tabs: a stock symbol added in each tab', symbols === 'AAPL,MSFT,AMZN,KO,IBM', symbols);
  const ms = await a.evaluate(() => {
    const copy = (n) => ({ settings, widgetPositions: {}, shortcuts: Array.from({ length: 1000 }, (_, i) => ({ id: i, name: `Name ${i}`, url: `https://site${i}.example.test/${n}` })) });
    const [mine, theirs] = [copy(''), copy('')];
    theirs.shortcuts[5].name = 'Changed';
    const start = performance.now();
    planSync('edit', mine, theirs, { uid: 'u1', owner: 'u1' });
    return performance.now() - start;
  });
  check('sync: comparing 1,000 bookmarks doesn\'t freeze the page', ms < 500, `${Math.round(ms)} ms`);
  await pc.context.close();
}

// ---- A third reading ----
{
  // Another computer changed the cloud copy. Here, the theme goes back to the built-in one.
  setCloud(null);
  const pc = await computer({ store: { ...signedIn, 'dashboard-shortcuts': [mark(1, 'One')], 'dashboard-settings': { theme: 'light' } } });
  const page = await pc.tab();
  await add(page, 'Two');
  await until(() => cloudNames() === 'One,Two');
  setCloud({ ...cloud, shortcuts: [...cloud.shortcuts, mark(9, 'Elsewhere')] });
  await page.evaluate(() => document.getElementById('theme-toggle-btn').click());
  check('defaults: the line comes up when the theme is put back', await until(() => line(page)));
  pc.answer = false;
  await press(page, 'cloud-pull-btn');
  check('defaults: and Pull asks before it undoes that', pc.asked.length === 1 && pc.asked[0].includes('other settings'), pc.asked[0]);

  // The same for the rest, by asking the page what it would do. `was` is the last sync.
  const wrong = await page.evaluate(() => {
    const [f1, f2] = ['A', 'B'].map((name) => ({ id: `rss-${name}`, name, url: '', enabled: true }));
    const [home, work] = [{ id: 'default', name: 'Home' }, { id: 'p2', name: 'Work' }];
    const same = 'other settings';
    const cases = [
      [{ greetingName: 'Ann' }, { greetingName: '' }, same],
      [{ searchEngine: 'bing' }, { searchEngine: 'google' }, same],
      [{ showQuotes: false }, { showQuotes: true }, same],
      [{ customCss: 'x{}' }, { customCss: '' }, 'custom CSS'],
      [{ widgetSizes: { search: { cols: 12, rows: 3 } } }, { widgetSizes: { search: defaultSettings.widgetSizes.search } }, 'the widget layout'],
      [{ rssFeeds: [f1, f2] }, { rssFeeds: [f2, f1] }, 'the order of the RSS feeds'],
      [{ pages: [home, work] }, { pages: [work, home] }, 'the order of the dashboard pages'],
    ];
    const copy = (changes, ...names) => ({ settings: { ...defaultSettings, ...changes }, widgetPositions: {}, shortcuts: names.map((name, id) => ({ id, name, url: `https://${name}.example.test/` })) });
    const out = [];
    for (const [was, now, named] of cases) {
      const last = copy(was, 'one');
      const record = { uid: 'u1', owner: 'u1', base: { print: 'an older copy', items: itemsIn(last), page: 'default', set: valuesSet(last) } };
      const pull = planSync('pull', copy(now, 'one'), copy(was, 'one', 'two'), record);
      if (!(pull.question || '').includes(named)) out.push(`Pull would undo ${Object.keys(now)}`);
      const edit = planSync('edit', copy(was, 'one', 'two'), copy(now, 'one'), record);
      if (edit.act === 'push') out.push(`an edit would push over ${Object.keys(now)}`);
      // A record from a version that didn't keep what was set: nobody knows, so ask.
      const old = { ...record, base: { ...record.base, set: undefined } };
      if (!(planSync('pull', copy(now, 'one'), copy(was, 'one', 'two'), old).question || '').includes(named)) out.push(`with an old record, Pull would undo ${Object.keys(now)}`);
      // The other computer did it on a page that wasn't open here at the last sync.
      if (was.pages || 'greetingName' in was || 'searchEngine' in was || 'customCss' in was) continue;
      const { rssFeeds = [], showQuotes = true, widgetSizes = {} } = was;
      localStorage.setItem('dashboard-page-p2', JSON.stringify({ widgetPositions: {}, widgetSizes, widgetVisibility: { rssFeeds, showQuotes } }));
      const elsewhere = planSync('edit', copy({ pages: [home, work] }, 'one', 'two'), copy({ pages: [home, work], activePage: 'p2', ...now }, 'one'), { ...record, base: { ...record.base, items: itemsIn(copy({ pages: [home, work] }, 'one')), set: [] } });
      if (elsewhere.act === 'push') out.push(`an edit would push over ${Object.keys(now)} on another page`);
    }
    return out;
  });
  check('defaults: the same for other settings, a widget\'s size, and the order of feeds and pages', !wrong.length, wrong.join('; '));
  await pc.context.close();
}
{
  // Another computer changed settings. Here, the person only opens another dashboard page.
  setCloud(null);
  const pages = [{ id: 'default', name: 'Home' }, { id: 'p2', name: 'Work' }];
  const pc = await computer({ pro: true, store: { ...signedIn, 'dashboard-shortcuts': [mark(1, 'One')], 'dashboard-settings': { pages },
    'dashboard-page-p2': { widgetVisibility: { showGreeting: false } } } });
  const page = await pc.tab();
  await add(page, 'Two');
  await until(() => cloudNames() === 'One,Two');
  const { settings } = cloud;
  setCloud({ ...cloud, settings: { ...settings, theme: 'light', showQuotes: false, weatherApiKey: 'made-up', widgetSizes: { ...settings.widgetSizes, search: { cols: 9, rows: 3 } } } });
  await page.evaluate(() => switchPage('p2'));
  await page.waitForTimeout(PUSH_WAIT);
  check('defaults: no line when this computer changed nothing', await line(page) === '' && cloud.settings.theme === 'light', await line(page));
  await press(page, 'cloud-pull-btn');
  check('defaults: and Pull takes the other computer\'s changes unasked', pc.asked.length === 0 && await page.evaluate(() => settings.theme) === 'light', pc.asked[0]);
  await pc.context.close();
}
{
  // Another computer opened a dashboard page that this one has never seen.
  setCloud(null);
  const pages = [{ id: 'default', name: 'Home' }];
  const pc = await computer({ pro: true, store: { ...signedIn, 'dashboard-shortcuts': [mark(1, 'One')], 'dashboard-settings': { pages } } });
  const page = await pc.tab();
  await add(page, 'Two');
  await until(() => cloudNames() === 'One,Two');
  setCloud({ ...cloud, settings: { ...cloud.settings, showQuotes: false, theme: 'light', pages: [...pages, { id: 'p7', name: 'New' }], activePage: 'p7' } });
  await press(page, 'cloud-pull-btn');
  check('defaults: and nobody is asked about a page that was never here', pc.asked.length === 0 && await page.evaluate(() => settings.activePage) === 'p7', pc.asked[0]);
  await pc.context.close();
}
{
  // Reset says what the cloud copy has, and what happens if there is none.
  setCloud(null);
  const pc = await computer({ store: { ...signedIn, 'dashboard-shortcuts': [mark(1, 'One')], 'dashboard-settings': { greetingName: 'Ann' } } });
  const [page, second] = [await pc.tab(), await pc.tab()];
  await add(page, 'Two');
  await until(() => cloudNames() === 'One,Two');
  pc.answer = false;
  await press(page, 'reset-defaults');
  check('reset: the question says what the cloud copy has', (pc.asked[0] || '').includes('Your cloud copy stays as it is until you choose Push, but it has the feeds and layout of only one page. The rest cannot be undone.'), pc.asked[0]);
  pc.answer = true;
  const reloaded = page.waitForEvent('load');
  await press(page, 'reset-defaults');
  await reloaded; await ready(page);
  check('reset: the line is up in the other tab too', await until(() => line(second)), await status(second));
  await pc.context.close();
}
{
  setCloud(null);
  const pc = await computer({ store: { 'dashboard-shortcuts': [mark(1, 'One')], 'dashboard-settings': { greetingName: 'Ann' } } });
  const page = await pc.tab();
  pc.answer = false;
  await press(page, 'reset-defaults');
  check('reset: signed out, it says only that this cannot be undone', (pc.asked[0] || '').includes('notes stay. This cannot be undone.\n\nCancel'), pc.asked[0]);
  await signIn(page);
  pc.asked.length = 0;
  await press(page, 'reset-defaults');
  check('reset: with no cloud copy yet, the question says that it makes one', (pc.asked[0] || '').includes('This cannot be undone. If you don\'t have a cloud copy yet, this makes one from what\'s left.'), pc.asked[0]);
  // Never synced, but there is a copy.
  setCloud(cloudCopy(mark(1, 'Work')));
  await add(page, 'Two');
  await until(() => line(page));
  pc.asked.length = 0;
  await press(page, 'reset-defaults');
  check('reset: and with a copy it never took, that the copy stays', (pc.asked[0] || '').includes('Your cloud copy stays as it is'), pc.asked[0]);

  // A Pull that fails leaves the line where it was.
  pc.offline = true;
  await press(page, 'sync-notice-pull');
  check('sync: the line stays when Pull fails', await until(async () => await status(page) === 'Pull failed') && await line(page) !== '', `${await status(page)} | ${await line(page)}`);
  await pc.context.close();
}
{
  // A second account with no cloud copy says Cancel, so sync is paused and Reset makes no copy.
  setCloud(null);
  const pc = await computer({ store: { ...signedIn, 'dashboard-shortcuts': [mark(1, 'One')], 'dashboard-settings': { greetingName: 'Ann' } } });
  const page = await pc.tab();
  await add(page, 'Two');
  await until(() => cloudNames() === 'One,Two');
  await press(page, 'cloud-signout-btn');
  await page.evaluate(() => localStorage.setItem('fake-uid', 'u2'));
  setCloud(null);
  pc.answer = false;
  await signIn(page);
  pc.asked.length = 0;
  await press(page, 'reset-defaults');
  check('reset: while sync is paused, it doesn\'t promise a cloud copy', (pc.asked[0] || '').includes('notes stay. This cannot be undone.\n\nCancel'), pc.asked[0]);
  await pc.context.close();
}
for (const width of [390, 360, 1280]) {
  setCloud(cloudCopy(mark(1, 'Work')));
  const pc = await computer({ pro: true, width, height: 740, store: { ...signedIn, 'dashboard-settings': { showTodos: true } } });
  const page = await pc.tab();
  await add(page, 'Mine');
  await until(() => line(page));
  const seen = await page.evaluate(() => {
    window.scrollTo(0, document.documentElement.scrollHeight);
    const box = document.getElementById('sync-notice').getBoundingClientRect();
    const last = Math.max(...[...document.querySelectorAll('#main-dashboard [data-widget]')].filter((el) => el.offsetParent).map((el) => el.getBoundingClientRect().bottom));
    const pause = document.getElementById('sync-notice-pause');
    return { clear: last <= box.top, top: Math.round(box.top), last: Math.round(last), pause: pause && pause.textContent.trim(), wide: document.documentElement.scrollWidth <= innerWidth };
  });
  check(`phone: at ${width}, the end of the page scrolls clear of the line`, seen.clear && seen.wide, JSON.stringify(seen));
  if (width === 390) check('line: the button that pauses sync says so', seen.pause === 'Pause sync', seen.pause);
  await pc.context.close();
}

// ---- Folders don't sync, so no bookmark may hide behind one ----
{
  const pc = await computer({ pro: true, store: {
    'dashboard-shortcut-folders': [{ id: 7, name: 'Here', collapsed: false }],
    'dashboard-shortcuts': [mark(1, 'Loose'), mark(2, 'Filed', { folder: 7 }), mark(3, 'Orphan', { folder: 99 })],
  } });
  const page = await pc.tab();
  check('folders: a bookmark in a folder this computer lacks still shows', await shown(page) === 'Loose,Orphan,Filed', await shown(page));
  await page.evaluate(() => openEditShortcut(3));
  await page.fill('#shortcut-name', 'Renamed');
  await page.click('#shortcut-form button[type=submit]');
  check('folders: editing that bookmark keeps its folder', await page.evaluate(() => shortcuts[2].name === 'Renamed' && shortcuts[2].folder === 99));
  await page.evaluate(() => openEditShortcut(2));
  await page.selectOption('#shortcut-folder', '');
  await page.click('#shortcut-form button[type=submit]');
  check('folders: "No folder" still takes a bookmark out', await page.evaluate(() => shortcuts[1].folder === null));
  await pc.context.close();
}

// ---- Two tabs ----
{
  const pc = await computer({ store: { 'dashboard-shortcuts': [mark(1, 'One')] } });
  const [a, b] = [await pc.tab(), await pc.tab()];
  await add(a, 'FromA');
  await until(async () => (await shown(b)).includes('FromA'));
  await add(b, 'FromB');
  check('tabs: both tabs\' bookmarks survive', await names(a) === 'One,FromA,FromB', await names(a));
  await a.evaluate(() => { settings.greetingName = 'Ann'; saveSettings(); });
  await b.evaluate(() => { settings.dateFormat = 'iso'; saveSettings(); });
  const saved = await a.evaluate(() => JSON.parse(localStorage.getItem('dashboard-settings')));
  check('tabs: both tabs\' settings survive', saved.greetingName === 'Ann' && saved.dateFormat === 'iso');
  await pc.context.close();
}
{
  setCloud(null);
  const pages = [{ id: 'default', name: 'Home' }, { id: 'p2', name: 'Work' }];
  const pc = await computer({ pro: true, store: { ...signedIn, 'dashboard-settings': { pages, rssFeeds: [feed('Old')] } } });
  const [a, b] = [await pc.tab(), await pc.tab()];
  const addFeed = (page, name) => page.evaluate((f) => { settings.rssFeeds.push(f); saveSettings(); }, feed(name));
  const saved = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('dashboard-settings')).rssFeeds.map((f) => f.name).sort().join(','));
  await addFeed(a, 'FromA');
  await addFeed(b, 'FromB');
  check('tabs: a feed added in each tab', await saved(a) === 'FromA,FromB,Old', await saved(a));
  await b.evaluate(() => { settings.rssFeeds = settings.rssFeeds.filter((f) => f.name !== 'Old'); saveSettings(); });
  await a.evaluate(() => { settings.greetingName = 'Ann'; saveSettings(); });
  check('tabs: a feed deleted in one tab stays deleted', await saved(a) === 'FromA,FromB', await saved(a));

  await a.evaluate(() => addTodo('Task A'));
  await b.waitForTimeout(200);
  await b.evaluate(() => addTodo('Task B'));
  check('tabs: a task added in each tab', await b.evaluate(() => JSON.parse(localStorage.getItem('dashboard-todos')).map((t) => t.text).join(',')) === 'Task A,Task B');

  await b.evaluate(() => document.getElementById('notepad-btn').click());
  await a.evaluate(() => document.getElementById('notepad-btn').click());
  await a.fill('#notepad-textarea', 'typed in A');
  await b.waitForTimeout(200);
  await b.evaluate(() => document.getElementById('close-notepad').click());
  check('tabs: closing the notepad in one tab keeps the note typed in the other', await b.evaluate(() => localStorage.getItem('notepad')) === 'typed in A');

  // Each tab has its own dashboard page open.
  const move = (page, row) => page.evaluate((r) => { const el = document.querySelector('[data-widget="search"]'); el.style.gridColumnStart = 1; el.style.gridRowStart = r; saveWidgetPositions(); }, row);
  await move(a, 20);
  await b.waitForTimeout(500);
  await b.evaluate(() => { const el = document.querySelector('[data-widget="time"]'); el.style.gridColumnStart = 1; el.style.gridRowStart = 25; saveWidgetPositions(); switchPage('p2'); });
  check('tabs: a widget moved in one tab moves in the other, even if the first then opens another page',
    await until(() => a.evaluate(() => document.querySelector('[data-widget="time"]').style.gridRowStart === '25')));
  await addFeed(b, 'OnWork');
  await move(b, 30);
  await a.waitForTimeout(500); // until it has drawn what the other tab saved
  await a.evaluate(() => { document.getElementById('settings-btn').click(); settings.greetingName = 'No'; });
  pc.answer = false;
  await press(a, 'settings-back');
  const shown20 = await a.evaluate(() => document.querySelector('[data-widget="search"]').style.gridRowStart);
  check('tabs: discarding a change in Settings keeps this tab\'s layout, not the other tab\'s', shown20 === '20', shown20);
  pc.answer = true;
  await a.evaluate(() => { settings.greetingName = 'Bea'; saveSettings(); });
  await b.close();
  const rowOf = () => a.evaluate(() => JSON.parse(localStorage.getItem('dashboard-widget-grid-v2')).search.row);
  const home = [await saved(a), await rowOf()];
  await a.evaluate(() => switchPage('p2'));
  check('tabs: two tabs on two dashboard pages keep both pages\' feeds and layouts', JSON.stringify([home, (await saved(a)).includes('OnWork'), await rowOf()]) ===
    JSON.stringify([['FromA,FromB', 20], true, 30]), JSON.stringify([home, await saved(a), await rowOf()]));

  // Paused in one tab, so the other says so too.
  await until(() => cloud);
  const c = await pc.tab();
  await until(() => cloud.settings.activePage === 'p2');
  await a.waitForTimeout(PUSH_WAIT);
  setCloud({ ...cloud, shortcuts: [mark(1, 'Elsewhere')] });
  pc.answer = false;
  await add(c, 'Here');
  await until(() => line(c));
  await press(c, 'sync-notice-pause');
  check('tabs: sync paused in one tab shows as paused in the other', await until(async () => (await status(c)).startsWith('Paused')) &&
    await until(async () => (await status(a)).startsWith('Paused'), 1000), `${await status(c)} | ${await status(a)}`);
  await pc.context.close();
}

// ---- Names, imports, Discard ----
{
  const odd = `'"><img src=x onerror="window.ran=1">\\`;
  const pc = await computer({ store: { 'dashboard-shortcuts': [mark(1, 'A', { name: odd, url: 'https://odd.example.test/' }), { id: 2, url: 'https://nameless.example.test/x' }] } });
  const page = await pc.tab();
  await page.waitForTimeout(300);
  check('names: quotes and tags show as typed', (await shown(page)).startsWith(odd) && !(await page.evaluate(() => window.ran)), await shown(page));
  check('names: a bookmark with no name shows its site', (await shown(page)).endsWith('nameless.example.test'));
  check('names: a missing icon shows the first letter', await until(async () => (await page.$eval('.shortcut[data-id="2"] .shortcut-icon', (e) => e.textContent.trim())) === 'N'));

  const dir = mkdtempSync(join(tmpdir(), 'mykk-'));
  const file = (name, data) => { const f = join(dir, name); writeFileSync(f, JSON.stringify(data)); return f; };
  const before = await page.evaluate(() => localStorage.getItem('dashboard-shortcuts'));
  await page.setInputFiles('#import-file', file('other.json', { hello: 'world' }));
  await until(() => pc.asked.length === 1);
  check('import: the wrong file says so and changes nothing', /Invalid file format/.test(pc.asked[0]) &&
    await page.evaluate(() => localStorage.getItem('dashboard-shortcuts')) === before, pc.asked[0]);
  const good = file('good.json', { shortcuts: [{ url: 'https://a.example.test/' }, { url: 'https://b.example.test/' }, mark(5, 'Five'), mark(5, 'Again')] });
  pc.answer = false;
  await page.setInputFiles('#import-file', good);
  await until(() => pc.asked.length === 2);
  check('import: a file that would replace bookmarks asks first, and Cancel keeps them', /Import this file\?[^]*2 bookmarks:/.test(pc.asked[1]) &&
    await page.evaluate(() => localStorage.getItem('dashboard-shortcuts')) === before, pc.asked[1]);
  await page.evaluate(() => {
    localStorage.setItem('dashboard-page-p2', JSON.stringify({ widgetPositions: { search: { col: 1, row: 9 } } }));
    settings.pages.push({ id: 'p2', name: 'Work' });
    saveSettings();
    shortcutFolders.push({ id: 'f1', name: 'Bills' });
    saveShortcutFolders();
  });
  await page.setInputFiles('#import-file', file('pages.json', { settings: await page.evaluate(() => settings), shortcutFolders: [], pageData: { p2: { widgetPositions: {} } } }));
  await until(() => pc.asked.length === 3);
  check('import: the question names folders and other pages too', /1 bookmark folder: Bills/.test(pc.asked[2]) && /other dashboard page: Work/.test(pc.asked[2]), pc.asked[2]);
  pc.answer = true;
  const reloaded = page.waitForEvent('load');
  await page.setInputFiles('#import-file', good);
  await reloaded; await ready(page);
  check('import: every bookmark shows and has its own number', await shown(page) === 'a.example.test,b.example.test,Five,Again' &&
    await page.evaluate(() => new Set(shortcuts.map((s) => s.id)).size === 4), await shown(page));
  rmSync(dir, { recursive: true });

  pc.answer = false;
  const theme = () => page.evaluate(() => document.body.classList.contains('theme-light'));
  await page.evaluate(() => { document.getElementById('settings-btn').click(); document.querySelector('.bg-type-btn[data-theme="light"]').click(); });
  const live = await theme();
  await press(page, 'settings-back');
  check('settings: Discard brings the old theme back at once', live && !(await theme()));
  await pc.context.close();
}

// ---- A timed reload waits for unfinished work ----
{
  const pc = await computer({ pro: true });
  const page = await pc.context.newPage();
  await page.clock.install({ time: new Date('2026-12-27T23:59:00') });
  let loads = 0;
  page.on('load', () => { loads++; });
  // Runs the page's clock and says whether that reloaded it.
  const reloadsWithin = async (ms) => {
    const before = loads;
    await page.clock.runFor(ms).catch(() => {}); // a reload cuts the run short
    await page.waitForTimeout(400);
    return loads > before;
  };
  // Opens the page just before midnight, runs past it, and says whether it reloaded.
  const pastMidnight = async (before) => {
    await page.clock.setSystemTime(new Date('2026-12-27T23:59:00'));
    await page.goto(`${HOSTED}/`);
    await page.clock.runFor(3000);
    await page.evaluate(() => { settings.showTodos = settings.showFocus = true; applySettings(); });
    await before();
    return reloadsWithin(120000);
  };
  const reloadsAfter = async (finish) => {
    await finish();
    return reloadsWithin(60000);
  };
  const click = (id) => page.evaluate((i) => document.getElementById(i).click(), id);
  check('reload: with nothing unfinished the page reloads after midnight', await pastMidnight(async () => {}));
  const work = [
    ['an open drawing', () => click('paint-btn'), async () => true, () => click('close-paint')],
    ['a note being typed', async () => { await click('notepad-btn'); await page.fill('#notepad-textarea', 'half a note'); },
      () => page.evaluate(() => document.getElementById('notepad-lightbox').classList.contains('active') && document.getElementById('notepad-textarea').value === 'half a note'), () => click('close-notepad')],
    ['a task being typed', async () => { await page.fill('#todo-input', 'half a task'); await page.$eval('#todo-input', (i) => i.blur()); }, async () => await page.inputValue('#todo-input') === 'half a task', () => page.press('#todo-input', 'Enter')],
    ['a focus being typed', () => page.fill('#focus-input', 'half a focus'), async () => await page.inputValue('#focus-input') === 'half a focus', () => page.press('#focus-input', 'Enter')],
    ['a bookmark being typed', async () => { await click('add-shortcut-btn'); await page.fill('#shortcut-name', 'Half'); await page.focus('#shortcut-url'); },
      async () => await page.inputValue('#shortcut-name') === 'Half', () => page.keyboard.press('Escape')],
    ['open settings', () => click('settings-btn'), async () => true, () => page.keyboard.press('Escape')],
  ];
  for (const [name, start, kept, finish] of work) {
    const lost = await pastMidnight(start);
    check(`reload: ${name} survives midnight`, !lost && await kept());
    check(`reload: and the page reloads once it is finished (${name})`, !lost && await reloadsAfter(finish));
  }
  await page.evaluate(() => { localStorage.setItem('notepad', ''); document.getElementById('notepad-btn').click(); });
  await page.fill('#notepad-textarea', 'kept');
  await page.reload();
  check('reload: a note is saved as it is typed', await page.evaluate(() => localStorage.getItem('notepad')) === 'kept');
  await pc.context.close();
}

// ---- Layout: the whole month, and every bookmark ----
// August 2026 has six weeks, the most a month can need.
for (const width of [901, 1280, 1440, 1920]) {
  const many = Array.from({ length: 30 }, (_, i) => mark(i + 1, `Site${i + 1}`));
  const pc = await computer({ width, now: '2026-08-31T12:00:00', store: { 'dashboard-shortcuts': many } });
  const page = await pc.tab();
  const cal = await page.evaluate(() => {
    const card = document.getElementById('mini-calendar-widget').getBoundingClientRect();
    const days = [...document.querySelectorAll('.mini-calendar-day')].map((d) => d.getBoundingClientRect());
    const today = document.querySelector('.mini-calendar-day.today').getBoundingClientRect();
    return { weeks: days.length / 7, over: Math.max(...days.map((d) => d.bottom)) - card.bottom, round: Math.abs(today.width - today.height), size: today.width };
  });
  check(`calendar @${width}px: all six weeks fit in the card, and today is round`,
    cal.weeks === 6 && cal.over <= 0 && cal.round < 1 && cal.size >= 18, JSON.stringify(cal));
  const more = () => page.isVisible('#shortcuts-more');
  const last = page.locator('.shortcut[data-id="30"]');
  const start = await more();
  for (let i = 0; i < 12 && await more(); i++) { await page.click('#shortcuts-more'); await page.waitForTimeout(400); }
  const box = await last.boundingBox();
  const card = await page.locator('#shortcuts-widget').boundingBox();
  check(`bookmarks @${width}px: the arrow shows there are more and leads to the last one`,
    start && !(await more()) && box.y + box.height <= card.y + card.height, JSON.stringify({ start, box, card }));
  await pc.context.close();
}
// The same card, used with the keyboard and a real mouse.
{
  const pc = await computer({ store: { 'dashboard-shortcuts': Array.from({ length: 30 }, (_, i) => mark(i + 1, `S${i + 1}`)) } });
  const page = await pc.tab();
  const top = () => page.$eval('#shortcuts-grid', (g) => g.scrollTop);
  const order = async () => (await names(page)).split(',');
  // The focused bookmark must be whole: inside the card, and clear of the arrow and the add button.
  const whole = () => page.evaluate(() => {
    const t = document.activeElement.closest('.shortcut'); if (!t) return 'no bookmark has focus';
    const r = t.getBoundingClientRect(); const g = document.getElementById('shortcuts-grid').getBoundingClientRect();
    const floor = Math.min(g.bottom, document.getElementById('add-shortcut-btn').getBoundingClientRect().top);
    return r.top >= g.top - 1 && r.bottom <= floor + 1 ? '' : `${t.dataset.id}: ${r.top}-${r.bottom} in ${g.top}-${floor}`;
  });
  for (const [key, back] of [['Tab', 'Shift+Tab'], ['ArrowDown', 'ArrowUp']]) {
    await page.focus('.shortcut[data-id="1"]');
    const bad = [];
    for (const k of [...Array(29).fill(key), ...Array(29).fill(back)]) { await page.keyboard.press(k); await page.waitForTimeout(30); const w = await whole(); if (w) bad.push(w); }
    check(`bookmarks: ${key} and ${back} show each bookmark whole`, bad.length === 0, `${bad.length}: ${bad[0]}`);
  }

  await page.$eval('#shortcuts-grid', (g) => { g.scrollTop = g.scrollHeight; });
  await page.waitForTimeout(100);
  const at = await top();
  const mid = async (id) => { const b = await page.locator(`.shortcut[data-id="${id}"]`).boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
  const drag = async (from, to, steps = 8) => { await page.mouse.move(...from); await page.mouse.down(); await page.mouse.move(...to, { steps }); await page.mouse.up(); };
  await drag(await mid(30), await mid(27));
  check('bookmarks: dragging works in the scrolled card, and it stays scrolled',
    (await order()).slice(-4).join() === 'S30,S27,S28,S29' && at > 0 && Math.abs(await top() - at) < 2, `${(await order()).slice(-5)} top ${at} -> ${await top()}`);

  const card = () => page.locator('#shortcuts-widget').boundingBox();
  const was = await card();
  const bar = [was.x + was.width - 14, was.y + was.height - 60];
  await page.$eval('#shortcuts-grid', (g) => { g.scrollTop = g.scrollHeight; });
  await page.waitForTimeout(200);
  await drag(bar, [bar[0], was.y + 20]);
  await page.waitForTimeout(200);
  const afterBar = await card();
  check('bookmarks: the scroll bar scrolls and doesn\'t resize the card',
    afterBar.height === was.height && afterBar.width === was.width && await top() < at / 2, JSON.stringify([was, afterBar, await top()]));
  await drag([was.x + was.width - 8, was.y + was.height - 8], [was.x + was.width - 8, was.y + was.height + 220]);
  const taller = await card();
  check('bookmarks: the corner still resizes the card', taller.height > was.height + 150, JSON.stringify([was, taller]));
  await drag([taller.x + 60, taller.y + taller.height - 4], [taller.x + 60, taller.y + taller.height + 500]);
  check('bookmarks: the arrow goes away once they all fit', await until(async () => !(await page.isVisible('#shortcuts-more'))), JSON.stringify(await card()));
  await pc.context.close();
}
{
  const pc = await computer({ store: { 'dashboard-shortcuts': [mark(1, 'One')] } });
  const page = await pc.tab();
  check('bookmarks: no arrow when they all fit', !(await page.isVisible('#shortcuts-more')));
  await pc.context.close();
  const phone = await computer({ width: 390, store: { 'dashboard-shortcuts': Array.from({ length: 30 }, (_, i) => mark(i + 1, `S${i}`)) } });
  const small = await phone.tab();
  check('bookmarks: a phone shows them all with no arrow', !(await small.isVisible('#shortcuts-more')) &&
    await small.$eval('#shortcuts-grid', (g) => g.scrollHeight <= g.clientHeight));
  await phone.context.close();
}

// ---- When Pro lapses, the page says why the widgets are gone ----
{
  const notice = (page) => page.isVisible('#pro-notice');
  const free = await computer({ pro: false });
  check('Pro notice: never shown to someone who never had Pro', !(await notice(await free.tab())));
  await free.context.close();
  const pc = await computer({ pro: true });
  const page = await pc.tab();
  check('Pro notice: not shown while Pro is active', !(await notice(page)));
  await page.evaluate(() => { window.setPro(false); updateIntegrationsVisibility(); });
  check('Pro notice: shown when Pro stops', await notice(page));
  await page.click('#pro-notice-close');
  await page.evaluate(() => updateIntegrationsVisibility());
  check('Pro notice: stays closed once dismissed', !(await notice(page)));
  await pc.context.close();
}

// ---- RSS feeds: without Pro, a saved feed's address goes to nobody ----
{
  const feeds = [{ id: 'rss-1', name: 'News', url: 'https://news.example.test/private.xml', enabled: true, refreshInterval: 30 }];
  const store = { 'dashboard-settings': { rssFeeds: feeds } };
  const HANDSHAKE = 3500; // with no extension, a feed used to go out 2.5 s after the page started
  // Stands in for the extension's side of the data bridge.
  const answerFeeds = (page) => page.evaluate((data) => {
    window.feedAsks = 0;
    document.addEventListener('mykk-data-request', (e) => {
      window.feedAsks++;
      document.dispatchEvent(new CustomEvent('mykk-data-response', { detail: { id: e.detail.id, ok: true, data } }));
    });
  }, RSS);
  const asks = (page) => page.evaluate(() => window.feedAsks);
  const headline = (page) => page.getByText('Made-up headline').isVisible();
  const kept = (page) => page.evaluate(() => JSON.stringify(JSON.parse(localStorage.getItem('dashboard-settings')).rssFeeds));
  const halfAnHour = async (page) => { await page.clock.fastForward(31 * 60 * 1000); await page.waitForTimeout(300); };
  const openWithClock = async (options) => {
    const pc = await computer({ store, ...options });
    await pc.context.clock.install({ time: new Date('2026-12-28T12:00:00') });
    const page = await pc.tab();
    await answerFeeds(page);
    return [pc, page];
  };

  const none = await computer({ store });
  let page = await none.tab();
  await page.waitForTimeout(HANDSHAKE);
  await page.evaluate(() => { saveSettings(); applySettings(); });
  await page.waitForTimeout(300);
  check('RSS: with no extension, a saved feed goes to nobody', none.feedServices.length === 0, none.feedServices);
  check('RSS: and stays in the settings', await kept(page) === JSON.stringify(feeds), await kept(page));
  await none.context.close();

  const [idle, open] = await openWithClock({});
  await open.clock.runFor(HANDSHAKE);
  await halfAnHour(open);
  check('RSS: nor half an hour later', idle.feedServices.length === 0, idle.feedServices);
  await idle.context.close();

  const importer = await computer();
  page = await importer.tab();
  await page.setInputFiles('#import-file', { name: 'mykk.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ settings: { rssFeeds: feeds } })) });
  await page.waitForFunction(() => localStorage.getItem('dashboard-settings')?.includes('private.xml'));
  await page.waitForLoadState('load');
  await ready(page);
  await page.waitForTimeout(HANDSHAKE);
  check('RSS: an imported feed goes to nobody either', importer.feedServices.length === 0, importer.feedServices);
  check('RSS: and is saved', await kept(page) === JSON.stringify(feeds), await kept(page));
  await importer.context.close();

  const [free, freePage] = await openWithClock({ pro: false });
  await freePage.evaluate(() => applySettings());
  await halfAnHour(freePage);
  check('RSS: with the extension and no Pro, the page asks nobody', free.feedServices.length === 0 && await asks(freePage) === 0,
    `${free.feedServices} asks ${await asks(freePage)}`);
  await freePage.evaluate(() => { window.setPro(true); applySettings(); });
  check('RSS: the feeds load once Pro is on and the page is drawn again, with no reload',
    await until(() => headline(freePage)) && free.feedServices.length === 0, `asks ${await asks(freePage)}`);
  await free.context.close();

  for (const version of ['1.3.1', '1.0.5']) {
    const old = version === '1.0.5';
    const [pc, tab] = await openWithClock({ pro: true, version });
    await tab.evaluate(() => { localStorage.removeItem('rss-cache-rss-1'); applySettings(); });
    const sent = async () => (old ? pc.feedServices.length : asks(tab));
    check(`RSS: Pro with extension ${version} still shows the feed`, await until(() => headline(tab)) && await sent() > 0 &&
      (old ? pc.feedServices.every((h) => h === 'api.rss2json.com') : pc.feedServices.length === 0), pc.feedServices);
    const before = await sent();
    await halfAnHour(tab);
    const during = await sent();
    await tab.evaluate(() => window.setPro(false));
    await halfAnHour(tab);
    check(`RSS: extension ${version} refreshes the feed until Pro ends, then stops`, during > before && await sent() === during,
      `${before}, ${during}, ${await sent()}`);
    check(`RSS: and the open widget says why (${version})`, await tab.locator('#rss-content-rss-1').getByText("subscription isn't active").isVisible());
    check(`RSS: the feed is still saved after Pro ends (${version})`, (await tab.evaluate(() => settings.rssFeeds.length)) === 1);
    await pc.context.close();
  }
}

// ---- A widget that isn't shown asks nobody for anything ----
const askedOf = (pc, host) => pc.outside.filter((h) => h === host).length;
const settled = (page) => page.waitForTimeout(500);
{
  const weather = { showWeather: true, weatherApiKey: 'made-up', weatherLocation: 'Springfield' };
  const store = { 'dashboard-settings': weather };
  for (const [who, pro] of [['no extension', null], ['the extension and no Pro', false]]) {
    const pc = await computer({ store, pro });
    const page = await pc.tab();
    await page.evaluate(() => { saveSettings(); applySettings(); });
    await settled(page);
    check(`hidden: with ${who}, the weather location and key go to nobody`, askedOf(pc, 'api.openweathermap.org') === 0, pc.outside);
    check(`hidden: and both stay in the settings (${who})`, await page.evaluate((w) => {
      const saved = JSON.parse(localStorage.getItem('dashboard-settings'));
      return Object.keys(w).every((k) => saved[k] === w[k]);
    }, weather));
    if (pro === false) {
      await page.evaluate(() => { window.setPro(true); applySettings(); });
      check('hidden: the weather loads once Pro is on and the page is drawn again',
        await until(() => askedOf(pc, 'api.openweathermap.org') > 0) && await page.isVisible('#weather-widget'));
      const before = askedOf(pc, 'api.openweathermap.org');
      await page.evaluate(() => { window.setPro(false); applySettings(); });
      await settled(page);
      check('hidden: and stops when Pro ends', askedOf(pc, 'api.openweathermap.org') === before);
    }
    await pc.context.close();
  }
}

{
  const pc = await computer({ store: { 'dashboard-settings': { showQuotes: false } } });
  const page = await pc.tab();
  await settled(page);
  check('hidden: with the quote off, no quotes are fetched', askedOf(pc, 'quoteslate.vercel.app') === 0);
  await page.evaluate(() => { settings.showQuotes = true; applySettings(); });
  check('hidden: and they are once it is turned on', await until(() => askedOf(pc, 'quoteslate.vercel.app') > 0));
  await pc.context.close();
}

{
  const pc = await computer({ store: { 'dashboard-settings': { showFavorites: false }, 'dashboard-shortcuts': [mark(1, 'Private')] } });
  const page = await pc.tab();
  await settled(page);
  const icons = () => askedOf(pc, 'www.google.com') + askedOf(pc, 'cdn.jsdelivr.net');
  check('hidden: with the bookmarks off, no icon is fetched', icons() === 0, pc.outside);
  check('hidden: and they stay saved', await names(page) === 'Private');
  await page.evaluate(() => { settings.showFavorites = true; applySettings(); });
  check('hidden: they come back, with their icons, when they are turned on', await until(() => icons() > 0) && await shown(page) === 'Private');
  await pc.context.close();
}

{
  const pc = await computer({ store: { 'dashboard-settings': { showTwitter: true, twitterEmbedCode: 'https://x.com/example' } }, pro: true });
  const page = await pc.tab();
  const embedded = () => page.locator('#twitter-content iframe').count();
  check('hidden: the X widget holds its page while it is shown', await until(async () => await embedded() === 1));
  await page.evaluate(() => { window.setPro(false); applySettings(); });
  check('hidden: and lets go of it when Pro ends', await embedded() === 0);
  check('hidden: its code stays in the settings', await page.evaluate(() => settings.twitterEmbedCode) === 'https://x.com/example');
  await pc.context.close();
}

{
  // The rest of the widgets that use the internet, all set up.
  const setUp = {
    showStocks: true, stockSymbols: 'AAPL', showTwitter: true, twitterEmbedCode: 'https://x.com/example',
    showDonetick: true, donetickUrl: 'https://chores.example.test', donetickApiToken: 'made-up',
    icsFeeds: [{ id: 'ics-1', name: 'Work', url: 'https://cal.example.test/a.ics', enabled: true }],
    iframeWidgets: [{ id: 'iframe-1', name: 'Page', url: 'https://embed.example.test/', enabled: true }],
  };
  const HOSTS = ['api.mykk.us', 'syndication.twitter.com', 'chores.example.test', 'cal.example.test', 'embed.example.test'];
  const off = { ...setUp, showStocks: false, showTwitter: false, showDonetick: false,
    icsFeeds: [{ ...setUp.icsFeeds[0], enabled: false }], iframeWidgets: [{ ...setUp.iframeWidgets[0], enabled: false }] };
  const asks = async (values, pro) => {
    const pc = await computer({ store: { 'dashboard-settings': values }, pro, version: '1.0.5', height: 3000 });
    const page = await pc.tab();
    await page.waitForTimeout(1500);
    await pc.context.close();
    return HOSTS.filter((h) => pc.outside.includes(h));
  };
  const all = await asks(setUp, true);
  check('hidden: control: each of the others asks its own host when it is shown', all.length === HOSTS.length, all);
  for (const [what, got] of [['no extension', await asks(setUp, null)], ['no Pro', await asks(setUp, false)], ['Pro and each one off', await asks(off, true)]]) {
    check(`hidden: with ${what}, stocks, calendars, Donetick, X, and embedded pages ask nobody`, got.length === 0, got);
  }
}

await browser.close();
check('no uncaught page errors', errors.length === 0, errors[0]);
let failed = 0;
for (const [name, ok, detail] of results) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${String(detail).slice(0, 300)})` : ''}`);
  if (!ok) failed++;
}
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);

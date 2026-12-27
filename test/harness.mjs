// Headless-Chromium harness, DEV-STANDARDS §15 ("Harness"). Exit 1 on any failure.
//
// Serves the BUILT site (dist/, so run `bash build.sh` first) with the headers its
// own dist/_headers declares, so every page runs under the real deployed CSP, and
// checks the home page and the 404 at the §3 phone width (390px), the 767px tier
// boundary, and a desktop width for:
//   - zero `securitypolicyviolation` events (the DOM event, not console text);
//   - no horizontal overflow (scrollWidth <= clientWidth) at 390 and 767;
//   - no uncaught page errors.
// It opens the home page once more as start.mykk.us, the one host that loads
// Plausible, and checks that no bookmark's address and nothing private about the
// page view goes there.
// It also loads the webmanifest through Chromium's own manifest path, which is
// subject to the CSP, and fires one deliberate violation at the end to prove the
// listener and the CSP header are live, so a zero above cannot be vacuous.
//
// NO REQUEST LEAVES THIS MACHINE. The build carries the production Firebase
// config, so a page that loaded the real Firebase SDK could talk to the real
// project. Every request that is not to the local server is answered here by an
// empty stub and recorded, and the run asserts the Firebase SDK request was among
// them. Chromium's resolver also maps every other host to nowhere, so a request
// the stub does not see (a service worker's own fetch, say) fails rather than
// reaching a real service. With the CDN libraries stubbed, `firebase`, Leaflet,
// and jsPDF are absent; the app already guards each of them.
import { chromium } from 'playwright';
import http from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, sep } from 'node:path';

const DIST = join(process.cwd(), 'dist');
if (!existsSync(join(DIST, 'index.html')) || !existsSync(join(DIST, '_headers'))) {
  console.error('FAIL: dist/index.html or dist/_headers is missing. Run `bash build.sh` first.');
  process.exit(1);
}

// _headers: an unindented line opens a path rule, and the indented `Name: value`
// lines under it belong to that rule. `*` is a splat and `:name` a placeholder,
// as on Cloudflare Pages.
const RULES = [];
for (const line of readFileSync(join(DIST, '_headers'), 'utf8').split('\n')) {
  if (/^\s*(#|$)/.test(line)) continue;
  if (!/^\s/.test(line)) {
    const re = line.trim().replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/:\w+/g, '[^/]+');
    RULES.push({ re: new RegExp(`^${re}$`), headers: {} });
    continue;
  }
  const m = line.match(/^\s+([A-Za-z0-9-]+):\s*(.+?)\s*$/);
  if (m && RULES.length) RULES.at(-1).headers[m[1]] = m[2];
}
const headersFor = (path) => Object.assign({}, ...RULES.filter((r) => r.re.test(path)).map((r) => r.headers));
if (!headersFor('/')['Content-Security-Policy']) {
  console.error('FAIL: dist/_headers declares no Content-Security-Policy for /.');
  process.exit(1);
}

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json',
  '.xml': 'application/xml', '.txt': 'text/plain',
};
// An unknown path gets 404.html with a 404, as Pages serves a top-level 404.html.
const server = http.createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
  let file = normalize(join(DIST, path === '/' ? 'index.html' : path));
  let status = 200;
  if (!file.startsWith(DIST + sep) || !existsSync(file) || !statSync(file).isFile()) {
    file = join(DIST, '404.html');
    status = 404;
  }
  res.writeHead(status, { ...headersFor(path), 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' });
  res.end(readFileSync(file));
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const ORIGIN = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch({
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
  args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
});

const results = [];
const check = (name, ok, detail) => results.push([name, Boolean(ok), detail]);
const stubbed = [];

async function open(path, width) {
  const context = await browser.newContext({ viewport: { width, height: 900 } });
  await context.addInitScript(() => {
    window.__cspViolations = [];
    document.addEventListener('securitypolicyviolation', (e) => {
      window.__cspViolations.push(`${e.effectiveDirective} blocked ${e.blockedURI || '(inline)'}`);
    });
  });
  await context.route('**/*', (route) => {
    const req = route.request();
    if (req.url().startsWith(`${ORIGIN}/`)) return route.continue();
    stubbed.push(req.url());
    const type = { script: 'text/javascript', stylesheet: 'text/css' }[req.resourceType()];
    return type ? route.fulfill({ status: 200, contentType: type, body: '' }) : route.fulfill({ status: 204 });
  });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e)));
  await page.goto(`${ORIGIN}${path}`, { waitUntil: 'load', timeout: 30000 });
  await page.waitForLoadState('networkidle', { timeout: 15000 });
  return { context, page, pageErrors };
}

for (const [label, path] of [['home', '/'], ['404', '/no-such-page']]) {
  for (const width of [390, 767, 1280]) {
    const { context, page, pageErrors } = await open(path, width);
    const at = `${label} @${width}px`;
    const violations = await page.evaluate(() => window.__cspViolations);
    check(`${at}: zero CSP violations`, violations.length === 0, violations.join('; '));
    check(`${at}: no uncaught page errors`, pageErrors.length === 0, pageErrors.join('; '));
    if (width < 1280) {
      const { scroll, client } = await page.evaluate(() => ({
        scroll: document.documentElement.scrollWidth,
        client: document.documentElement.clientWidth,
      }));
      check(`${at}: no horizontal overflow`, scroll <= client, `scrollWidth ${scroll} > clientWidth ${client}`);
    }
    if (label === 'home' && width === 1280) {
      const cdp = await context.newCDPSession(page);
      const manifest = await cdp.send('Page.getAppManifest');
      let name = null;
      try { name = JSON.parse(manifest.data).name; } catch { /* reported below */ }
      check('webmanifest loads under the CSP', manifest.url.endsWith('/manifest.webmanifest') &&
        manifest.errors.length === 0 && name, JSON.stringify(manifest.errors));
    }
    await context.close();
  }
}

// PLAUSIBLE NEVER LEARNS WHAT A PERSON BOOKMARKED. The outbound-links and
// file-downloads versions of its script send the full address of every link
// opened, and on this page those are the person's own bookmarks. Plausible loads
// only on start.mykk.us, so the built site is served under that name, and the
// real plain script (test/fixtures) runs here. The script skips automated
// browsers unless window.__plausible is set.
{
  const HOSTED = 'https://start.mykk.us';
  const SECRET = 'private-4471';
  const BOOKMARK = `https://records.example.test/${SECRET}`;
  const tracker = readFileSync(new URL('./fixtures/plausible-script.js.txt', import.meta.url), 'utf8');
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
  await context.addInitScript(([hosted, bookmark, secret]) => {
    window.__plausible = true;
    if (location.origin !== hosted) return;
    const at = (id, url) => ({ id, name: `Bookmark ${id}`, url, iconUrl: '', bgColor: '', target: '_self', folder: null });
    localStorage.setItem('dashboard-shortcuts', JSON.stringify([at(1, `${bookmark}?token=1`), at(2, `${bookmark}.pdf`)]));
    localStorage.setItem('dashboard-settings', JSON.stringify({ pageTitle: secret }));
  }, [HOSTED, BOOKMARK, SECRET]);
  const scripts = [];
  const events = [];
  const opened = [];
  await context.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin === HOSTED) {
      return route.fulfill({ response: await route.fetch({ url: `${ORIGIN}${url.pathname}` }) });
    }
    if (url.pathname === '/api/event') {
      events.push(req.postData());
      return route.fulfill({ status: 202, headers: { 'Access-Control-Allow-Origin': '*' }, body: 'ok' });
    }
    if (url.hostname.startsWith('plausible.')) {
      scripts.push(url.pathname);
      return route.fulfill({ contentType: 'text/javascript', body: tracker });
    }
    if (req.resourceType() === 'document') {
      opened.push(req.url());
      return route.fulfill({
        contentType: 'text/html', headers: { 'Referrer-Policy': 'unsafe-url' }, body: `<a href="${HOSTED}/">MyKK</a>`,
      });
    }
    const type = { script: 'text/javascript', stylesheet: 'text/css' }[req.resourceType()];
    return type ? route.fulfill({ contentType: type, body: '' }) : route.fulfill({ status: 204 });
  });

  const page = await context.newPage();
  const viewed = async (arrive) => {
    const before = events.length;
    await arrive();
    await page.waitForSelector('.shortcut[data-id="1"]', { state: 'visible' });
    for (let i = 0; i < 50 && events.length === before; i++) await page.waitForTimeout(100);
  };
  // A query and a hash, then a link from a private page that sends its full address.
  await viewed(() => page.goto(`${HOSTED}/?q=${SECRET}#${SECRET}`));
  await page.goto(BOOKMARK);
  await viewed(() => page.click('a'));
  check('control: Plausible received the page views', events.filter((e) => JSON.parse(e).n === 'pageview').length === 2,
    events.join(' ') || 'no event was sent');

  const ways = {
    click: (link) => link.click(),
    'middle click': (link) => link.click({ button: 'middle' }),
    'Ctrl-click': (link) => link.click({ modifiers: ['Control'] }),
    Enter: (link) => link.press('Enter'),
  };
  for (const [way, act] of Object.entries(ways)) {
    for (const id of [1, 2]) {
      await viewed(() => page.goto(`${HOSTED}/`));
      const before = opened.length;
      // The name, not the tile: the tile's corner holds the edit and delete buttons.
      const link = page.locator(`.shortcut[data-id="${id}"]`);
      await act(way === 'Enter' ? link : link.locator('.shortcut-name'));
      for (let i = 0; i < 50 && opened.length === before; i++) await page.waitForTimeout(100);
      check(`control: ${way} opened ${id === 2 ? 'the PDF' : 'the page'}`, opened.length > before);
    }
  }
  await page.waitForTimeout(500); // a late event from the last click
  check('Plausible: only the plain script.js loads', scripts.length > 0 && scripts.every((s) => s === '/js/script.js'),
    [...new Set(scripts)].join(', ') || 'no Plausible script was requested');
  const leaks = events.filter((e) => e.includes(SECRET) || e.includes('records.example.test'));
  check('Plausible: no bookmark, query, hash, referrer, or page title is sent', leaks.length === 0, leaks[0]);
  await context.close();
}

// The stub stood where production would have been: the Firebase SDK request,
// which is what would otherwise reach the real Firebase project, was answered here.
check('Firebase SDK request was answered by the stub',
  stubbed.some((u) => u.startsWith('https://www.gstatic.com/firebasejs/')));

// Control: a <base> to another origin breaks base-uri 'self', so the listener
// MUST see one violation here. If it does not, the zeros above prove nothing.
{
  const { context, page } = await open('/', 1280);
  await page.evaluate(() => {
    const base = document.createElement('base');
    base.href = 'https://example.invalid/';
    document.head.append(base);
  });
  await page.waitForFunction(() => window.__cspViolations.length > 0, null, { timeout: 5000 }).catch(() => {});
  const violations = await page.evaluate(() => window.__cspViolations);
  check('control: a deliberate base-uri violation is seen', violations.some((v) => v.startsWith('base-uri')),
    violations.join('; ') || 'no violation event fired');
  await context.close();
}

await browser.close();
server.close();

const hosts = {};
for (const u of stubbed) hosts[new URL(u).host] = (hosts[new URL(u).host] || 0) + 1;
console.log(`Stubbed ${stubbed.length} external requests, by host:`, hosts);
let failed = 0;
for (const [name, ok, detail] of results) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${String(detail).slice(0, 300)})` : ''}`);
  if (!ok) failed++;
}
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);

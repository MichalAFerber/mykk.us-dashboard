// TGWAB — the interpolated-JSON XSS rule. DEV-STANDARDS §15.
//
// Place at:  eslint.config.js  (repo root; merge into an existing flat config)
// Fixture:   templates/xss-lint-fixture.js  →  test/xss-lint-fixture.test.js
//
// WHAT IT CATCHES. `JSON.stringify` interpolated into a template literal that
// becomes HTML. A string ending `</script>` closes the tag early and everything
// after it is markup, so a value the user controls becomes script. The remedy is
// never a different escaper — it is to stop putting data in a script body:
//
//     BAD   `<script>window.__D__ = ${JSON.stringify(d)};</script>`
//     GOOD  `<div id="d" data-payload="${escapeAttr(JSON.stringify(d))}"></div>`
//           …then JSON.parse(el.dataset.payload) on the client.
//
// WHY THE SELECTOR IS A DESCENDANT (` `) AND NOT A DIRECT CHILD (` > `).
// This is measured, not argued. Both forms were run against the seven-case
// fixture that ships beside this file:
//
//     TemplateLiteral > CallExpression[…]   catches 2 of 5 hazards
//     TemplateLiteral   CallExpression[…]   catches 5 of 5
//
// The three the direct-child form misses are ordinary code, not exotic:
//
//     ${n ? JSON.stringify(n) : 'null'}     the call is under a Conditional
//     ${escapeHtml(JSON.stringify(n))}      the call is an argument
//     ${xs.map((x) => JSON.stringify(x))}   the call is inside an arrow body
//
// In each the CallExpression is a GRANDCHILD of the TemplateLiteral, so `>` does
// not match. Both forms leave both negative controls alone, so the descendant
// form is strictly better rather than merely louder. Re-run the fixture before
// believing this comment.
//
// ON `${escapeHtml(JSON.stringify(x))}` — READ THIS BEFORE DECIDING THE RULE IS
// WRONG. The rule flags it, and it is NOT exploitable: HTML entities are not
// decoded inside a `<script>` element, so `&lt;/script&gt;` cannot close the tag.
// What you get is broken JavaScript, not XSS. It is still the wrong pattern, the
// remedy is the same data attribute, and the flag is correct — but the finding is
// "this does not work", not "this is a hole". Say that in review, or someone will
// conclude the rule is wrong rather than that their code is.
//
// The rule is deliberately blunt: it does not test whether the literal contains
// `<script`. A rule gated on that misses every case where the tags come from a
// wrapper — which is the bug resizewizard-api's rule was written for and does not
// catch. Blunt plus a declared opt-out beats clever and silent.

import js from '@eslint/js';
import globals from 'globals';
import { WORKERD_GLOBALS } from './eslint.workerd-globals.js';

// -----------------------------------------------------------------------------
// THE PATHS IN THIS REPO THAT RUN IN workerd. A DECLARATION, NOT A SETTING.
//
// Leave it empty in an extension, a static site, or a Node tool: nothing below
// changes and the browser set applies everywhere, which is correct there.
//
// A WORKER REPO MUST FILL IT IN — e.g. ['src/**/*.js'], or ['worker/src/**/*.js']
// in a repo that is only partly a Worker. The named paths are then linted
// against `WORKERD_GLOBALS` INSTEAD OF the browser set, not in addition to it.
//
// WHY THIS IS NOT SOLVED BY APPENDING A WORKER BLOCK, WHICH IS THE OBVIOUS FIX
// AND DOES NOTHING. Flat-config `languageOptions.globals` MERGE across every
// matching block — a later block adds names, it cannot take any away. Measured
// on eslint@10.10.0 against this config's own shape: with the browser block
// left matching `**/*.js` and a narrower Worker block after it, `name` and
// `close` stay silent in the Worker source, because the earlier spread already
// admitted them and last-wins does not apply to removals. The `ignores` below
// is the load-bearing half; the block after it is the visible half.
//
// The failure mode of getting this wrong is silence, so §15 requires the test:
// see `templates/workerd-globals.test.js`.
// -----------------------------------------------------------------------------
const WORKER_SRC = [];

// The §15 rule object, defined ONCE. The TypeScript/Astro block below reuses it
// rather than restating the selector: two copies of a selector is two things to
// keep in step, and the estate has already paid for that once — the audit gate
// existed in two spellings (`npm audit --omit=dev` and `pnpm audit --prod`) until
// a grep for one returned a confident zero for the other (tgwab-standards#156).
const XSS_RULE = {
  'no-restricted-syntax': [
    'error',
    {
      selector:
        'TemplateLiteral CallExpression[callee.object.name="JSON"][callee.property.name="stringify"]',
      message:
        'Do not interpolate JSON.stringify into a template literal — a value containing "</script>" closes the tag and becomes markup. Pass it through a data attribute and JSON.parse it on the client (DS §15).',
    },
  ],
};

export default [
  // ---------------------------------------------------------------------------
  // WHAT IS NOT LINTED: generated output and vendored code — files nobody here
  // wrote. Global ignores, so they apply to every block below.
  //
  // THE `**/` PREFIXES ARE LOAD-BEARING, and this is measured. A bare `dist/`
  // matches the REPO-ROOT dist only. The estate keeps 24 `dist/`, 29 `.astro/`,
  // and 33 `.wrangler/` directories and they are routinely nested —
  // `herald/ui/dist`, `muster/worker/.wrangler`, `tomatick/site/.astro`. The
  // shipped `dist/` caught the root one and missed every nested one.
  //
  // `vendor` is the one that actually bites in CI, and NOT `dist`: lint runs
  // before build, so `dist/` does not exist yet on a CI run. `ipcow.com` alone
  // reports 148 errors, every one of them inside one committed
  // `public/vendor/leaflet/leaflet.js`. Vendored code sits at six different
  // depths across the estate and one of them (`mykk.us-extension/worker/src/
  // vendor`) is UNDER `src/`, so it defeated the old scope too.
  // ---------------------------------------------------------------------------
  {
    ignores: [
      '**/node_modules/',
      '**/dist/',
      '**/build/',
      '**/.astro/',
      '**/.wrangler/',
      '**/vendor/**',
      '**/*.min.js',

      // The §15 fixture is a SPECIMEN, and this line is what keeps `npm run
      // lint` green in a repo that complies with §15 by shipping it. Measured:
      // without this, the fixture's five deliberate hazards become five errors
      // in every adopting repo, and the obvious "fix" is to delete the control.
      //
      // DO NOT rename the test's synthetic lint path to match this pattern. The
      // test lints the fixture's TEXT under `src/__xss-lint-fixture__.js`; the
      // leading and trailing underscores are why this ignore does not swallow
      // it. Rename it to `src/xss-lint-fixture.js` and this ignore swallows the
      // fixture: ESLint returns one "File ignored" warning and no findings, so
      // `flaggedCases()` is `[]` and BOTH assertions go RED — `toEqual([case1
      // ..case5])` and `toContain('case1')`. THE TEST FAILS LOUDLY. Measured
      // 2026-09-05 on eslint@10.10.0 against this config: the underscored path
      // reports 5 cases and both assertions green; the renamed path reports 0.
      //
      // THIS COMMENT SAID "the test goes green reporting zero findings" UNTIL
      // 2026-09-05, and shipped that to eleven adopters — counted in
      // `eslint.config.{js,mjs}` at each default branch, which is a different
      // population from the fixture generations. The kit's own test
      // file had already been corrected; this half had not, so the two halves
      // of one kit contradicted each other and the wrong half was the one every
      // adopter reads. The reason to keep the underscores is that the rename
      // DESTROYS THE MEASUREMENT, not that it hides the failure — a control
      // that passed by not running is the failure this fixture exists to
      // prevent, and this one does not do that. Re-derive before editing this
      // paragraph; it has been wrong once. (DS §15 trap 9.)
      //
      // That outcome is WHOLE ADOPTION — a repo carrying this config, so this
      // ignore is present. A repo that merged the §15 blocks into its own
      // config need not have it, and there the rename changes nothing: the run
      // still reports 5 and still passes. `xss-lint-fixture.test.js` carries
      // the full treatment of both shapes. Read which one you are in before
      // concluding anything from a rename.
      '**/xss-lint-fixture.js',
    ],
  },

  js.configs.recommended,

  // ---------------------------------------------------------------------------
  // THE BROWSER SET, AND THE ONE PLACE IT MUST NOT REACH.
  //
  // `ignores` here does NOT make these files unlinted — an `ignores` alongside
  // other keys scopes THIS block only, where an `ignores`-only object (the one
  // at the top of this file) is a global ignore. So Worker source is still
  // linted, by every rule below; it just does not receive the browser globals.
  //
  // THAT DISTINCTION IS THE WHOLE SAFETY OF THIS BLOCK, AND IT IS ONE EDIT AWAY
  // FROM BEING FALSE. Hoist this `ignores` into its own object — the shape it
  // takes at the top of this file, and the shape anyone tidying will reach for —
  // and every path in WORKER_SRC becomes GLOBALLY ignored. The §15 XSS rule then
  // stops reaching Worker source altogether, so a change made to PROTECT the
  // Worker repos would instead have disarmed, in exactly those repos, the
  // security control it ships beside.
  //
  // WHETHER ANYTHING TELLS YOU DEPENDS ON WORKER_SRC, AND THE DANGEROUS CASE IS
  // THE COMMON ONE. Measured 2026-09-07 on eslint@10.10.0, hoisting the key and
  // reading back one byte-identical hazard plus the fixture:
  //
  //     WORKER_SRC            Worker hazard   fixture   outcome
  //     ['src/**/*.js']            0 (!)         0      test goes RED — self-catching
  //     ['worker/src/**/*.js']     0 (!)         5      SILENT — everything green
  //
  // The first row is safe by accident: the kit lints its fixture through the
  // synthetic path `src/__xss-lint-fixture__.js`, so a WORKER_SRC of `src/**`
  // swallows the fixture too and the assertions fail. Name any other directory —
  // `worker/src/**`, `apps/*/src/**`, the shapes the repos that are PART Worker
  // actually use — and the fixture sits outside the ignore, still reports its
  // 5 of 5, and nothing anywhere goes red. The fixture proves the rule WORKS; it
  // never proves the rule REACHES this repo's source. That second question is
  // `test/fixtures/xss-lint-covers.json`, and it is the only thing that would
  // catch this.
  //
  // So verify rather than reason, in both directions, after any edit to the key
  // below — one hazard inside WORKER_SRC, one outside:
  //
  //     file                    §15 XSS rule   `name` no-undef
  //     <inside WORKER_SRC>        fires           error       rule reaches; exclusion in force
  //     <outside WORKER_SRC>       fires         no finding    exclusion does not leak
  //
  // The FIRST column of the FIRST row is the one an eye slides past, and it is
  // the only line that distinguishes "these files get different globals" from
  // "these files are not linted at all."
  //
  // WHY IT HAS TO BE EXCLUDED RATHER THAN OVERRIDDEN. Measured inside real
  // workerd (`wrangler dev --local`, compat 2026-06-01, no flags):
  // `globals.browser` is **1204 names of which 70 exist**. The spread admits
  // 1134 names that are not there, and `no-undef` stops being able to see a
  // reference to any of them. Two of the 1134 are `name` and `close` — ordinary
  // identifiers, so an undeclared local named either one silently resolves to a
  // "global" instead of failing lint. That is the bug class `no-undef` exists
  // for, switched off by the config meant to enforce it.
  //
  // `globals.worker` is NOT the fix and sounds like it is: same probe, **347
  // names, 70 defined**. It is the Web Workers SPEC surface — WebGL, WebGPU,
  // IndexedDB, USB, HID, canvas, media codecs — and workerd implements a corner
  // of it. It admits `name` and `close` too.
  // ---------------------------------------------------------------------------
  {
    ignores: WORKER_SRC,
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      // `webextensions` supplies `chrome` and `browser`. Without it every
      // `chrome.*` call in an extension repo is a `no-undef` error, which is a
      // large share of the noise in exactly the repos §15 most needs to reach.
      globals: { ...globals.browser, ...globals.node, ...globals.webextensions },
    },
  },

  // ---------------------------------------------------------------------------
  // WORKER SOURCE: the curated list, or nothing at all.
  //
  // Spread conditionally because flat config REFUSES an empty `files` array —
  // `TypeError: Key "files": Expected value to be a non-empty array` — so a
  // browser-only repo that left WORKER_SRC empty would get a config that does
  // not load. That failure is loud, which is the good kind; this keeps it from
  // happening at all.
  //
  // `NODE_TOOLING_GLOBALS` is deliberately NOT here. `process` and `Buffer` are
  // undefined in workerd without `nodejs_compat` (measured), so they are not
  // claims about the Worker runtime. A repo that needs them for its own config
  // and `scripts/*.mjs` grants them in a block scoped to those files.
  // ---------------------------------------------------------------------------
  ...(WORKER_SRC.length
    ? [
        {
          files: WORKER_SRC,
          languageOptions: {
            ecmaVersion: 2022,
            sourceType: 'module',
            globals: { ...WORKERD_GLOBALS },
          },
        },
      ]
    : []),
  {
    rules: {
      // THREE OPTIONS, TWO INDEPENDENT DECISIONS. They pull in opposite
      // directions on purpose, so do not "tidy" them into agreeing.
      //
      // (1) `caughtErrors: 'none'` — LOOSER than the ESLint 9+ default. ESLint 9
      // changed it from 'none' to 'all', so every `catch (e) {}` that ignores
      // its binding became an error on upgrade. Measured: 57 of 80
      // unused-variable findings estate-wide are caught errors, 33 of them the
      // same copied `test/harness.mjs` across the viewer family. This restores
      // the pre-9 default rather than editing 33 copies of a harness to say
      // `catch {}`. It costs no coverage: an EMPTY `catch {}` block is caught by
      // `no-empty`, a different rule, already `error` under recommended.
      //
      // (2) `argsIgnorePattern` / `varsIgnorePattern` of `^_` — the leading
      // underscore is a DECLARATION that a binding is deliberately unused.
      //
      // WHY, AND IT IS NOT STYLE. A parameter carrying a DEFAULT VALUE is
      // treated as an assignment, so `args: 'after-used'` does not spare it the
      // way it spares a plain parameter sitting before the last used one — and
      // when a later parameter IS used it cannot be deleted either, so the rule
      // produces a finding with no available fix. The live case, byte-identical
      // in two repos (`ferber.mykk.foo` and `intranet.mykk.foo`,
      // `src/lib/dataview/dvjs.mjs:27`):
      //
      //     fileLink(p, _embed = false, display)   // `display` is used
      //
      // `_embed` errors, and removing it shifts `display` into its slot and
      // breaks every caller. An unactionable finding is not a stricter gate — it
      // is the gate people learn to bypass, which is the whole argument of #156.
      // The underscore is the JavaScript community's existing convention for
      // this, so it adopts a signal rather than inventing one.
      //
      // THE TRIGGER IS THE DEFAULT, NOT THE POSITION, AND THIS COMMENT SAID
      // OTHERWISE UNTIL v2.70.0. Measured on eslint@10.10.0, all four shapes:
      //
      //     f(p, unused, used)          NOTHING — `after-used` spares it
      //     f(p, unused = 1, used)      'unused' is ASSIGNED A VALUE but never used
      //     f(p, used, unused)          'unused' is DEFINED but never used
      //     f(p, _unused = 1, used)     nothing, under this config
      //
      // Row 1 is why the old wording misleads: someone looking for "unused
      // positional parameters" finds none and concludes the rule change was
      // over-broad. Row 2's message is the VARIABLE form, not the argument
      // form — that is the tell, and following it is what caught this.
      //
      // MEASURED BEFORE IT WAS ADOPTED, across the 34 repos that would take this
      // config, on eslint@10.10.0: it silences EXACTLY the two `_embed`
      // findings above and changes nothing else. 32 repos unchanged, zero new
      // findings. Verified in the other direction too — a plain unused import
      // still errors, a plain unused trailing arg still errors, a plain dead
      // `const` still errors; only `^_` names go quiet.
      //
      // So this config is simultaneously LOOSER than the default on caught
      // errors and, until now, STRICTER than `resizewizard-api` on underscores.
      // That was two separate calls, not carelessness — and (2) is the one this
      // template had wrong.
      'no-unused-vars': [
        'error',
        { caughtErrors: 'none', argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },

  // ---------------------------------------------------------------------------
  // §15: required in any repo whose source renders HTML.
  //
  // WHY THE SCOPE IS `**/*.{js,mjs,cjs}` AND NOT A LIST OF DIRECTORIES OR ONE
  // EXTENSION. Read this before narrowing either half, because narrowing is how
  // this rule was inert on arrival — twice, in two unrelated ways.
  //
  // (1) THE PATH HALF. The shipped scope was `src/**/*.js`. Five repos have ZERO
  // files under `src/` — their JavaScript sits at the repo root — so the rule
  // matched nothing at all in them:
  //
  //     copywizard-extension       0 under src/,  5 .js at root
  //     capturewizard-extension    0 under src/, 10 .js at root
  //     bookmarkwizard-extension   0 under src/,  6 .js at root
  //     mykk.us-extension          0 under src/,  2 .js at root
  //     textwizard-tools           0 under src/,  1 .js at root
  //
  // Those are the browser extensions — the repos that render untrusted content
  // into a DOM, and so the ones this rule exists for. A security control that
  // covers everything except its highest-risk consumers is not a partial
  // control; it is a control that passes by not running.
  //
  // `*.js` + `src/**/*.js` would have fixed those five and NOTHING ELSE. The
  // estate already has a third layout and a fourth — `apps/<app>/src/`,
  // `worker/src/`, `js/`, `functions/` — and an enumerated list meets each new
  // one by silently matching zero files in it. That is the same defect again,
  // rediscovered later by whoever is unlucky. The `**/` prefix cannot fail that
  // way. Its failure mode is the opposite and the safe one: a layout nobody
  // anticipated gets linted, and if that surfaces vendored or generated code the
  // answer is a named entry in the ignores above, which is reviewable. Too many
  // findings is a conversation. Zero findings looks exactly like success.
  //
  // (2) THE EXTENSION HALF, which the path fix left behind. `**/*.js` matches
  // NEITHER `.mjs` NOR `.cjs`. Both are plain JavaScript that ESLint already
  // parses with no extra dependency and no parser option — they were excluded
  // only because the pattern named a single extension. Measured by planting ONE
  // byte-identical hazard three times and reading back which rules fired:
  //
  //     file          §15 rule   no-unused-vars (the control)
  //     hazard.js         1             1
  //     hazard.mjs        0             1   <-- linted, and not covered
  //     hazard.cjs        0             1   <-- linted, and not covered
  //
  // The control column is the whole point. `no-unused-vars` fired on all three,
  // so ESLint was demonstrably reading every file: the instrument worked and the
  // rule still said nothing. Widening the extension is free — same parser, same
  // dependencies, same fixture result (still 5 of 5, both negative controls
  // still clean).
  //
  // Measured across the 75 local clones with the ignores above applied: 371
  // `.js` and 149 `.mjs` (no `.cjs` in the estate yet). So the extension half
  // alone left 149 files of plain JavaScript unreachable — and 25 of the 58
  // repos that ship any plain JavaScript contain not one `.js` file, so the rule
  // was FULLY INERT in all 25. `uploadwizard-app` and every `*-viewer.us` are
  // among them.
  //
  // `.ts`, `.tsx`, AND `.astro` ARE REACHED BY THE OPT-IN BLOCK BELOW, NOT BY
  // THIS ONE. This block stays `{js,mjs,cjs}` deliberately: widening its glob
  // WITHOUT the parser makes ESLint hand a `.ts` file to espree and fail on the
  // first type annotation, so the glob and the parser are one change and cannot
  // be split. See "TYPESCRIPT AND ASTRO" below.
  // ---------------------------------------------------------------------------
  {
    files: ['**/*.{js,mjs,cjs}'],
    rules: { ...XSS_RULE },
  },

  // ---------------------------------------------------------------------------
  // TYPESCRIPT AND ASTRO — OPT-IN, BECAUSE IT COSTS TWO DEPENDENCIES.
  //
  // A repo containing `.ts`, `.tsx`, or `.astro` uncomments this block and adds
  // the parsers it needs:
  //
  //     npm i -D typescript-eslint            # .ts / .tsx
  //     npm i -D eslint-plugin-astro          # .astro (pulls astro-eslint-parser)
  //
  // WHY OPT-IN RATHER THAN ON BY DEFAULT. Both are real dependencies, and 111 of
  // the estate's 130 active repos contain no `.ts`/`.astro` at all — shipping the
  // imports unconditionally would make this config fail to load in every one of
  // them. Uncommenting is a deliberate act by a repo that has the files, which is
  // the same shape as WORKER_SRC and the opt-out block below.
  //
  // THE COST WAS MEASURED BEFORE THIS BLOCK WAS WRITTEN, ACROSS ALL SEVEN REPOS
  // THAT RUN THE GATE AND CONTAIN UNPARSEABLE FILES (2026-09-07). Findings the
  // parser newly reports, using THESE rules:
  //
  //     tgwab-account               4 files     0
  //     gatus                       2 files     0
  //     ferber.mykk.foo            15 files     0
  //     intranet.mykk.foo          19 files     0
  //     wizard-web                 89 files     2
  //     uploadwizard-app          143 files    10
  //     proton-mail-bridge-client  24 files    13 + 13 CLI false positives
  //
  // Four of seven are clean and the worst is ten. A parser that turned a green
  // gate into a wall of red would be a gate people switch off; this one is not.
  //
  // CARRY THE BASE RULE'S OPTIONS ACROSS. A replacement that keeps the rule and
  // drops its options is still a rule change — §15's own words, and this block
  // shipped in violation of them from v2.72.0 until now. Measured on
  // `uploadwizard-app`, same 148 files: **21** errors with the options dropped,
  // **13** with `caughtErrors: 'none'` restored, **6** with the `^_` patterns
  // restored too. So 15 of 21 were artifacts of this block rather than defects in
  // the repo — every `catch (e)` in 143 newly-linted files, plus deliberate
  // `_token` / `_tenantId` parameters the estate convention exists to exempt.
  // That ratio is how a gate gets switched off: not a decision, an accumulating
  // reason to stop reading the output.
  //
  // `templates/check-rule-preservation.mjs` CANNOT CATCH THIS, and that is not a
  // fault in it. It compares resolved rules for the same paths before and after a
  // diff. Before this block exists, a `.ts` file matches no config at all —
  // verified on `gatus`, whose `monitoring/workers/status-snapshot/src/index.ts`
  // is a real Worker entrypoint: `calculateConfigForFile` returned **undefined**
  // before and 195 rules after, while a sibling `.js` entrypoint resolved 65 rules
  // both times. Nothing was dropped, so the checker correctly reported OK. The
  // defect is a different class — *the options on a rule newly applied disagree
  // with the same repo's own equivalent* — and a before/after comparison has no
  // "before" to see it in. Keeping the two spellings' options identical here is
  // the only thing that prevents it.
  //
  // `@typescript-eslint/no-unused-vars` REPLACES THE BASE RULE, AND THIS IS THE
  // PART NOT TO SKIP. Base `no-unused-vars` does not understand type-only
  // imports or parameter properties. Measured on `uploadwizard-app`, same 143
  // files: base rule 102 findings, TS-aware rule 8. **~90% phantom.** Shipping
  // the base rule over TypeScript produces exactly the unactionable red this
  // block's measurement exists to avoid.
  //
  // `no-undef` IS OFF FOR TS, and that is not a weakening: TypeScript resolves
  // identifiers itself and reports unknown ones as compile errors, so the rule
  // is redundant there and fires on every ambient and type-only name. This is
  // typescript-eslint's own documented guidance, not a local concession.
  //
  // THE §15 XSS RULE IS RE-DECLARED HERE ON PURPOSE. The block above cannot
  // carry it (see its comment), so without this line a repo would gain a parser,
  // report `recommended` findings, look covered — and the one rule §15 exists
  // for would still not read a single `.ts` file. A gate that parses but does
  // not report is the same defect wearing a new costume.
  // ---------------------------------------------------------------------------
  // TO ADOPT: add these two imports at the top of this file, then delete the
  // leading `// ` from every line between the markers below. Nothing else moves.
  // The notes are on their own lines deliberately — a trailing `// ...` on a code
  // line becomes a syntax error the moment the leading `// ` is stripped.
  //
  //     import tseslint from 'typescript-eslint';
  //     import astro from 'eslint-plugin-astro';
  //
  // THIS CODE IS VERIFIED, NOT SKETCHED. Two forms that read correctly do not
  // work and were caught by running them:
  //   `...tseslint.configs.base` — TypeError, it is an object in v8, not an array.
  //     It is also unnecessary: `tseslint.parser` and `tseslint.plugin` are set
  //     directly below.
  //   `...astro.configs['flat/base'][1]` — loads the `.astro` block but drops the
  //     plugin registration at [0] and the embedded `<script>` blocks at [2]/[3].
  //     Spread the whole array.
  //
  // --- BEGIN TypeScript / Astro -------------------------------------------
  // {
  //   files: ['**/*.{ts,tsx}'],
  //   languageOptions: { parser: tseslint.parser },
  //   plugins: { '@typescript-eslint': tseslint.plugin },
  //   rules: {
  //     ...js.configs.recommended.rules,
  //     'no-undef': 'off',
  //     'no-unused-vars': 'off',
  //     '@typescript-eslint/no-unused-vars': [
  //       'error',
  //       { caughtErrors: 'none', argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
  //     ],
  //     ...XSS_RULE,
  //   },
  // },
  // ...astro.configs['flat/base'],
  // {
  //   files: ['**/*.astro'],
  //   rules: {
  //     ...js.configs.recommended.rules,
  //     'no-undef': 'off',
  //     ...XSS_RULE,
  //   },
  // },
  // --- END TypeScript / Astro ---------------------------------------------
  //
  // `.astro` KEEPS THE BASE `no-unused-vars`, AND THAT IS MEASURED RATHER THAN
  // AN OVERSIGHT. Astro frontmatter is TypeScript, so the same phantom-finding
  // argument appears to apply — it does not, because `astro.configs['flat/base']`
  // already parses the frontmatter through the TS parser and registers the
  // embedded-script blocks. Probed with a type-only import plus an `interface
  // Props extends HTMLAttributes<'div'>`: **0 findings**. Re-probe before
  // changing it.

  // ---------------------------------------------------------------------------
  // THE §15 KIT IS VENDORED, SO REPO-LOCAL STYLE DOES NOT APPLY TO IT.
  //
  // Both shipped files are specimens, not this repo's code. Their value is the
  // MEASUREMENT they encode -- a direct-child selector catches 2 of 5 hazards, a
  // descendant catches 5 of 5. If each repo reformats them to satisfy its own
  // style config the specimens diverge, the counts stop being comparable across
  // the estate, and the fixture stops being evidence and becomes decoration.
  // Any change to either file is a change to the STANDARD, not to the repo: it
  // lands in tgwab-standards and is re-vendored from there (DS §15).
  //
  // WHICH FILE ACTUALLY NEEDS THIS, BECAUSE IT IS NOT THE OBVIOUS ONE. The
  // unbraced `if (...) continue;` is in xss-lint-fixture.TEST.js, not in the
  // fixture -- the fixture contains no if/for/continue/break at all. The fixture
  // is also named in the global ignores above, so it is not linted in a repo
  // that adopts this config whole. An exemption naming only the fixture would
  // therefore be scoped to a file that has no offending line AND is not linted:
  // precise, inherited, and protecting nothing.
  //
  // The fixture IS still listed, and honestly: that entry is inert today and was
  // measured to be. It changes no outcome in either adoption shape -- whole
  // (fixture globally ignored, never linted) or partial, where repos merge the
  // §15 blocks into an existing config and keep their own `ignores`
  // (resizewizard-api is the live example). In the partial shape the fixture is
  // linted and does report errors, but they are the five deliberate XSS
  // findings, which no `curly` exemption touches. It is listed because §15
  // exempts the whole vendored kit from repo-local style and the config should
  // say what the standard says -- and so a future revision that gives the
  // fixture a conditional is covered without rediscovering this.
  //
  // SCOPED TO TWO FILENAMES, NOT TO A DIRECTORY. The adopting repo's own tests
  // keep `curly` and every other style rule. An exemption that leaks past its
  // two files is the silent version of this fix and looks identical to a working
  // one, so it is verified in both directions.
  //
  // KEEP THIS BLOCK LAST AMONG RULE BLOCKS. Flat config is last-wins; hoisted
  // above a repo's own style block, it is silently overridden.
  // ---------------------------------------------------------------------------
  {
    files: ['**/xss-lint-fixture.js', '**/xss-lint-fixture.test.js'],
    rules: { curly: 'off' },
  },

  // ---------------------------------------------------------------------------
  // THE OPT-OUT IS A DECLARATION, NOT AN ABSENCE.
  //
  // A repo that legitimately interpolates JSON into something that is not HTML
  // uncomments this block and names EVERY path with its reason. The point is the
  // same as MUSTER_OPT_OUT=1: a silence cannot be reviewed, and a repo that
  // simply never adopted the rule is indistinguishable from one that considered
  // it. A named exemption is a claim someone can check.
  //
  // Do NOT widen this to a whole directory to make a run green. One line per
  // reason, and if you cannot write the reason, the exemption is wrong.
  //
  // Known exemptions from the sweep of 75 clones, as worked examples:
  //
  //   proton-mail-bridge-client — 12 sites under src/: CLI stdout in --json
  //     mode, a JSON config write, an NDJSON audit append, an AppleScript
  //     string. None reaches a browser.
  //   tgwab-packages/packages/auth/src/licenseStore.js — storage payload.
  //   ipcow.com/apps/checkip/src/index.ts — a JSON API response.
  //
  // That last one is why "it returns a Response" cannot be the discriminator: a
  // Response is exactly what an HTML page is returned as too. The discriminator
  // is whether the string is ever parsed as HTML, and only a human knows that.
  // ---------------------------------------------------------------------------
  // {
  //   files: [
  //     'src/cli/output.js',      // --json mode writes to stdout, never a page
  //     'src/config/write.js',    // JSON config file on disk
  //   ],
  //   rules: { 'no-restricted-syntax': 'off' },
  // },
];

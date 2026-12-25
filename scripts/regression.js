// Dev-only regression checks for the fix round: typing, solved view, touch, recovery, saves, dates.
// Usage: node scripts/regression.js [base-url]
const { chromium } = require('/tmp/opencode/pw/node_modules/playwright-core')
const fs = require('node:fs')

const BASE = process.argv[2] || 'http://127.0.0.1:4173'
const EXE = '/usr/bin/chromium'
let passed = 0
let failed = 0
function ok(name, cond, detail = '') {
  if (cond) { passed++; console.log(`  ok  ${name}`) }
  else { failed++; console.log(`FAIL  ${name} ${detail}`) }
}

async function launch() {
  return chromium.launch({ executablePath: EXE, headless: true, args: ['--no-sandbox', '--disable-gpu', '--enable-unsafe-swiftshader'] })
}
async function newPage(browser, { width = 1366, height = 768, day = '20261224', hour = '19', hasTouch = false, isMobile = false, init } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, hasTouch, isMobile })
  if (init) await context.addInitScript(init)
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', e => errors.push(String(e.message || e)))
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
  await page.goto(`${BASE}/?day=${day}&hour=${hour}`, { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => window.__dearly && window.__dearly.frame() && window.__dearly.frame().runs.length > 0, null, { timeout: 20000 })
  await page.waitForTimeout(320)
  page._errors = errors
  return { context, page }
}
const runs = page => page.evaluate(() => window.__dearly.frame().runs.map(r => r.text))
const labels = page => page.evaluate(() => Array.from(document.querySelectorAll('#access button, #access-overlay button')).map(b => b.getAttribute('aria-label') || ''))
async function hasText(page, needle) { return (await runs(page)).some(t => t.includes(needle)) }
async function waitText(page, needle, timeout = 4000) {
  const start = Date.now()
  while (Date.now() - start < timeout) { if (await hasText(page, needle)) return true; await page.waitForTimeout(80) }
  return false
}
async function buttonInfo(page, match, { exact = false, index = 0 } = {}) {
  return page.evaluate(({ match, exact, index }) => {
    const nodes = Array.from(document.querySelectorAll('#access button, #access-overlay button'))
    const hits = nodes.filter(n => {
      const a = n.getAttribute('aria-label') || ''
      return exact ? a === match : (a === match || a.startsWith(match))
    })
    const n = hits[index]
    if (!n) return null
    const r = n.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, left: r.left, top: r.top, right: r.right, bottom: r.bottom, w: r.width, h: r.height, label: n.getAttribute('aria-label'), count: hits.length }
  }, { match, exact, index })
}
async function click(page, match, opts = {}) {
  const hit = await buttonInfo(page, match, opts)
  if (!hit) throw new Error(`no button ${JSON.stringify(match)}; have: ${(await labels(page)).slice(0, 30).join(' | ')}`)
  await page.mouse.click(hit.x, hit.y)
  await page.waitForTimeout(180)
  return hit
}
async function openSolve(page, title = 'Dig Here') {
  if (!(await buttonInfo(page, 'All puzzles'))) await click(page, 'Puzzles')
  else await click(page, 'All puzzles')
  await waitText(page, 'Full crosswords')
  await click(page, title)
  await page.waitForTimeout(300)
}
const cell = (page, row, col) => page.evaluate(({ row, col }) => {
  const nodes = Array.from(document.querySelectorAll('#access button'))
  const n = nodes.find(b => (b.getAttribute('aria-label') || '').startsWith(`Row ${row}, column ${col},`))
  return n ? n.getAttribute('aria-label') : null
}, { row, col })

async function testTyping(browser) {
  console.log('\n# typing, backspace, check word, reveal')
  const { context, page } = await newPage(browser)
  await click(page, 'Start solving')
  await page.waitForTimeout(250)
  await page.keyboard.type('twax', { delay: 35 })
  await page.waitForTimeout(180)
  ok('typed TWAX into 1 Across', (await cell(page, 1, 1))?.includes('letter T') && (await cell(page, 1, 4))?.includes('letter X'), await cell(page, 1, 4))
  await page.keyboard.press('Backspace')
  await page.waitForTimeout(150)
  ok('Backspace after auto-jump removes the typo X, not T', (await cell(page, 1, 4))?.includes('blank') && (await cell(page, 1, 1))?.includes('letter T'), `${await cell(page, 1, 1)} / ${await cell(page, 1, 4)}`)
  await page.keyboard.type('x', { delay: 30 })
  await page.waitForTimeout(150)
  await page.keyboard.press('F2')
  await page.waitForTimeout(250)
  const rs = await runs(page)
  const toast = rs.filter(t => /Across|Down|another look|wrong/.test(t)).join(' | ')
  ok('Check word checks the last edited entry and names it', /1 Across/.test(toast) && /another look/.test(toast), toast)
  ok('Check word catches the X after auto-jump', !/no wrong letters/i.test(toast), toast)
  ok('no errors in typing flow', page._errors.length === 0, page._errors.join('; '))
  await context.close()
}

async function testSolvedFlow(browser) {
  console.log('\n# completion hold, solved view, replay confirm, home View puzzle')
  const { context, page } = await newPage(browser)
  await click(page, 'Start solving')
  await page.waitForTimeout(250)
  await click(page, 'More')
  await click(page, 'Reveal puzzle')
  await click(page, 'Reveal puzzle', { exact: true })
  await page.waitForTimeout(220)
  ok('completion dialog waits while grid turns green', !(await labels(page)).includes('Play another'))
  await page.waitForTimeout(800)
  const done = await labels(page)
  ok('completion dialog opens after the hold', done.includes('Play another') && done.includes('Back to today') && done.includes('See the grid'), done.slice(-8).join(' | '))
  const focus = await page.evaluate(() => ({ tag: document.activeElement?.tagName, label: document.activeElement?.getAttribute('aria-label') || '' }))
  ok('completion focuses the dialog, not Play another', focus.label !== 'Play another', JSON.stringify(focus))
  await click(page, 'See the grid')
  await page.waitForTimeout(250)
  ok('See the grid shows the solved grid read-only', (await labels(page)).some(l => l === 'Play again') && !(await hasText(page, 'Play another')) && (await cell(page, 1, 1))?.includes('letter T'))
  await click(page, 'Play again')
  ok('Play again asks first', await waitText(page, 'Start this puzzle again?'))
  await click(page, 'Not yet')
  ok('cancel keeps the solved grid', (await cell(page, 1, 1))?.includes('letter T') && (await labels(page)).includes('Play again'))
  await click(page, 'Play again')
  await click(page, 'Start again')
  await page.waitForTimeout(250)
  ok('confirm resets the grid', (await cell(page, 1, 1))?.includes('blank') && (await labels(page)).includes('Check word'))
  // Home solved View puzzle opens the grid directly.
  await click(page, 'More')
  await click(page, 'Reveal puzzle')
  await click(page, 'Reveal puzzle', { exact: true })
  await page.waitForTimeout(1050)
  await click(page, 'Back to today')
  await page.waitForTimeout(350)
  ok('solved home card says View puzzle', (await labels(page)).some(l => l.startsWith('View puzzle')))
  await click(page, 'View puzzle')
  await page.waitForTimeout(300)
  ok('View puzzle opens the solved grid without a dialog', (await cell(page, 1, 1))?.includes('letter T') && !(await labels(page)).includes('Play another') && (await labels(page)).includes('Play again'))
  ok('no errors in solved flow', page._errors.length === 0, page._errors.join('; '))
  await context.close()
}

async function testTabletAndShort(browser) {
  console.log('\n# touch tablets, short/zoomed windows, F1 in More')
  for (const [w, h] of [[1180, 820], [1024, 768]]) {
    const { context, page } = await newPage(browser, { width: w, height: h, hasTouch: true, isMobile: true })
    await openSolve(page)
    const ls = await labels(page)
    const keys = ls.filter(l => /^[A-Z]$/.test(l))
    const bottom = await page.evaluate(() => Math.max(...Array.from(document.querySelectorAll('#access button')).map(b => b.getBoundingClientRect().bottom)))
    ok(`touch ${w}x${h} shows 26 letter keys`, keys.length === 26 && bottom <= h + 1, `keys=${keys.length} bottom=${bottom.toFixed(0)}`)
    if (keys.length) {
      const k = await buttonInfo(page, 'Q', { exact: true })
      await page.mouse.click(k.x, k.y)
      await page.waitForTimeout(200)
      ok(`touch ${w}x${h} tap types`, (await cell(page, 1, 1))?.includes('letter Q'))
    }
    await context.close()
  }
  {
    const { context, page } = await newPage(browser)
    await openSolve(page)
    await page.keyboard.press('.')
    await page.waitForTimeout(200)
    await page.keyboard.press('F1')
    await page.waitForTimeout(250)
    ok('F1 opens Help while More is open', await waitText(page, 'How to play'))
    await page.keyboard.press('Escape')
    await context.close()
  }
  {
    const { context, page } = await newPage(browser, { width: 1280, height: 390 })
    await openSolve(page)
    const before = await page.evaluate(() => window.__dearly.frame().runs.filter(r => /^Row 15/.test(r.text)).length)
    // wheel over the grid; the wide layout should scroll when it cannot fit.
    await page.mouse.move(400, 250)
    await page.mouse.wheel(0, 900)
    await page.waitForTimeout(300)
    const lastCell = await cell(page, 15, 15)
    ok('1280x390 can reach the bottom row by scrolling', !!lastCell, `before=${before} last=${lastCell}`)
    ok('1280x390 no errors', page._errors.length === 0, page._errors.join('; '))
    await context.close()
  }
  {
    const { context, page } = await newPage(browser, { width: 320, height: 256, hasTouch: true, isMobile: true })
    await openSolve(page)
    const info = await page.evaluate(() => {
      const bs = Array.from(document.querySelectorAll('#access button')).map(b => ({ l: b.getAttribute('aria-label') || '', r: b.getBoundingClientRect() }))
      const keys = bs.filter(b => /^[A-Z]$/.test(b.l))
      return { keys: keys.length, minW: keys.length ? Math.min(...keys.map(b => b.r.width)) : 0, minH: keys.length ? Math.min(...keys.map(b => b.r.height)) : 0, controls: bs.length }
    })
    ok('320x256 does not collapse into tiny split keys', info.keys === 0 || (info.minW >= 20 && info.minH >= 32), JSON.stringify(info))
    ok('no errors in 320x256', page._errors.length === 0, page._errors.join('; '))
    await context.close()
  }
}

async function testRecovery(browser) {
  console.log('\n# corrupt save, bad count, stale tab, storage failure, manifest')
  // Produce a valid save first.
  let validB64
  {
    const { context, page } = await newPage(browser)
    await click(page, 'Start solving')
    await page.keyboard.type('abc', { delay: 25 })
    await page.waitForTimeout(450)
    validB64 = await page.evaluate(() => localStorage.getItem('dearly.save.v1'))
    await context.close()
  }
  ok('valid save produced', !!validB64 && validB64.length > 100)
  const raw = Buffer.from(validB64 || '', 'base64')
  const corrupt = Buffer.from(raw); corrupt[9 + 13] = 255; corrupt[9 + 14] = 9
  const corruptB64 = corrupt.toString('base64')
  {
    const context = await browser.newContext({ viewport: { width: 1366, height: 768 } })
    await context.addInitScript(b64 => { try { localStorage.setItem('dearly.save.v1', b64) } catch {} }, corruptB64)
    const page = await context.newPage()
    await page.goto(`${BASE}/?day=20261224&hour=19`, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => window.__dearly && window.__dearly.frame() && window.__dearly.frame().runs.length > 0, null, { timeout: 20000 })
    await page.waitForTimeout(300)
    const alive = await page.evaluate(() => ({ dead: window.__dearly.ui.dead, runs: window.__dearly.frame().runs.length, controls: window.__dearly.frame().controls.length }))
    ok('corrupt cursor/direction save is repaired and boots', alive.dead === false && alive.runs > 0 && alive.controls > 0, JSON.stringify(alive))
    await context.close()
  }
  {
    const countBad = Buffer.from(raw); countBad[5] = 20
    const context = await browser.newContext({ viewport: { width: 1366, height: 768 } })
    await context.addInitScript(b64 => { try { localStorage.setItem('dearly.save.v1', b64) } catch {} }, countBad.toString('base64'))
    const page = await context.newPage()
    await page.goto(`${BASE}/?day=20261224&hour=19`, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => window.__dearly && window.__dearly.frame() && window.__dearly.frame().runs.length > 0, null, { timeout: 20000 })
    await page.waitForTimeout(700)
    const state = await page.evaluate(() => ({ bad: !!localStorage.getItem('dearly.save.bad'), alive: !window.__dearly.ui.dead, controls: window.__dearly.frame().controls.length }))
    ok('rejected save is preserved and app boots', state.bad && state.alive && state.controls > 0, JSON.stringify(state))
    await context.close()
  }
  {
    const context = await browser.newContext({ viewport: { width: 1366, height: 768 } })
    const a = await context.newPage()
    const b = await context.newPage()
    for (const p of [a, b]) {
      await p.goto(`${BASE}/?day=20261224&hour=19`, { waitUntil: 'domcontentloaded' })
      await p.waitForFunction(() => window.__dearly && window.__dearly.frame() && window.__dearly.frame().runs.length > 0, null, { timeout: 20000 })
    }
    await b.waitForTimeout(250)
    await click(b, 'Start solving')
    await b.keyboard.type('abc', { delay: 25 })
    await b.waitForTimeout(500)
    await a.close()
    await b.waitForTimeout(200)
    await b.reload({ waitUntil: 'domcontentloaded' })
    await b.waitForFunction(() => window.__dearly && window.__dearly.frame() && window.__dearly.frame().runs.length > 0, null, { timeout: 20000 })
    await b.waitForTimeout(350)
    const ls = await labels(b)
    ok('closing an idle tab keeps newer letters', ls.some(l => /, letter A,/.test(l)) && ls.some(l => /, letter B,/.test(l)) && ls.some(l => /, letter C,/.test(l)))
    await context.close()
  }
  {
    const context = await browser.newContext({ viewport: { width: 1366, height: 768 } })
    await context.addInitScript(() => {
      const orig = Storage.prototype.setItem
      Storage.prototype.setItem = function (k, v) {
        if (k === 'dearly.save.v1') throw new DOMException('quota', 'QuotaExceededError')
        return orig.call(this, k, v)
      }
    })
    const page = await context.newPage()
    await page.goto(`${BASE}/?day=20261224&hour=19`, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => window.__dearly && window.__dearly.frame() && window.__dearly.frame().runs.length > 0, null, { timeout: 20000 })
    await click(page, 'Start solving')
    await page.keyboard.type('a', { delay: 25 })
    await page.waitForTimeout(450)
    const warn = await page.evaluate(() => { const n = document.getElementById('storage-warning'); return { hidden: n.hidden, text: n.textContent } })
    ok('blocked storage shows a visible notice', warn.hidden === false && /can’t save/.test(warn.text), JSON.stringify(warn))
    await context.close()
  }
  {
    const { context, page } = await newPage(browser)
    const links = await page.evaluate(() => ({
      manifest: document.querySelector('link[rel=manifest]')?.href,
      apple: document.querySelector('link[rel=apple-touch-icon]')?.href,
      colorScheme: getComputedStyle(document.documentElement).colorScheme,
      fontSynthesis: getComputedStyle(document.documentElement).fontSynthesis,
      manifestLink: !!document.querySelector('link[rel=manifest]'),
    }))
    const r = await fetch(links.manifest)
    ok('manifest and apple-touch-icon are linked and served', links.manifestLink && links.apple && r.ok, JSON.stringify({ ...links, manifestStatus: r.status }))
    ok('light-only color-scheme is declared', links.colorScheme.includes('light'), links.colorScheme)
    ok('font-synthesis is disabled', links.fontSynthesis === 'none', links.fontSynthesis)
    await context.close()
  }
}

async function testDateAndReduced(browser) {
  console.log('\n# live date rollover, reduced motion change, announcements')
  {
    const context = await browser.newContext({ viewport: { width: 1366, height: 768 } })
    await context.addInitScript(() => {
      const RealDate = Date
      const base = new RealDate(2026, 11, 24, 23, 50, 0).getTime()
      let offset = 0
      window.__advance = ms => { offset += ms }
      class FakeDate extends RealDate {
        constructor(...args) { if (args.length === 0) super(base + offset); else super(...args) }
        static now() { return base + offset }
      }
      window.Date = FakeDate
    })
    const page = await context.newPage()
    await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => window.__dearly && window.__dearly.frame() && window.__dearly.frame().runs.length > 0, null, { timeout: 20000 })
    await page.waitForTimeout(300)
    const before = await runs(page)
    await page.evaluate(() => {
      window.__advance(9 * 60 * 60 * 1000)
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await page.waitForTimeout(500)
    const after = await runs(page)
    ok('returning next morning updates date/greeting', before.some(t => t.includes('December 24')) && after.some(t => t.includes('December 25')) && after.some(t => t.includes('Good morning')), `before=${before.filter(t => /December|Good /.test(t)).join(',')} after=${after.filter(t => /December|Good /.test(t)).join(',')}`)
    ok('next day rotates today card', before.includes('Dig Here') && after.includes('Lights Left On'), `${before.filter(t => /Dig Here|Lights Left On/.test(t))} -> ${after.filter(t => /Dig Here|Lights Left On/.test(t))}`)
    await context.close()
  }
  {
    const { context, page } = await newPage(browser)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.waitForTimeout(200)
    await click(page, 'Start solving')
    await click(page, 'More')
    await click(page, 'Reveal puzzle')
    await click(page, 'Reveal puzzle', { exact: true })
    await page.waitForTimeout(1100)
    const wake = await page.evaluate(() => window.__dearly.frame().wakeup.kind)
    ok('reduced motion turned on mid-visit stops confetti', wake === 'idle', wake)
    ok('no errors in reduced motion', page._errors.length === 0, page._errors.join('; '))
    await context.close()
  }
  {
    const { context, page } = await newPage(browser)
    await click(page, 'Start solving')
    await page.keyboard.type('ab', { delay: 40 })
    await page.waitForTimeout(250)
    const live = await page.evaluate(() => Array.from(document.querySelectorAll('[aria-live]')).map(n => n.textContent).join(' | '))
    ok('typing announces the selected square', /row|column|letter/i.test(live), live.slice(0, 180))
    const ax = await page.evaluate(() => document.body.innerText.length)
    const summary = await page.evaluate(() => document.getElementById('dearly-screen-summary')?.textContent || document.getElementById('dearly-summary')?.textContent || '')
    ok('hidden page summary exists for screen readers', summary.length > 0, summary.slice(0, 120))
    await context.close()
  }
}

async function testBootFailure(browser) {
  console.log('\n# failed boot shows fatal panel')
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 } })
  await context.route('**/surface.wasm', route => route.abort())
  const page = await context.newPage()
  await page.goto(`${BASE}/?day=20261224&hour=19`, { waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(1800)
  const fatal = await page.evaluate(() => { const n = document.getElementById('fatal'); return { hidden: n.hidden, text: n.textContent.trim().slice(0, 120), role: n.getAttribute('role') } })
  ok('failed boot shows fatal alert with Try again', fatal.hidden === false && fatal.role === 'alert' && /Try again/.test(fatal.text), JSON.stringify(fatal))
  await context.close()
}


async function testHoldOverlayAndReveal(browser) {
  console.log('\n# completion hold with dialog open, Reveal word on highlighted entry')
  {
    const { context, page } = await newPage(browser)
    await click(page, 'Start solving')
    await page.waitForTimeout(250)
    await click(page, 'More')
    await click(page, 'Reveal puzzle')
    await click(page, 'Reveal puzzle', { exact: true })
    await page.keyboard.press('F1')
    await page.waitForTimeout(1000)
    ok('completion waits while Help is open during the hold', !(await labels(page)).includes('Play another') && (await hasText(page, 'How to play')))
    await page.keyboard.press('Escape')
    await page.waitForTimeout(450)
    ok('completion opens after closing Help', (await labels(page)).includes('Play another') && (await labels(page)).includes('See the grid'))
    await context.close()
  }
  {
    const { context, page } = await newPage(browser)
    await click(page, 'Start solving')
    await page.waitForTimeout(250)
    await page.keyboard.type('twas', { delay: 30 })
    await page.waitForTimeout(200)
    await click(page, 'Reveal word')
    await click(page, 'Reveal word', { exact: true })
    await page.waitForTimeout(300)
    const r2 = await cell(page, 2, 1)
    const r1 = await cell(page, 1, 1)
    ok('Reveal word fills the highlighted entry, not the last typed one', r2?.includes('letter R') && r2?.includes('revealed') && r1?.includes('letter T') && (await hasText(page, 'Word revealed')), `${r1} / ${r2}`)
    await context.close()
  }
}

async function main() {
  const browser = await launch()
  try {
    await testTyping(browser)
    await testSolvedFlow(browser)
    await testHoldOverlayAndReveal(browser)
    await testTabletAndShort(browser)
    await testRecovery(browser)
    await testDateAndReduced(browser)
    await testBootFailure(browser)
  } finally {
    await browser.close()
  }
  console.log(`\n${passed} passed, ${failed} failed`)
  process.exit(failed ? 1 : 0)
}
main().catch(e => { console.error(e); process.exit(1) })

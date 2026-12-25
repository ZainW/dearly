// Dev-only sweep harness: capture every Dearly screen/state into an output directory.
// Usage: node scripts/snap-all.js [out-dir] [base-url]
const { chromium } = require('/tmp/opencode/pw/node_modules/playwright-core')
const fs = require('fs')
const path = require('path')

const OUT = process.argv[2] || '/tmp/opencode/sweep/before'
const BASE = process.argv[3] || 'http://127.0.0.1:4173'
const EXE = '/usr/bin/chromium'
fs.mkdirSync(OUT, { recursive: true })

async function newPage(browser, { width = 1366, height = 768, day = '20261224', hour = '19', reducedMotion = 'no-preference' } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, reducedMotion })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', e => errors.push(String(e.message || e)))
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
  await page.goto(`${BASE}/?day=${day}&hour=${hour}`, { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => window.__dearly && window.__dearly.frame() && window.__dearly.frame().runs.length > 0, null, { timeout: 20000 })
  await page.waitForTimeout(300)
  page._errors = errors
  return { context, page }
}

async function labels(page) {
  return page.evaluate(() => Array.from(document.querySelectorAll('#access button, #access-overlay button')).map(b => b.getAttribute('aria-label') || ''))
}

async function clickLabel(page, text, { exact = false, index = 0 } = {}) {
  const hit = await page.evaluate(({ text, exact, index }) => {
    const nodes = Array.from(document.querySelectorAll('#access button, #access-overlay button'))
    const matches = nodes.filter(n => {
      const a = n.getAttribute('aria-label') || ''
      return exact ? a === text : a === text || a.startsWith(text)
    })
    const n = matches[index]
    if (!n) return { error: `no button ${JSON.stringify(text)}; have: ${nodes.map(x => x.getAttribute('aria-label')).slice(0, 30).join(' | ')}` }
    const r = n.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
  }, { text, exact, index })
  if (hit.error) throw new Error(hit.error)
  await page.mouse.click(hit.x, hit.y)
  await page.waitForTimeout(180)
}

async function shot(page, name) {
  await page.waitForTimeout(120)
  await page.screenshot({ path: path.join(OUT, `${name}.png`) })
}

async function run(browser) {
  // Desktop home
  for (const [name, w, h] of [['home-1366x768', 1366, 768], ['home-1440x900', 1440, 900], ['home-1280x720', 1280, 720]]) {
    const { context, page } = await newPage(browser, { width: w, height: h })
    await shot(page, name)
    await context.close()
  }
  // Desktop solve + overlays
  {
    const { context, page } = await newPage(browser)
    await clickLabel(page, 'Start solving')
    await page.keyboard.type('dan', { delay: 40 })
    await page.waitForTimeout(300)
    await shot(page, 'solve-1366x768')
    await clickLabel(page, 'Pause'); await shot(page, 'pause-1366x768'); await clickLabel(page, 'Resume')
    await clickLabel(page, 'More'); await shot(page, 'menu-1366x768')
    await clickLabel(page, 'How to play'); await shot(page, 'help-1366x768'); await clickLabel(page, 'Got it')
    await clickLabel(page, 'More'); await clickLabel(page, 'Reveal puzzle'); await shot(page, 'reveal-1366x768'); await clickLabel(page, 'Not yet')
    await clickLabel(page, 'More'); await clickLabel(page, 'Clear puzzle'); await shot(page, 'clear-1366x768'); await clickLabel(page, 'Keep going')
    await clickLabel(page, 'More'); await clickLabel(page, 'Reveal puzzle'); await clickLabel(page, 'Reveal puzzle', { exact: true })
    await page.waitForTimeout(1100)
    await shot(page, 'completion-1366x768')
    await clickLabel(page, 'Back to today')
    await page.waitForTimeout(500)
    await shot(page, 'home-solved-1366x768')
    await context.close()
  }
  // Desktop library + mini/midi
  {
    const { context, page } = await newPage(browser)
    await clickLabel(page, 'All puzzles'); await shot(page, 'library-1366x768')
    const rows = await labels(page)
    const mini = rows.find(l => l.includes('5×5') && !l.includes('TODAY'))
    if (mini) { await clickLabel(page, mini, { exact: true }); await shot(page, 'mini-1366x768') }
    await context.close()
  }
  {
    const { context, page } = await newPage(browser)
    await clickLabel(page, 'All puzzles')
    const rows = await labels(page)
    const midi = rows.find(l => l.includes('7×7'))
    if (midi) { await clickLabel(page, midi, { exact: true }); await shot(page, 'midi-1366x768') }
    await context.close()
  }
  // Desktop 1280 solve
  {
    const { context, page } = await newPage(browser, { width: 1280, height: 720 })
    await clickLabel(page, 'Start solving'); await shot(page, 'solve-1280x720')
    await context.close()
  }
  // Mobile
  for (const [name, w, h] of [['home-390x844', 390, 844], ['home-320x568', 320, 568]]) {
    const { context, page } = await newPage(browser, { width: w, height: h, hour: '9' })
    await shot(page, name)
    await context.close()
  }
  {
    const { context, page } = await newPage(browser, { width: 390, height: 844, hour: '9' })
    await clickLabel(page, 'Start solving')
    await clickLabel(page, 'Row 1, column 1,')
    await page.waitForTimeout(450)
    await clickLabel(page, 'D', { exact: true })
    await page.waitForTimeout(250)
    await shot(page, 'solve-390x844')
    await clickLabel(page, 'Clues'); await shot(page, 'clues-390x844'); await clickLabel(page, 'Close', { exact: true })
    await context.close()
  }
  {
    const { context, page } = await newPage(browser, { width: 320, height: 568, hour: '9' })
    await clickLabel(page, 'Start solving')
    await clickLabel(page, 'Row 1, column 1,')
    await page.waitForTimeout(450)
    await shot(page, 'solve-320x568')
    await context.close()
  }
  {
    const { context, page } = await newPage(browser, { width: 390, height: 844, hour: '9' })
    await clickLabel(page, 'Puzzles'); await shot(page, 'library-390x844')
    await context.close()
  }
  {
    const { context, page } = await newPage(browser, { width: 390, height: 844, hour: '9' })
    await clickLabel(page, 'Help'); await shot(page, 'help-390x844')
    await context.close()
  }
  {
    const { context, page } = await newPage(browser, { width: 390, height: 844, hour: '9' })
    await clickLabel(page, 'Start solving'); await clickLabel(page, 'Row 1, column 1,'); await page.waitForTimeout(400)
    await clickLabel(page, 'More'); await clickLabel(page, 'Reveal puzzle'); await clickLabel(page, 'Reveal puzzle', { exact: true })
    await page.waitForTimeout(1100)
    await shot(page, 'completion-390x844')
    await context.close()
  }
  // Reduced motion completion
  {
    const { context, page } = await newPage(browser, { reducedMotion: 'reduce' })
    await clickLabel(page, 'Start solving'); await clickLabel(page, 'More'); await clickLabel(page, 'Reveal puzzle'); await clickLabel(page, 'Reveal puzzle', { exact: true })
    await page.waitForTimeout(500)
    await shot(page, 'completion-reduced-1366x768')
    await context.close()
  }
}

;(async () => {
  const browser = await chromium.launch({ executablePath: EXE, headless: true, args: ['--no-sandbox', '--disable-gpu-sandbox', '--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader'] })
  try { await run(browser) } finally { await browser.close() }
  console.log(`screens written to ${OUT}`)
})().catch(e => { console.error(e); process.exit(1) })

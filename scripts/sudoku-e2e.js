// Dev-only Sudoku browser flow checks.
// Usage: node scripts/sudoku-e2e.js [base-url]
const { chromium } = require('/tmp/opencode/pw/node_modules/playwright-core')
const fs = require('node:fs')

const BASE = process.argv[2] || 'http://127.0.0.1:4173'
const EXE = '/usr/bin/chromium'
const BANK = JSON.parse(fs.readFileSync(require('node:path').join(__dirname, 'sudoku_bank.json'), 'utf8'))
const SERIAL = Math.floor(Date.UTC(2026, 11, 24) / 86400000)
const [SOLUTION, MASK] = BANK[((SERIAL % 366) + 366) % 366]
let passed = 0
let failed = 0
function ok(name, cond, detail = '') {
  if (cond) { passed++; console.log(`  ok  ${name}`) }
  else { failed++; console.log(`FAIL  ${name} ${detail}`) }
}

async function launch() {
  return chromium.launch({ executablePath: EXE, headless: true, args: ['--no-sandbox', '--disable-gpu', '--enable-unsafe-swiftshader'] })
}
async function newPage(browser, { width = 1366, height = 768, day = '20261224', hour = '19', hasTouch = false, isMobile = false } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, hasTouch, isMobile })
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
function timeFrom(rs) {
  for (let i = 1; i + 1 < rs.length; i++) {
    if (rs[i] === ':' && /^\d+$/.test(rs[i - 1]) && /^\d+$/.test(rs[i + 1])) {
      let sec = ''
      for (let j = i + 1; j < rs.length && /^\d+$/.test(rs[j]); j++) sec += rs[j]
      return `${rs[i - 1]}:${sec}`
    }
  }
  return ''
}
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
  if (!hit) throw new Error(`no button ${JSON.stringify(match)}; have: ${(await labels(page)).slice(0, 40).join(' | ')}`)
  await page.mouse.click(hit.x, hit.y)
  await page.waitForTimeout(140)
  return hit
}
async function clickCell(page, r, c) {
  const hit = await buttonInfo(page, `Row ${r}, column ${c},`)
  if (!hit) throw new Error(`no cell ${r},${c}`)
  await page.mouse.click(hit.x, hit.y)
  await page.waitForTimeout(70)
}
const cellLabel = (page, r, c) => page.evaluate(({ r, c }) => {
  const n = Array.from(document.querySelectorAll('#access button')).find(b => (b.getAttribute('aria-label') || '').startsWith(`Row ${r}, column ${c},`))
  return n ? n.getAttribute('aria-label') : null
}, { r, c })
async function scrollToPlay(page, w, h) {
  for (let i = 0; i < 14; i++) {
    if (await buttonInfo(page, 'Play sudoku')) return
    await page.mouse.move(w / 2, h / 2)
    await page.mouse.wheel(0, 500)
    await page.waitForTimeout(180)
  }
}

async function testDesktop(browser) {
  console.log('\n# Sudoku desktop flow')
  const { context, page } = await newPage(browser)
  const homeRuns = await runs(page)
  ok('home shows Today’s Sudoku and Play sudoku', homeRuns.some(t => t.includes('Today’s Sudoku')) && (await labels(page)).some(l => l.startsWith('Play sudoku')))
  await click(page, 'Play sudoku')
  await page.waitForTimeout(300)
  const ls0 = await labels(page)
  const cells = ls0.filter(l => l.startsWith('Row '))
  const givens = ls0.filter(l => l.startsWith('Row ') && l.includes('given'))
  ok('Sudoku screen has 81 cells with 32 givens', cells.length === 81 && givens.length === 32, `cells=${cells.length} givens=${givens.length}`)
  ok('pad has digits 1–9 with remaining counts', [1, 2, 3, 4, 5, 6, 7, 8, 9].every(d => ls0.some(l => l.startsWith(`${d}, `) && l.includes('left'))))
  ok('notes/erase/check/reveal controls present', ls0.some(l => l.startsWith('Notes')) && ls0.includes('Erase') && ls0.includes('Check') && ls0.includes('Reveal'))
  ok('first empty cell is selected', (await cellLabel(page, 1, 1))?.includes('selected'))

  // Correct digit via keyboard, timer starts.
  await page.keyboard.press('2')
  await page.waitForTimeout(150)
  ok('keyboard digit enters the correct value', /^Row 1, column 1, 2, selected/.test(await cellLabel(page, 1, 1)), await cellLabel(page, 1, 1))
  await page.waitForTimeout(1200)
  ok('Sudoku timer runs after first entry', /^0:0[1-9]$/.test(timeFrom(await runs(page))), timeFrom(await runs(page)))

  // Notes: toggle N, add notes to r1c7, enter wrong digit, check, erase restores notes.
  await clickCell(page, 1, 7)
  await page.keyboard.press('n')
  await page.waitForTimeout(120)
  ok('N toggles notes on', (await labels(page)).some(l => /^Notes,? on/i.test(l) || l === 'Notes on'))
  await page.keyboard.press('3')
  await page.keyboard.press('7')
  await page.waitForTimeout(120)
  ok('notes pencil into an empty cell', /notes 3 7/i.test(await cellLabel(page, 1, 7)), await cellLabel(page, 1, 7))
  await page.keyboard.press('n')
  await page.waitForTimeout(100)
  await page.keyboard.press('2')
  await page.waitForTimeout(150)
  const wrongLabel = await cellLabel(page, 1, 7)
  ok('wrong digit marks the cell repeated/wrong', wrongLabel?.includes('2') && /repeated nearby|wrong/i.test(wrongLabel), wrongLabel)
  await page.keyboard.press('F2')
  await page.waitForTimeout(220)
  ok('Check reports the mistake', await waitText(page, 'another look'))
  await page.keyboard.press('Backspace')
  await page.waitForTimeout(150)
  ok('erasing a digit brings its notes back', /notes 3 7/i.test(await cellLabel(page, 1, 7)), await cellLabel(page, 1, 7))

  // Reveal square confirm.
  await click(page, 'Reveal')
  await page.waitForTimeout(150)
  ok('Reveal asks first', await waitText(page, 'Reveal this square?'))
  await click(page, 'Reveal square', { exact: true })
  await page.waitForTimeout(300)
  ok('Reveal fills the selected square and marks it revealed', (await cellLabel(page, 1, 7))?.includes('7') && (await cellLabel(page, 1, 7))?.includes('revealed'), await cellLabel(page, 1, 7))

  // Pause freezes the clock.
  await click(page, 'Pause')
  ok('Sudoku pause dialog opens', await waitText(page, 'The clock is stopped'))
  const before = await page.evaluate(() => Array.from(document.querySelectorAll('#access-overlay button')).map(b => b.getAttribute('aria-label')))
  ok('pause dialog has Resume', before.includes('Resume'))
  await click(page, 'Resume')
  await page.waitForTimeout(200)

  // Save and reload restores Sudoku.
  await page.waitForTimeout(400)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => window.__dearly && window.__dearly.frame() && window.__dearly.frame().runs.length > 0, null, { timeout: 20000 })
  await page.waitForTimeout(400)
  ok('reload restores the Sudoku screen and entries', (await cellLabel(page, 1, 1))?.includes('2') && (await cellLabel(page, 1, 7))?.includes('7') && (await cellLabel(page, 1, 7))?.includes('revealed'))

  // Menu, Help and Clear confirm.
  await click(page, 'More')
  await page.waitForTimeout(150)
  const menu = await labels(page)
  ok('Sudoku More menu has Check, Reveal square, Clear, Help, Today', menu.some(l => l === 'Check') && menu.some(l => l.startsWith('Reveal square')) && menu.some(l => l.startsWith('Clear sudoku')) && menu.some(l => l.startsWith('How to play')) && menu.includes('Back to today'), menu.slice(-10).join(' | '))
  await click(page, 'Clear sudoku')
  ok('Clear sudoku asks first', await waitText(page, 'Clear this sudoku?'))
  await click(page, 'Keep going')
  await page.waitForTimeout(150)
  ok('cancel keeps Sudoku entries', (await cellLabel(page, 1, 1))?.includes('2'))
  await click(page, 'More')
  await click(page, 'How to play')
  await page.waitForTimeout(200)
  ok('Sudoku Help explains the rules', (await runs(page)).some(t => t.includes('Every row, column')) && (await runs(page)).some(t => t.includes('3×3 box')))
  await page.keyboard.press('Escape')
  await page.waitForTimeout(200)

  // Fill the rest from the solution and finish.
  for (let i = 0; i < 81; i++) {
    if (MASK[i] === '1') continue
    const r = Math.floor(i / 9) + 1, c = (i % 9) + 1
    const lab = await cellLabel(page, r, c)
    if (lab && lab.includes('revealed')) continue
    await clickCell(page, r, c)
    await page.keyboard.press(SOLUTION[i])
    await page.waitForTimeout(18)
  }
  await page.waitForTimeout(250)
  ok('completed grid holds before the dialog', !(await labels(page)).includes('See the grid'))
  await page.waitForTimeout(900)
  const done = await labels(page)
  ok('Sudoku completion dialog opens', done.includes('See the grid') && done.includes('Back to today'), done.slice(-10).join(' | '))
  ok('completion marks assisted solve', (await runs(page)).some(t => t.includes('Solved, together.')) && (await runs(page)).some(t => /^1$/.test(t)))
  await click(page, 'See the grid')
  await page.waitForTimeout(250)
  ok('See the grid shows solved Sudoku read-only', (await labels(page)).some(l => l === 'Play again') && !(await labels(page)).includes('See the grid'))
  await click(page, 'Play again')
  ok('Play again asks first', await waitText(page, 'Start this sudoku again?'))
  await click(page, 'Not yet')
  ok('cancel keeps the solved grid', (await cellLabel(page, 1, 1))?.includes('2'))
  await click(page, 'Play again')
  await click(page, 'Start again')
  await page.waitForTimeout(300)
  ok('Start again resets to givens', (await cellLabel(page, 1, 1))?.includes('empty') && (await labels(page)).some(l => l.startsWith('Notes')))
  ok('no errors on desktop Sudoku', page._errors.length === 0, page._errors.join('; '))
  await context.close()
}

async function testMobile(browser) {
  console.log('\n# Sudoku mobile + landscape + tablet')
  for (const [name, w, h, touch] of [['phone 390', 390, 844, true], ['phone 320', 320, 568, true], ['landscape 844x390', 844, 390, true], ['tablet 1180x820', 1180, 820, true]]) {
    const { context, page } = await newPage(browser, { width: w, height: h, hasTouch: touch, isMobile: touch })
    await scrollToPlay(page, w, h)
    const play = await buttonInfo(page, 'Play sudoku') || await buttonInfo(page, 'Play sudoku')
    ok(`${name}: home reaches Play sudoku`, !!play)
    if (play) {
      await page.mouse.click(play.x, play.y)
      await page.waitForTimeout(350)
      const ls = await labels(page)
      const keys = ls.filter(l => /^[1-9], /.test(l))
      const bottom = await page.evaluate(() => Math.max(...Array.from(document.querySelectorAll('#access button')).map(b => b.getBoundingClientRect().bottom)))
      ok(`${name}: Sudoku grid, pad and controls visible`, ls.filter(l => l.startsWith('Row ')).length === 81 && keys.length === 9 && bottom <= h + 1, `cells=${ls.filter(l => l.startsWith('Row ')).length} keys=${keys.length} bottom=${bottom.toFixed(0)}`)
      const empty = await buttonInfo(page, 'Row 1, column 1,')
      if (empty) {
        await page.mouse.click(empty.x, empty.y)
        await page.waitForTimeout(120)
        const k2 = await buttonInfo(page, '2, ')
        if (k2) { await page.mouse.click(k2.x, k2.y); await page.waitForTimeout(200) }
        ok(`${name}: tapping a cell and digit fills it`, (await cellLabel(page, 1, 1))?.includes('2'))
      }
      await page.screenshot({ path: `/tmp/opencode/sweep/after2/sudoku-${name.replace(/[^a-z0-9]+/gi, '-')}.png` })
      ok(`${name}: no errors`, page._errors.length === 0, page._errors.join('; '))
    }
    await context.close()
  }
}

async function main() {
  const browser = await launch()
  try {
    await testDesktop(browser)
    await testMobile(browser)
  } finally { await browser.close() }
  console.log(`\n${passed} passed, ${failed} failed`)
  process.exit(failed ? 1 : 0)
}
main().catch(e => { console.error(e); process.exit(1) })

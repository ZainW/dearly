// Dev-only end-to-end checks for Dearly's built app.
// Usage: node scripts/e2e.js [base-url]
const { chromium } = require('/tmp/opencode/pw/node_modules/playwright-core')
const assert = require('node:assert/strict')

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

async function newPage(browser, { width = 1366, height = 768, day = '20261224', hour = '19', reducedMotion = 'no-preference' } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, reducedMotion })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', e => errors.push(String(e.message || e)))
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
  await page.goto(`${BASE}/?day=${day}&hour=${hour}`, { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => window.__dearly && window.__dearly.frame() && window.__dearly.frame().runs.length > 0, null, { timeout: 20000 })
  await page.waitForTimeout(350)
  page._errors = errors
  return { context, page }
}

async function runs(page) {
  return page.evaluate(() => window.__dearly.frame().runs.map(r => r.text))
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
    if (!n) return { error: `no button ${JSON.stringify(text)}; have: ${nodes.map(x => x.getAttribute('aria-label')).slice(0, 40).join(' | ')}` }
    const r = n.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, label: n.getAttribute('aria-label'), count: matches.length }
  }, { text, exact, index })
  if (hit.error) throw new Error(hit.error)
  await page.mouse.click(hit.x, hit.y)
  await page.waitForTimeout(180)
  return hit
}

async function hasText(page, needle) {
  const rs = await runs(page)
  return rs.some(t => t.includes(needle))
}

async function waitText(page, needle, timeout = 4000) {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    if (await hasText(page, needle)) return true
    await page.waitForTimeout(80)
  }
  return false
}

function timeFrom(runs) {
  // The timer is painted as separate minute / colon / second runs in some builds.
  for (let i = 1; i + 1 < runs.length; i++) {
    if (runs[i] === ':' && /^\d+$/.test(runs[i - 1]) && /^\d+$/.test(runs[i + 1])) {
      let sec = ''
      for (let j = i + 1; j < runs.length && /^\d+$/.test(runs[j]); j++) sec += runs[j]
      return `${runs[i - 1]}:${sec}`
    }
  }
  const t = runs.find(x => /^\d+:\d\d(?::\d\d)?$/.test(x))
  return t || ''
}

async function todayTitle(page) {
  const rs = await runs(page)
  const i = rs.findIndex(t => t.includes('CROSSWORD') && (t.includes("TODAY'S") || t.includes('TODAY’S')))
  return i >= 0 ? (rs[i + 1] || null) : null
}

async function isSolve(page) {
  const ls = await labels(page)
  return ls.includes('Check word') && ls.includes('Reveal word')
}

async function testCore(browser) {
  console.log('\n# core flow on laptop (1366x768)')
  const { context, page } = await newPage(browser)
  const rs0 = await runs(page)
  ok('home renders', rs0.includes('Dearly') && rs0.some(t => t.includes('Today’s Sudoku')))
  ok('shelf lists Sudoku', rs0.some(t => t.includes('Sudoku')) && (await labels(page)).some(l => l.startsWith('Play sudoku')))
  ok('today card shows a crossword', rs0.some(t => t.includes('CROSSWORD')) && (await todayTitle(page)) !== null)
  ok('home has no errors', page._errors.length === 0, page._errors.join('; '))

  await clickLabel(page, 'Start solving')
  await page.waitForTimeout(250)
  ok('solve screen opens', (await isSolve(page)) && !(await hasText(page, 'Today’s Sudoku')))
  ok('clue bar shows a direction', (await runs(page)).some(t => /^\d+ (Across|Down)$/.test(t)))
  await page.keyboard.type('abc', { delay: 40 })
  await page.waitForTimeout(1250)
  const rs1 = await runs(page)
  ok('typing fills the grid', ['A', 'B', 'C'].every(x => rs1.includes(x)), rs1.slice(0, 30).join('|'))
  ok('timer runs after first letter', /^0:0[1-9]$/.test(timeFrom(rs1)), `time=${timeFrom(rs1)}`)
  await page.waitForTimeout(450)
  const saved = await page.evaluate(() => localStorage.getItem('dearly.save.v1') || '')
  ok('progress is saved', saved.length > 40)

  // Reload restores the solve screen, letters, and a running clock.
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => window.__dearly && window.__dearly.frame() && window.__dearly.frame().runs.length > 0, null, { timeout: 20000 })
  await page.waitForTimeout(1300)
  const rs2 = await runs(page)
  ok('reload restores solve screen', (await isSolve(page)) && !(await hasText(page, 'Today’s Sudoku')))
  ok('reload restores letters', ['A', 'B', 'C'].every(x => rs2.includes(x)))
  ok('reload resumes the timer', /^0:0[2-9]$/.test(timeFrom(rs2)), `time=${timeFrom(rs2)}`)

  // Backspace, arrow, and replacement.
  const typedBefore = (await labels(page)).filter(l => /, letter [ABC],/.test(l)).length
  await page.keyboard.press('Backspace')
  await page.waitForTimeout(120)
  const typedAfter = (await labels(page)).filter(l => /, letter [ABC],/.test(l)).length
  ok('Backspace clears the previous square', typedAfter === typedBefore - 1, `${typedBefore} -> ${typedAfter}`)
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.type('z')
  await page.waitForTimeout(120)
  ok('arrow + typing replaces a letter', (await runs(page)).includes('Z'))

  // Pause freezes the clock; resume restarts it.
  await clickLabel(page, 'Pause')
  ok('pause overlay shows', await waitText(page, 'The clock is stopped'))
  const beforePause = timeFrom(await runs(page))
  await page.waitForTimeout(1200)
  const duringPause = timeFrom(await runs(page))
  ok('pause freezes the clock', beforePause === duringPause, `${beforePause} -> ${duringPause}`)
  await clickLabel(page, 'Resume')
  await page.waitForTimeout(1200)
  const afterPause = timeFrom(await runs(page))
  ok('resume restarts the clock', afterPause !== duringPause, `${duringPause} -> ${afterPause}`)

  // Check word reports a wrong letter.
  await clickLabel(page, 'Check')
  ok('check reports a wrong letter', await waitText(page, 'another look'))
  ok('no errors after core flow', page._errors.length === 0, page._errors.join('; '))
  await context.close()
}

async function testOverlays(browser) {
  console.log('\n# overlays, library, and completion')
  const { context, page } = await newPage(browser, { width: 1280, height: 800 })
  await clickLabel(page, 'All puzzles')
  ok('library opens', await waitText(page, 'Full crosswords'))
  const libLabels = await labels(page)
  const puzzleRows = libLabels.filter(l => l.includes('×'))
  ok('library lists every puzzle', puzzleRows.length >= 8, `rows=${puzzleRows.length}`)

  // Help from the menu.
  await clickLabel(page, 'Close', { exact: true })
  await clickLabel(page, 'Start solving')
  await clickLabel(page, 'More')
  ok('menu opens', (await labels(page)).some(l => l === 'Check puzzle' || l.startsWith('Check puzzle')))
  await clickLabel(page, 'How to play')
  ok('help opens', await waitText(page, 'Progress saves in this browser'))
  await clickLabel(page, 'Got it')
  ok('help closes back to the puzzle', await isSolve(page))

  // Reveal confirm -> cancel.
  await clickLabel(page, 'More')
  await clickLabel(page, 'Reveal puzzle')
  ok('reveal confirm names the scope', await waitText(page, 'Reveal the whole puzzle?'))
  await clickLabel(page, 'Not yet')
  ok('cancel keeps the puzzle unsolved', !(await hasText(page, 'CROSSWORD COMPLETE')))

  // Clear confirm.
  await clickLabel(page, 'More')
  await clickLabel(page, 'Clear puzzle')
  ok('clear confirm opens', await waitText(page, 'Clear this puzzle?'))
  await clickLabel(page, 'Keep going')
  ok('clear cancel keeps the grid', await isSolve(page))

  // Reveal puzzle -> completion.
  await clickLabel(page, 'More')
  await clickLabel(page, 'Reveal puzzle')
  await clickLabel(page, 'Reveal puzzle', { exact: true })
  await page.waitForTimeout(1050)
  const doneLabels = await labels(page)
  ok('completion overlay opens', doneLabels.includes('Play another') && doneLabels.includes('Back to today'))
  const rs = await runs(page)
  ok('completion marks an assisted solve', (rs.includes('Solved, together.') || rs.some(t => t.includes('Solved, with a little help.')) || rs.includes('Beautifully done.')) && (rs.includes('Reveal') || rs.includes('Assisted')))
  ok('completion offers both next steps', (await labels(page)).includes('Back to today') && (await labels(page)).includes('Play another'))

  // Play another -> library; pick the second puzzle.
  await clickLabel(page, 'Play another')
  ok('play another opens library', await waitText(page, 'Full crosswords'))
  const rows2 = (await labels(page)).filter(l => l.includes('15×15') && !l.includes('TODAY') && !l.includes('SOLVED'))
  ok('library has another unsolved puzzle', rows2.length >= 1, `rows=${rows2.length}`)
  if (rows2.length) await clickLabel(page, rows2[0], { exact: true })
  ok('picking a puzzle opens it', await isSolve(page))
  const rs2 = await runs(page)
  ok('library puzzle is not already solved', !rs2.some(t => t.includes('CROSSWORD COMPLETE')))

  // Back to today, then reload: solved state should persist on home.
  await clickLabel(page, 'Today', { exact: true })
  await page.waitForTimeout(400)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => window.__dearly && window.__dearly.frame() && window.__dearly.frame().runs.length > 0, null, { timeout: 20000 })
  await page.waitForTimeout(500)
  const homeRuns = await runs(page)
  ok('home shows the solved today card after reload', homeRuns.includes('View puzzle') && homeRuns.some(t => t.includes('Solved')))
  ok('no errors in overlay flow', page._errors.length === 0, page._errors.join('; '))
  await context.close()
}

async function testDates(browser) {
  console.log('\n# daily rotation')
  const a = await newPage(browser, { day: '20261224', hour: '9' })
  const ta = await todayTitle(a.page)
  const morning = await runs(a.page)
  ok('morning greeting', morning.some(t => t.startsWith('Good morning,')))
  await a.context.close()
  const b = await newPage(browser, { day: '20261225', hour: '21' })
  const tb = await todayTitle(b.page)
  const evening = await runs(b.page)
  ok('evening greeting', evening.some(t => t.startsWith('Good evening,')))
  ok('next day rotates the puzzle', ta !== null && tb !== null && ta !== tb, `${ta} -> ${tb}`)
  await b.context.close()
}

async function testMobile(browser) {
  console.log('\n# mobile 390x844')
  const { context, page } = await newPage(browser, { width: 390, height: 844, hour: '9' })
  ok('mobile home renders', (await runs(page)).includes('Dearly'))
  await clickLabel(page, 'Start solving')
  await page.waitForTimeout(300)
  // The on-screen keyboard appears once a square is tapped on a phone.
  await clickLabel(page, 'Row 1, column 1,')
  await page.waitForTimeout(250)
  const kb = await labels(page)
  ok('on-screen keyboard is present', kb.includes('Q') && kb.includes('Delete') && kb.some(l => l.startsWith('Switch to')) && kb.includes('Clues'))
  // Tap the on-screen Q key (exact label; pick the last one in DOM).
  const qIndex = await page.evaluate(() => {
    const nodes = Array.from(document.querySelectorAll('#access button, #access-overlay button'))
    return nodes.map(n => n.getAttribute('aria-label')).filter(x => x === 'Q').length - 1
  })
  await clickLabel(page, 'Q', { exact: true, index: qIndex })
  await page.waitForTimeout(250)
  ok('tapping a key fills the square', (await labels(page)).some(l => l.startsWith('Row 1, column 1, letter Q')))
  await clickLabel(page, 'Clues')
  await page.waitForTimeout(250)
  const sheet = await labels(page)
  ok('clues sheet opens', sheet.includes('Across') && sheet.includes('Down') && sheet.includes('Close'))
  await clickLabel(page, 'Down', { exact: true })
  await page.waitForTimeout(200)
  ok('clues sheet switches to Down', (await labels(page)).some(l => /^1 /.test(l)) && (await runs(page)).includes('Down'))
  await clickLabel(page, 'Close', { exact: true })
  ok('clues sheet closes', await isSolve(page))
  ok('no errors on mobile', page._errors.length === 0, page._errors.join('; '))
  await context.close()
}

async function testReduced(browser) {
  console.log('\n# reduced motion')
  const { context, page } = await newPage(browser, { reducedMotion: 'reduce' })
  await clickLabel(page, 'Start solving')
  await clickLabel(page, 'More')
  await clickLabel(page, 'Reveal puzzle')
  await clickLabel(page, 'Reveal puzzle', { exact: true })
  await page.waitForTimeout(1050)
  ok('reduced-motion completion opens', (await labels(page)).includes('Play another'))
  ok('no errors with reduced motion', page._errors.length === 0, page._errors.join('; '))
  await context.close()
}

async function main() {
  const browser = await launch()
  try {
    await testCore(browser)
    await testOverlays(browser)
    await testDates(browser)
    await testMobile(browser)
    await testReduced(browser)
  } finally {
    await browser.close()
  }
  console.log(`\n${passed} passed, ${failed} failed`)
  process.exit(failed ? 1 : 0)
}
main().catch(e => { console.error(e); process.exit(1) })

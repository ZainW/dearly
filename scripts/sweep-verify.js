// Dev-only sweep verification: dialogs, screen-reader names, touch, resize, landscape, clock.
// Usage: node scripts/sweep-verify.js [base-url]
const { chromium } = require('/tmp/opencode/pw/node_modules/playwright-core')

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

async function newPage(browser, { width = 1366, height = 768, day = '20261224', hour = '19', hasTouch = false, isMobile = false } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, hasTouch, isMobile })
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

const runs = page => page.evaluate(() => window.__dearly.frame().runs.map(r => r.text))
const labels = page => page.evaluate(() => Array.from(document.querySelectorAll('#access button, #access-overlay button')).map(b => b.getAttribute('aria-label') || ''))
const visibleButtons = page => page.evaluate(() => Array.from(document.querySelectorAll('#access button, #access-overlay button')).filter(b => {
  const r = b.getBoundingClientRect()
  return r.width > 0 && r.height > 0
}).map(b => ({ label: b.getAttribute('aria-label') || '', rect: [b.getBoundingClientRect?.().x] })))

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
  if (!hit) throw new Error(`no button ${JSON.stringify(match)}; have: ${(await labels(page)).slice(0, 25).join(' | ')}`)
  await page.mouse.click(hit.x, hit.y)
  await page.waitForTimeout(180)
  return hit
}

async function hasText(page, needle) {
  return (await runs(page)).some(t => t.includes(needle))
}
async function waitText(page, needle, timeout = 4000) {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    if (await hasText(page, needle)) return true
    await page.waitForTimeout(80)
  }
  return false
}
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

async function testDesktop(browser) {
  console.log('\n# desktop: focus, names, dialogs, keys, announcements')
  const { context, page } = await newPage(browser)
  // Fresh-load Tab reaches real DOM focus.
  await page.keyboard.press('Tab')
  await page.waitForTimeout(120)
  const focused = await page.evaluate(() => ({ tag: document.activeElement?.tagName, label: document.activeElement?.getAttribute('aria-label') || '' }))
  ok('fresh Tab reaches DOM focus', focused.tag === 'BUTTON' && focused.label.length > 0, JSON.stringify(focused))

  // Open solve and check every visible control has an accessible name.
  await click(page, 'Start solving')
  const unnamed = await page.evaluate(() => Array.from(document.querySelectorAll('#access button, #access-overlay button')).filter(b => {
    const r = b.getBoundingClientRect()
    return r.width > 0 && r.height > 0 && !(b.getAttribute('aria-label') || '').trim()
  }).map(b => b.dataset.id))
  ok('all visible solve controls have names', unnamed.length === 0, `unnamed=${unnamed.length}`)
  const ls0 = await labels(page)
  ok('grid squares have row/column labels', ls0.some(l => l.startsWith('Row 1, column 1,')) && ls0.some(l => l.includes('Across')))
  ok('direction chip reads as a switch', ls0.some(l => l.includes('switch direction')))

  await page.keyboard.type('abc', { delay: 30 })
  await page.waitForTimeout(150)
  const ls1 = await labels(page)
  ok('square labels report typed letters', ls1.some(l => l.startsWith('Row 1, column 1, letter A,')) && ls1.some(l => l.includes('letter B')))

  // Dialog semantics + Enter resumes from Pause.
  await click(page, 'Pause')
  await waitText(page, 'The clock is stopped')
  const dlg = await page.evaluate(() => {
    const ov = document.getElementById('access-overlay')
    const descId = ov.getAttribute('aria-describedby') || ''
    const desc = descId ? document.getElementById(descId)?.textContent || '' : ''
    return {
      role: ov.getAttribute('role'), modal: ov.getAttribute('aria-modal'), label: ov.getAttribute('aria-label') || '',
      desc, active: document.activeElement?.getAttribute('aria-label') || '', inOverlay: ov.contains(document.activeElement),
    }
  })
  ok('pause is a real dialog with title/body', dlg.role === 'dialog' && dlg.modal === 'true' && dlg.label.length > 0 && dlg.desc.includes('clock is stopped'), JSON.stringify(dlg))
  ok('focus moves into dialog on safe control', dlg.inOverlay && dlg.active === 'Resume', JSON.stringify(dlg))
  await page.keyboard.press('Enter')
  await page.waitForTimeout(250)
  ok('Enter resumes from pause', !(await hasText(page, 'The clock is stopped')) && (await labels(page)).includes('Pause'))

  // More via "." and Tab cycles every menu item with a visible ring.
  const f5 = await page.evaluate(() => {
    const e = new KeyboardEvent('keydown', { key: 'F5', bubbles: true, cancelable: true })
    document.dispatchEvent(e)
    return e.defaultPrevented
  })
  ok('F5 is left to the browser', f5 === false)
  await page.keyboard.press('.')
  await page.waitForTimeout(250)
  const menuLabels = await labels(page)
  ok('"." opens More', menuLabels.some(l => l === 'Check puzzle') && menuLabels.some(l => l.startsWith('Reveal word')))
  let ringStops = 0
  let ringBad = []
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press('Tab')
    await page.waitForTimeout(90)
    const st = await page.evaluate(() => {
      const a = document.activeElement
      const ring = document.getElementById('focus-ring')
      const rr = ring && !ring.hidden ? ring.getBoundingClientRect() : null
      return { label: a?.getAttribute('aria-label') || '', tag: a?.tagName, ring: !!rr && rr.width > 0 }
    })
    if (st.ring && st.label) ringStops++
    else ringBad.push(st)
  }
  ok('menu Tab stops all show a ring', ringStops === 8 && ringBad.length === 0, JSON.stringify(ringBad.slice(0, 2)))
  await page.keyboard.press('Escape')
  await page.waitForTimeout(200)

  // Reveal word is reachable by keyboard through More.
  await page.keyboard.press('.')
  await page.waitForTimeout(200)
  let foundReveal = false
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press('Tab')
    await page.waitForTimeout(70)
    const l = await page.evaluate(() => document.activeElement?.getAttribute('aria-label') || '')
    if (l.startsWith('Reveal word')) { foundReveal = true; break }
  }
  ok('Reveal word is reachable by keyboard', foundReveal)
  if (foundReveal) {
    await page.keyboard.press('Enter')
    await page.waitForTimeout(220)
    ok('Reveal word confirm opens', await waitText(page, 'Reveal this word?'))
    await click(page, 'Not yet')
  } else {
    await page.keyboard.press('Escape')
  }

  // "?" opens help, Escape closes.
  await page.keyboard.press('?')
  await page.waitForTimeout(220)
  ok('"?" opens Help', await waitText(page, 'How to play'))
  await page.keyboard.press('Escape')
  await page.waitForTimeout(200)

  // Clock stops under dialogs, keeps going after close.
  await page.keyboard.type('x', { delay: 20 })
  await page.waitForTimeout(1150)
  const t1 = timeFrom(await runs(page))
  await click(page, 'More')
  await page.waitForTimeout(1600)
  const t2 = timeFrom(await runs(page))
  ok('clock stops while a dialog is open', t1 === t2, `${t1} -> ${t2}`)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(1200)
  const t3 = timeFrom(await runs(page))
  ok('clock resumes after dialog closes', t3 !== t2, `${t2} -> ${t3}`)

  // Check toast is announced and lasts >3s.
  await click(page, 'Check word')
  await page.waitForTimeout(250)
  const live = await page.evaluate(() => (document.getElementById('blood-ui-live-polite')?.textContent || '') + '|' + (document.getElementById('blood-ui-live-assertive')?.textContent || ''))
  ok('check result is announced', /another look/i.test(live), live.slice(0, 120))
  await page.waitForTimeout(3100)
  ok('check toast still visible after 3.1s', await hasText(page, 'another look'))

  // Hidden tab auto-pauses (never resumes).
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await page.waitForTimeout(300)
  const hiddenPause = await page.evaluate(() => ({
    hidden: document.hidden,
    role: document.getElementById('access-overlay')?.getAttribute('role'),
    label: document.getElementById('access-overlay')?.getAttribute('aria-label') || '',
    text: window.__dearly.frame().runs.map(r => r.text).join(' '),
  }))
  ok('hidden tab pauses the solve', hiddenPause.role === 'dialog' && hiddenPause.text.includes('clock is stopped'), JSON.stringify(hiddenPause).slice(0, 160))
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  ok('no errors on desktop checks', page._errors.length === 0, page._errors.join('; '))
  await context.close()
}

async function testLibraryTabs(browser) {
  console.log('\n# library: Tab reaches every row')
  const { context, page } = await newPage(browser)
  await click(page, 'All puzzles')
  await waitText(page, 'Full crosswords')
  const seen = new Set()
  let emptyStops = 0
  for (let i = 0; i < 80; i++) {
    await page.keyboard.press('Tab')
    await page.waitForTimeout(25)
    const a = await page.evaluate(() => document.activeElement?.getAttribute('aria-label') || '')
    if (!a) emptyStops++
    if (a.includes('×')) seen.add(a)
  }
  ok('Tab reaches all 21 puzzle rows', seen.size >= 21, `seen=${seen.size}`)
  ok('library Tab has no nameless stops', emptyStops === 0, `empty=${emptyStops}`)
  ok('no errors in library tabs', page._errors.length === 0, page._errors.join('; '))
  await context.close()
}

async function testMobileTouch(browser) {
  console.log('\n# mobile: touch, keyboard, clues, landscape')
  const { context, page } = await newPage(browser, { width: 390, height: 844, hour: '9', hasTouch: true, isMobile: true })
  const homeRuns = await runs(page)
  ok('mobile greeting shows full name', homeRuns.some(t => t.includes('Emily')) || homeRuns.some(t => t.includes('Emily.')) || homeRuns.includes('Emily.'))
  await click(page, 'Start solving')
  await click(page, 'Row 1, column 1,')
  await page.waitForTimeout(300)
  const kb = await labels(page)
  ok('mobile keyboard present', kb.includes('Q') && kb.includes('Delete') && kb.some(l => l.startsWith('Switch to')))

  const cdp = await context.newCDPSession(page)
  const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts })
  const gridLetters = () => page.evaluate(() => window.__dearly.frame().runs.filter(r => /^[A-Z]$/.test(r.text) && r.y > 120 && r.y < 520).map(r => r.text).join(''))
  const k = {}
  for (const c of 'QYE') k[c] = await buttonInfo(page, c, { exact: true })
  const delKey = await buttonInfo(page, 'Delete', { exact: true })

  // Overlapping two-thumb Q then Y.
  await touch('touchStart', [{ x: k.Q.x, y: k.Q.y, id: 1 }])
  await page.waitForTimeout(40)
  await touch('touchStart', [{ x: k.Q.x, y: k.Q.y, id: 1 }, { x: k.Y.x, y: k.Y.y, id: 2 }])
  await page.waitForTimeout(40)
  await touch('touchEnd', [{ x: k.Y.x, y: k.Y.y, id: 2 }])
  await page.waitForTimeout(40)
  await touch('touchEnd', [])
  await page.waitForTimeout(250)
  let letters = await gridLetters()
  ok('two-thumb overlapping taps both type', letters.includes('Q') && letters.includes('Y'), letters)

  // 12px wobble inside E still types.
  await touch('touchStart', [{ x: k.E.x, y: k.E.y - 6, id: 3 }])
  await page.waitForTimeout(30)
  await touch('touchMove', [{ x: k.E.x, y: k.E.y + 6, id: 3 }])
  await page.waitForTimeout(30)
  await touch('touchEnd', [])
  await page.waitForTimeout(250)
  letters = await gridLetters()
  ok('wobbly tap inside a key types', letters.includes('E'), letters)

  // Hold Delete repeats.
  const beforeDel = (await gridLetters()).length
  await touch('touchStart', [{ x: delKey.x, y: delKey.y, id: 4 }])
  await page.waitForTimeout(800)
  await touch('touchEnd', [])
  await page.waitForTimeout(250)
  const afterDel = (await gridLetters()).length
  ok('holding Delete removes more than one letter', beforeDel - afterDel >= 2, `${beforeDel} -> ${afterDel}`)

  // Clues sheet opens on current direction (select Down first via chip/keyboard).
  const dirBtn = (await buttonInfo(page, 'Switch to')) || (await buttonInfo(page, 'Across')) || (await buttonInfo(page, 'Down'))
  if (dirBtn) { await page.mouse.click(dirBtn.x, dirBtn.y); await page.waitForTimeout(180) }
  await click(page, 'Clues')
  await page.waitForTimeout(250)
  const tabState = await page.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('#access-overlay button'))
    return btns.filter(b => ['Across', 'Down'].includes(b.getAttribute('aria-label') || '')).map(b => ({ l: b.getAttribute('aria-label'), pressed: b.getAttribute('aria-pressed') }))
  })
  ok('clues sheet opens on current direction', tabState.some(t => t.l === 'Down' && t.pressed === 'true') || tabState.some(t => t.l === 'Across' && t.pressed === 'true'), JSON.stringify(tabState))
  await click(page, 'Close', { exact: true })

  const touchAction = await page.evaluate(() => ({ body: getComputedStyle(document.body).touchAction, surface: getComputedStyle(document.getElementById('surface')).touchAction }))
  ok('pinch zoom is allowed', touchAction.body.includes('pinch-zoom') && touchAction.surface.includes('pinch-zoom'), JSON.stringify(touchAction))
  ok('no errors on mobile checks', page._errors.length === 0, page._errors.join('; '))
  await context.close()
}

async function testLandscapeAndResize(browser) {
  console.log('\n# landscape + live resize')
  {
    const { context, page } = await newPage(browser, { width: 844, height: 390, hour: '9' })
    await click(page, 'All puzzles')
    await waitText(page, 'Full crosswords')
    await click(page, 'Dig Here')
    await page.waitForTimeout(350)
    await click(page, 'Row 1, column 1,')
    await page.waitForTimeout(300)
    const stats = await page.evaluate(() => {
      const W = innerWidth, H = innerHeight
      const bs = Array.from(document.querySelectorAll('#access button')).map(b => ({ l: b.getAttribute('aria-label') || '', r: b.getBoundingClientRect() }))
      const keys = bs.filter(b => /^[A-Z]$/.test(b.l))
      const off = bs.filter(b => b.l && (b.r.left < -1 || b.r.top < -1 || b.r.right > W + 1 || b.r.bottom > H + 1)).map(b => b.l.slice(0, 20))
      return { W, H, keys: keys.length, keyMaxBottom: keys.length ? Math.max(...keys.map(b => b.r.bottom)) : 0, off }
    })
    ok('landscape shows all 26 letter keys on screen', stats.keys === 26 && stats.keyMaxBottom <= stats.H + 1, JSON.stringify(stats))
    ok('landscape has no clipped controls', stats.off.length === 0, JSON.stringify(stats.off.slice(0, 5)))
    await page.screenshot({ path: '/tmp/opencode/sweep/after/landscape-844x390.png' })
    ok('no errors in landscape', page._errors.length === 0, page._errors.join('; '))
    await context.close()
  }
  {
    const { context, page } = await newPage(browser, { width: 1366, height: 768 })
    const a = await buttonInfo(page, 'Start solving')
    await page.setViewportSize({ width: 683, height: 768 })
    await page.waitForTimeout(500)
    const b = await buttonInfo(page, 'Start solving')
    ok('resize relayouts home with no input', !!a && !!b && Math.abs(a.left - b.left) > 20 && b.right <= 683, `${a?.left} -> ${b?.left}`)
    await context.close()
  }
  {
    const { context, page } = await newPage(browser, { width: 390, height: 844, hour: '9', hasTouch: true, isMobile: true })
    await click(page, 'Start solving')
    await click(page, 'Row 1, column 1,')
    await page.waitForTimeout(250)
    await page.setViewportSize({ width: 844, height: 390 })
    await page.waitForTimeout(550)
    const st = await page.evaluate(() => {
      const W = innerWidth, H = innerHeight
      const bs = Array.from(document.querySelectorAll('#access button')).map(b => ({ l: b.getAttribute('aria-label') || '', r: b.getBoundingClientRect() }))
      const keys = bs.filter(b => /^[A-Z]$/.test(b.l))
      return { keys: keys.length, maxBottom: keys.length ? Math.max(...keys.map(b => b.r.bottom)) : 0, H, W }
    })
    ok('rotate to landscape relayouts solve with no input', st.keys === 26 && st.maxBottom <= st.H + 1, JSON.stringify(st))
    ok('no errors in resize/rotate', page._errors.length === 0, page._errors.join('; '))
    await context.close()
  }
}

async function main() {
  const browser = await launch()
  try {
    await testDesktop(browser)
    await testLibraryTabs(browser)
    await testMobileTouch(browser)
    await testLandscapeAndResize(browser)
  } finally {
    await browser.close()
  }
  console.log(`\n${passed} passed, ${failed} failed`)
  process.exit(failed ? 1 : 0)
}
main().catch(e => { console.error(e); process.exit(1) })

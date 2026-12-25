// Dev-only performance probe for Dearly.
// Measures cold load + transfer, Wasm step cost, end-to-end renderer CPU while typing,
// persistence cost, and memory. Usage: node scripts/perf.js [out.json] [width] [height] [base-url]
const { chromium } = require('/tmp/opencode/pw/node_modules/playwright-core')
const fs = require('fs')

const OUT = process.argv[2] || '/tmp/opencode/sweep/perf.json'
const W = Number(process.argv[3] || 1366)
const H = Number(process.argv[4] || 768)
const BASE = process.argv[5] || process.env.BASE || 'http://127.0.0.1:4173'

async function main() {
  const browser = await chromium.launch({
    executablePath: '/usr/bin/chromium',
    headless: true,
    args: ['--no-sandbox', '--disable-gpu-sandbox', '--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader'],
  })
  const context = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1 })
  const page = await context.newPage()
  const cdp = await context.newCDPSession(page)
  await cdp.send('Performance.enable')
  const errors = []
  page.on('pageerror', e => errors.push(String(e.message || e)))
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })

  const t0 = Date.now()
  await page.goto(`${BASE}/?day=20261224&hour=19`, { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => window.__dearly && window.__dearly.frame() && window.__dearly.frame().runs.length > 0, null, { timeout: 20000 })
  const readyWallMs = Date.now() - t0
  await page.waitForTimeout(300)

  const load = await page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0]
    const resources = performance.getEntriesByType('resource').map(r => ({
      name: r.name.split('/').pop(),
      transfer: r.transferSize,
      encoded: r.encodedBodySize,
      decoded: r.decodedBodySize,
      ms: +(r.responseEnd - r.startTime).toFixed(1),
    }))
    return {
      domContentLoadedMs: nav ? +nav.domContentLoadedEventStart.toFixed(1) : null,
      loadEventMs: nav ? +nav.loadEventEnd.toFixed(1) : null,
      resources,
      wasm: resources.find(r => r.name === 'surface.wasm') || null,
      fonts: resources.filter(r => r.name.endsWith('.woff2')).length,
    }
  })

  // Instrument ui.step and ui.saveState.
  await page.evaluate(() => {
    const ui = window.__dearly.ui
    const step = ui.step.bind(ui)
    window.__perfSteps = []
    ui.step = (...args) => {
      const a = performance.now()
      const frame = step(...args)
      window.__perfSteps.push({ ms: performance.now() - a, kind: args[1] || 0, quads: frame.count, controls: frame.controls.length, runs: frame.runs.length, wake: frame.wakeup.kind })
      return frame
    }
  })

  async function clickLabel(text, opts = {}) {
    const hit = await page.evaluate(({ text, exact, index }) => {
      const nodes = Array.from(document.querySelectorAll('#access button, #access-overlay button'))
      const matches = nodes.filter(n => {
        const a = n.getAttribute('aria-label') || ''
        return exact ? a === text : a === text || a.startsWith(text)
      })
      const n = matches[index]
      if (!n) return { error: `no button ${JSON.stringify(text)}; have: ${nodes.map(x => x.getAttribute('aria-label')).slice(0, 20).join(' | ')}` }
      const r = n.getBoundingClientRect()
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
    }, { text, exact: false, index: 0, ...opts })
    if (hit.error) throw new Error(hit.error)
    await page.mouse.click(hit.x, hit.y)
    await page.waitForTimeout(120)
  }

  await clickLabel('Start solving')
  await page.waitForTimeout(250)

  const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(m => [m.name, m.value]))
  const m0 = await metrics()
  const typeStart = Date.now()
  await page.keyboard.type('abcdefghijklmnopqrstuvwxyz'.repeat(6), { delay: 0 })
  const typeWallMs = Date.now() - typeStart
  await page.waitForTimeout(80)
  const m1 = await metrics()
  const delta = k => +((m1[k] - m0[k]) * 1000).toFixed(1)

  const data = await page.evaluate(() => {
    const steps = window.__perfSteps
    const measured = steps.filter(s => typeof s.ms === 'number')
    const stats = arr => {
      if (!arr.length) return null
      const xs = arr.map(x => x.ms).sort((a, b) => a - b)
      const sum = xs.reduce((a, b) => a + b, 0)
      return { n: xs.length, avg: +(sum / xs.length).toFixed(3), p50: +xs[Math.floor(xs.length * 0.5)].toFixed(3), p95: +xs[Math.floor(xs.length * 0.95)].toFixed(3), max: +xs[xs.length - 1].toFixed(3) }
    }
    const byKind = {}
    for (const s of measured) (byKind[s.kind] ||= []).push(s)
    const ui = window.__dearly.ui
    const saveTimes = []
    let bytes = 0
    for (let i = 0; i < 200; i++) {
      const a = performance.now()
      const b = ui.saveState()
      saveTimes.push(performance.now() - a)
      if (b) bytes = b.length
    }
    saveTimes.sort((a, b) => a - b)
    const frame = window.__dearly.frame()
    const last = measured[measured.length - 1] || {}
    return {
      steps: stats(measured),
      stepsByKind: Object.fromEntries(Object.entries(byKind).map(([k, v]) => [k, stats(v)])),
      frameShape: { quads: last.quads, controls: last.controls, runs: last.runs },
      save: { n: 200, avg: +(saveTimes.reduce((a, b) => a + b, 0) / 200).toFixed(3), p50: +saveTimes[100].toFixed(3), p95: +saveTimes[190].toFixed(3), max: +saveTimes[199].toFixed(3), bytes },
      localStorageBytes: (localStorage.getItem('dearly.save.v1') || '').length,
      wasmMemoryBytes: frame ? frame.memoryBytes : null,
      jsHeap: performance.memory ? { used: performance.memory.usedJSHeapSize, total: performance.memory.totalJSHeapSize } : null,
    }
  })

  data.load = { ...load, readyWallMs, wasmBytesRaw: load.wasm ? load.wasm.decoded : null, wasmBytesTransfer: load.wasm ? load.wasm.transfer : null }
  data.typing = {
    keys: 156,
    wallMs: typeWallMs,
    scriptMs: delta('ScriptDuration'),
    taskMs: delta('TaskDuration'),
    layoutMs: delta('LayoutDuration'),
    styleMs: delta('RecalcStyleDuration'),
    layoutCount: m1.LayoutCount - m0.LayoutCount,
    styleCount: m1.RecalcStyleCount - m0.RecalcStyleCount,
  }
  data.errors = errors
  fs.writeFileSync(OUT, JSON.stringify(data, null, 2))
  console.log(JSON.stringify(data, null, 2))
  await browser.close()
}
main().catch(e => { console.error(e); process.exit(1) })

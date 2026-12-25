// Dev-only browser harness: node scripts/shot.js <url> <out.png> [width] [height] [actions-json]
const { chromium } = require('/tmp/opencode/pw/node_modules/playwright-core')
const fs = require('fs')

async function main() {
  const [url, out, w = '1440', h = '900', actions = '[]'] = process.argv.slice(2)
  const browser = await chromium.launch({
    executablePath: '/usr/bin/chromium',
    headless: true,
    args: ['--no-sandbox', '--disable-gpu-sandbox', '--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader'],
  })
  const context = await browser.newContext({ viewport: { width: +w, height: +h }, deviceScaleFactor: 1, reducedMotion: 'no-preference' })
  const page = await context.newPage()
  const logs = []
  page.on('console', m => logs.push(`[console:${m.type()}] ${m.text()}`))
  page.on('pageerror', e => logs.push(`[pageerror] ${e.message}`))
  await page.goto(url, { waitUntil: 'networkidle' })
  await page.waitForFunction(() => window.__dearly || document.querySelector('#error:not([hidden])'), null, { timeout: 20000 }).catch(() => {})
  await page.waitForTimeout(700)
  for (const a of JSON.parse(actions)) {
    if (a.type === 'click') await page.mouse.click(a.x, a.y)
    else if (a.type === 'clickText') {
      const labels = await page.locator('#access button, #access-overlay button').evaluateAll(nodes => nodes.map(n => n.getAttribute('aria-label') || ''))
      const hit = labels.find(l => l === a.text) || labels.find(l => l.startsWith(a.text))
      if (!hit) throw new Error(`no button label matching ${a.text}; have: ${labels.slice(0, 30).join(' | ')}`)
      await page.locator('#access button, #access-overlay button').filter({ has: page.locator(`xpath=self::*[@aria-label=${JSON.stringify(hit)}]`) }).first().click({ timeout: 4000 }).catch(async () => {
        const box = await page.locator('#access button, #access-overlay button').evaluateAll((nodes, want) => {
          const n = nodes.find(x => x.getAttribute('aria-label') === want); if (!n) return null; const r = n.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
        }, hit)
        if (!box) throw new Error('button disappeared: ' + hit)
        await page.mouse.click(box.x, box.y)
      })
    } else if (a.type === 'key') await page.keyboard.press(a.key)
    else if (a.type === 'type') await page.keyboard.type(a.text, { delay: 30 })
    else if (a.type === 'wait') await page.waitForTimeout(a.ms)
    else if (a.type === 'reload') {
      await page.reload({ waitUntil: 'domcontentloaded' })
      await page.waitForFunction(() => window.__dearly && window.__dearly.frame() && window.__dearly.frame().runs.length > 0, null, { timeout: 20000 })
      await page.waitForTimeout(a.ms || 600)
    }
    else if (a.type === 'shot') { await page.waitForTimeout(150); await page.screenshot({ path: a.path }); }
    else if (a.type === 'eval') logs.push('[eval] ' + JSON.stringify(await page.evaluate(a.js)))
  }
  await page.waitForTimeout(300)
  await page.screenshot({ path: out })
  console.log(logs.join('\n'))
  const state = await page.evaluate(() => {
    const d = window.__dearly
    if (!d) return { error: document.querySelector('#error')?.textContent || 'no __dearly' }
    const f = d.frame()
    return { frame: f ? { count: f.count, controls: f.controls.length, runs: f.runs.length, wakeup: f.wakeup, focus: String(f.focus) } : null, storage: localStorage.getItem(d.storageKey)?.length || 0 }
  })
  console.log(JSON.stringify(state))
  await browser.close()
}
main().catch(e => { console.error(e); process.exit(1) })

import { EV, A11Y_ACT, ROLE, A11Y_FLAG, CTRL_OVERLAY, EDIT_OP, STRIDE } from './abi.js'
import { bindEditor } from './editor.js'
import { openWindow } from './window.js'
import { load, renderer } from './render.js'

// Browsers wrap `setTimeout` delays past signed 32-bit int max to 1 ms.
export const MAX_TIMEOUT_MS = 2_147_483_647

export function clampTimeoutMs(delayMs) {
  if (typeof delayMs !== 'number' || Number.isNaN(delayMs) || delayMs <= 0) return 0
  if (!Number.isFinite(delayMs) || delayMs >= MAX_TIMEOUT_MS) return MAX_TIMEOUT_MS
  return Math.ceil(delayMs)
}

function applyOverlayBoxStyle(el) {
  el.style.position = 'absolute'
  el.style.inset = '0'
  el.style.width = '100%'
  el.style.height = '100%'
  el.style.pointerEvents = 'none'
}

// Mounts `#overlay`, `#overlay-labels`, and `#access-overlay` directly after `#access` so
// opaque overlays paint above base HTML inputs while overlay-owned controls stay visible
// above `#overlay-labels` and `pointer-events: none` keeps uncovered controls interactive.
export function ensureOverlayCanvases(surface, access) {
  const createdIds = []
  const placeAfter = (id, tag, ariaHidden, after) => {
    let c = document.getElementById(id)
    if (!c) {
      c = document.createElement(tag)
      c.id = id
      createdIds.push(id)
    }
    if (ariaHidden) c.setAttribute('aria-hidden', 'true')
    applyOverlayBoxStyle(c)
    const next = after?.parentNode === surface ? after.nextSibling : null
    if (next !== c) {
      if (next) surface.insertBefore(c, next)
      else if (c.parentNode !== surface || c.nextSibling !== null) surface.appendChild(c)
    }
    return c
  }
  const overlayBack = placeAfter('overlay', 'canvas', true, access)
  const overlayLabels = placeAfter('overlay-labels', 'canvas', true, overlayBack)
  const accessOverlay = placeAfter('access-overlay', 'div', false, overlayLabels)
  return { overlayBack, overlayLabels, accessOverlay, createdIds }
}

const HOST_STYLE_ID = 'blood-ui-host-style'
const HOST_STYLE_CSS = `@layer blood-ui-host {
  #surface { position: relative; }
  #surface > :is(canvas, #access, #access-overlay),
  :is(#access, #access-overlay) button { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
  :is(#access, #access-overlay) button { margin: 0; background: none; border: 0; padding: 0; color: transparent; border-radius: 6px; }
  :is(#access, #access-overlay) button:focus-visible { outline: 1.5px solid #dee2e7; outline-offset: -5px; border-radius: 12px; }
  :is(#access, #access-overlay) input { position: absolute; top: 0; left: 0; margin: 0; pointer-events: auto; user-select: text; touch-action: auto; background: transparent; border: 0; padding: 0 10px; font: 13px system-ui; color: #efeff1; caret-color: #b9d5ff; border-radius: 6px; min-width: 0; box-sizing: border-box; outline: none; }
  :is(#access, #access-overlay):not(.blood-focus) input:focus-visible,
  :is(#access, #access-overlay).no-shapes input:focus-visible { outline: 1.5px solid #dee2e7; outline-offset: 2px; }
  @media (forced-colors: none) {
    :is(#access, #access-overlay).blood-focus:not(.no-shapes) button:focus-visible { outline: none; }
  }
  @media (forced-colors: active) {
    :is(#access, #access-overlay) input:focus { outline: 2px solid Highlight; }
  }
  :is(#access, #access-overlay).pointer-focus :is(input, button):focus { outline: none; }
  .blood-ui-sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; border: 0; pointer-events: none; }
}`
const hostStyleState = new WeakMap()

// Prepends layered fallback CSS for the invisible accessibility mirror so host pages do not need
// to duplicate mirror positioning/hiding rules; both later host @layers and unlayered CSS win.
export function ensureHostStyle() {
  if (typeof document === 'undefined' || !document.head) return () => {}
  const doc = document
  const head = doc.head
  let state = hostStyleState.get(doc)
  if (!state) {
    state = { refs: 0, ownedEl: null }
    hostStyleState.set(doc, state)
  }
  const existingStyle = doc.getElementById(HOST_STYLE_ID)
  if (!existingStyle) {
    const styleEl = doc.createElement('style')
    styleEl.id = HOST_STYLE_ID
    styleEl.textContent = HOST_STYLE_CSS
    head.insertBefore(styleEl, head.firstChild ?? null)
    state.ownedEl = styleEl
  } else if (state.ownedEl && existingStyle !== state.ownedEl) {
    state.ownedEl = null
  }
  state.refs++
  let released = false
  return () => {
    if (released) return
    released = true
    state.refs = Math.max(0, state.refs - 1)
    if (state.refs === 0) {
      if (state.ownedEl && state.ownedEl.isConnected !== false) state.ownedEl.remove()
      state.ownedEl = null
      hostStyleState.delete(doc)
    }
  }
}

function applySrOnlyStyle(el) {
  el.style.position = 'absolute'
  el.style.width = '1px'
  el.style.height = '1px'
  el.style.padding = '0'
  el.style.margin = '-1px'
  el.style.overflow = 'hidden'
  el.style.clipPath = 'inset(50%)'
  el.style.whiteSpace = 'nowrap'
  el.style.border = '0'
  el.style.pointerEvents = 'none'
}

// Pre-mounts polite/assertive live regions as siblings before `surface` (outside `#access` and
// `#access-overlay`) so modal `inert` masking never silences announcements and `surface.children`
// ordering stays unchanged.
export function ensureLiveRegions(surface) {
  const parent = surface?.parentNode
  if (typeof document === 'undefined' || !parent) {
    return { polite: null, assertive: null, createdIds: [] }
  }
  const createdIds = []
  const mount = (id, politeness) => {
    let node = document.getElementById(id)
    let created = false
    if (!node) {
      node = document.createElement('div')
      node.id = id
      applySrOnlyStyle(node)
      createdIds.push(id)
      created = true
    }
    if (node.classList && !node.classList.contains('blood-ui-sr-only')) node.classList.add('blood-ui-sr-only')
    if (node.getAttribute?.('aria-live') == null) node.setAttribute?.('aria-live', politeness)
    if (node.getAttribute?.('aria-atomic') == null) node.setAttribute?.('aria-atomic', 'true')
    if ((created || !node.parentNode) && node.parentNode !== parent) parent.insertBefore(node, surface)
    return node
  }
  try {
    const polite = mount('blood-ui-live-polite', 'polite')
    const assertive = mount('blood-ui-live-assertive', 'assertive')
    return { polite, assertive, createdIds }
  } catch (err) {
    for (const id of createdIds) document.getElementById(id)?.remove()
    throw err
  }
}

// Clears synchronously and writes on a 0 ms timer (not requestAnimationFrame, which suspends in
// hidden tabs) so repeated identical messages re-announce and same-tick messages coalesce.
export function createAnnouncer(politeEl, assertiveEl) {
  let destroyed = false
  const makeSlot = el => ({ el, pending: [], timer: null })
  const politeSlot = makeSlot(politeEl)
  const assertiveSlot = makeSlot(assertiveEl)
  const flush = slot => {
    slot.timer = null
    if (destroyed || !slot.el || !slot.pending.length) { slot.pending.length = 0; return }
    const msg = slot.pending.join('\n')
    slot.pending.length = 0
    slot.el.textContent = msg
  }
  const announce = (text, polite = true) => {
    if (destroyed || typeof text !== 'string') return false
    const cleaned = text.replace(/\u200B+$/g, '')
    if (!cleaned.trim()) return false
    const slot = polite ? politeSlot : assertiveSlot
    if (!slot.el) return false
    slot.pending.push(cleaned)
    if (slot.timer === null) {
      slot.el.textContent = ''
      if (typeof setTimeout === 'function') {
        slot.timer = setTimeout(() => flush(slot), 0)
      } else {
        flush(slot)
      }
    }
    return true
  }
  const destroy = () => {
    destroyed = true
    for (const slot of [politeSlot, assertiveSlot]) {
      if (slot.timer !== null && typeof clearTimeout === 'function') clearTimeout(slot.timer)
      slot.timer = null
      slot.pending.length = 0
    }
  }
  return { announce, destroy }
}

const encoder = new TextEncoder()

const ev = { resize: EV.resize, move: EV.move, down: EV.down, up: EV.up, scroll: EV.scroll, key: EV.key, hotkey: EV.hotkey, cancel: EV.blur, access: EV.a11yAction }
const press = A11Y_ACT.press, focus = A11Y_ACT.focus
const el = id => document.getElementById(id)
const setText = (id, text) => { const n = el(id); if (n) n.textContent = text }
const posFinite = v => Number.isFinite(v) && v > 0 ? v : 0
const clampI32 = v => v > 0x7fffffff ? 0x7fffffff : v < -0x80000000 ? -0x80000000 : (Math.round(v) || 0)
const isInputElement = node => !!node && (typeof HTMLInputElement !== 'undefined' ? node instanceof HTMLInputElement : node.tagName === 'INPUT')
const isEditableTarget = node => isInputElement(node) || (!!node && (node.tagName === 'TEXTAREA' || !!node.isContentEditable))
const isTextTarget = node => isEditableTarget(node) || (!!node && node.tagName === 'SELECT')
const INTERACTIVE_SELECTOR = 'a,button,summary,details,input,textarea,select,[contenteditable]:not([contenteditable="false"]),[tabindex]:not([tabindex="-1"])'
const INTERACTIVE_TAGS = new Set(['A', 'BUTTON', 'SUMMARY', 'DETAILS', 'INPUT', 'TEXTAREA', 'SELECT'])
const isInteractiveOutside = node => {
  for (let cur = node; cur; cur = cur.parentNode) {
    if (typeof cur.closest === 'function') return !!cur.closest(INTERACTIVE_SELECTOR)
    if (INTERACTIVE_TAGS.has(cur.tagName) || cur.isContentEditable) return true
    const ce = cur.attrs?.contenteditable
    if (ce !== undefined && ce !== 'false') return true
    const ti = cur.attrs?.tabindex ?? (typeof cur.tabIndex === 'number' && cur.tabIndex >= 0 ? String(cur.tabIndex) : undefined)
    if (ti !== undefined && ti !== '' && ti !== '-1') return true
  }
  return false
}
const f32Scratch = new Float32Array(1)
const u32Scratch = new Uint32Array(f32Scratch.buffer)

// Dual 32-bit FNV-1a snapshot of the rendered frame's geometry, text, and metadata planes,
// evaluated only around synchronous `EV.scroll` steps when `captureScroll` is false so unconsumed
// wheel/page-key events fall through to the host page without changing the ABI v2 wire contract.
function frameDigest(frame) {
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  const mix = v => {
    const x = v >>> 0
    h1 = Math.imul(h1 ^ x, 0x01000193) >>> 0
    h2 = Math.imul(h2 ^ ((x >>> 16) | (x << 16)), 0x85ebca6b) >>> 0
  }
  const mixF32 = v => { f32Scratch[0] = v; mix(u32Scratch[0]) }
  const mixBytes = (view, count, stride) => {
    const n = (count || 0) * stride
    mix(n)
    if (!n || !view) return
    const len = Math.min(n, view.byteLength)
    const u8 = view instanceof Uint8Array ? view : new Uint8Array(view.buffer, view.byteOffset, len)
    let i = 0
    for (; i + 4 <= len; i += 4) {
      mix(u8[i] | (u8[i + 1] << 8) | (u8[i + 2] << 16) | (u8[i + 3] << 24))
    }
    for (; i < len; i++) mix(u8[i])
  }
  const mixStr = s => {
    if (!s) { mix(0); return }
    mix(s.length)
    for (let i = 0; i < s.length; i++) mix(s.charCodeAt(i))
  }
  mixBytes(frame.quads, frame.count, STRIDE.quad)
  mixBytes(frame.tris, frame.triCount, STRIDE.tri)
  mixBytes(frame.icons, frame.iconCount, STRIDE.icon)
  mixBytes(frame.glyphs, frame.glyphCount, STRIDE.glyph)
  mixBytes(frame.strokes, frame.strokeCount, STRIDE.stroke)
  mixBytes(frame.images, frame.imageCount, STRIDE.image)
  mixBytes(frame.clips, frame.clipCount, STRIDE.clip)
  mixBytes(frame.text, frame.textBytes, 1)
  mixBytes(frame.names, frame.nameBytes, 1)
  mixBytes(frame.runBytes, frame.runBytes ? frame.runBytes.byteLength : 0, 1)
  const runs = frame.runs
  mix(runs ? runs.length : 0)
  if (runs) {
    for (let i = 0; i < runs.length; i++) {
      const r = runs[i]
      mixF32(r.x); mixF32(r.y); mixF32(r.w); mixF32(r.h)
      if (r.bounds) { mix(1); mixF32(r.bounds[0]); mixF32(r.bounds[1]); mixF32(r.bounds[2]); mixF32(r.bounds[3]) } else mix(0)
      if (r.radii) { mix(1); mixF32(r.radii[0]); mixF32(r.radii[1]); mixF32(r.radii[2]); mixF32(r.radii[3]) } else mix(0)
      mixF32(r.size); mix(r.face); mix(r.align); mix(r.overlay ? 1 : 0)
      mixStr(r.ink); mixStr(r.text)
    }
  }
  const ctrls = frame.controls
  mix(ctrls ? ctrls.length : 0)
  if (ctrls) {
    for (let i = 0; i < ctrls.length; i++) {
      const c = ctrls[i]
      mix(Number(c.id & 0xffffffffn)); mix(Number((c.id >> 32n) & 0xffffffffn))
      mix(c.role); mix(c.flags); mix(c.posInSet || 0); mix(c.setSize || 0)
      mixF32(c.rect[0]); mixF32(c.rect[1]); mixF32(c.rect[2]); mixF32(c.rect[3])
      mixStr(c.name); mixStr(c.value)
    }
  }
  mix(frame.modal ? 1 : 0)
  const surfs = frame.surfaces
  mix(surfs ? surfs.length : 0)
  if (surfs) {
    for (let i = 0; i < surfs.length; i++) {
      const s = surfs[i]
      mix(s.slotId); mix((s.visible ? 1 : 0) | (s.overlay ? 2 : 0))
      mixF32(s.rect[0]); mixF32(s.rect[1]); mixF32(s.rect[2]); mixF32(s.rect[3])
      mixF32(s.clip[0]); mixF32(s.clip[1]); mixF32(s.clip[2]); mixF32(s.clip[3])
      if (s.radii) { mix(1); mixF32(s.radii[0]); mixF32(s.radii[1]); mixF32(s.radii[2]); mixF32(s.radii[3]) } else mix(0)
    }
  }
  mix(frame.wakeup?.kind === 'now' ? 2 : frame.wakeup?.kind === 'at' ? 1 : 0)
  return `${h1}:${h2}`
}
// Dearly patch: a cheap position hash. Scrolling moves text or controls, so a scroll that leaves
// this unchanged did nothing.
function scrollMark(frame) {
  let h = 0x811c9dc5
  const mix = v => { h = Math.imul(h ^ (Math.round(v * 16) | 0), 0x01000193) }
  mix(frame.runs.length)
  for (const r of frame.runs) { mix(r.x); mix(r.y); mix(r.text.length) }
  mix(frame.controls.length)
  for (const c of frame.controls) { mix(c.rect[1]); mix(c.rect[3]); mix(Number(c.id & 0xffffn)) }
  return h
}

// Dearly patch: a dialog's name is its largest serif line (Fraunces, face 16). Everything after it
// that is not a button is its description. A toast and the BRAVO squares come before the title.
function dialogText(frame) {
  // A control labels only text in its own scroll area, not copy scrolled underneath it.
  const inClip = (c, b) => !(b[3] > 0) || (c.rect[1] + c.rect[3] / 2 >= b[1] && c.rect[1] + c.rect[3] / 2 < b[1] + b[3]
    && c.rect[0] + c.rect[2] / 2 >= b[0] && c.rect[0] + c.rect[2] / 2 < b[0] + b[2])
  const owned = r => frame.controls.some(c => c.overlay && r.x >= c.rect[0] - 1 && r.x < c.rect[0] + c.rect[2]
    && r.y + r.h / 2 >= c.rect[1] && r.y + r.h / 2 < c.rect[1] + c.rect[3] && inClip(c, r.bounds))
  // Scrolled copy is read too. Scrolled rows of a list of buttons are not: each button names its own.
  const shown = r => !(r.bounds[3] > 0) || (r.y >= r.bounds[1] && r.y + r.h <= r.bounds[1] + r.bounds[3])
  const inList = r => frame.controls.some(c => c.overlay && inClip(c, r.bounds))
  const lines = frame.runs.filter(r => r.overlay && r.text.trim() && (shown(r) || !inList(r)) && !owned(r))
  let size = 0
  for (const r of lines) if (r.face === 16 && r.size > size) size = r.size
  const isTitle = r => r.face === 16 && r.size === size
  const last = lines.findLastIndex(isTitle)
  if (last < 0) return { title: '', body: '' }
  const join = rs => rs.map(r => r.text.trim()).join(' ')
  return { title: join(lines.filter(isTitle)), body: join(lines.slice(last + 1)) }
}

// Dearly patch: the home screen's words, for the hidden summary. Lines scrolled out of view are not
// drawn, so a block is read only when the lines around it are drawn too.
const squash = text => text.replace(/\s+/g, ' ').trim()
const joinRuns = runs => squash(runs.map(r => r.text).join(' '))
const capital = word => word && word[0].toUpperCase() + word.slice(1)
function readHome(frame) {
  const runs = frame.runs.filter(r => !r.overlay)
  const at = (test, from = 0) => runs.findIndex((r, i) => i >= from && test(r))
  const between = (a, b, face) => a >= 0 && b > a ? joinRuns(runs.slice(a + 1, b).filter(r => r.face === face)) : ''
  const found = {}
  const put = (key, text) => { if (text) found[key] = squash(text) }
  put('date', runs.find(r => /^(?:Sun|Mon|Tues|Wednes|Thurs|Fri|Satur)day, \w+ \d+$/.test(r.text))?.text)
  const lead = at(r => /^(?:Still up|Good (?:morning|afternoon|evening)),$/.test(r.text))
  if (lead >= 0 && runs[lead + 1]?.face === 18) put('greeting', joinRuns(runs.slice(lead, lead + 2)))
  const kicker = at(r => r.text === 'TODAY’S CROSSWORD')
  const note = kicker < 0 ? -1 : at(r => r.face === 18, kicker + 1)
  const meta = at(r => /^\d+×\d+\s.*about/.test(r.text))
  put('title', between(kicker, note, 16))
  if (note >= 0 && runs[note - 1]?.face === 16) put('note', between(note - 1, meta, 18))
  put('meta', runs[meta]?.text)
  const cta = at(r => /^(?:Start solving|Continue solving|View puzzle)$/.test(r.text))
  const recent = at(r => r.text === 'The last few days')
  put('status', between(cta, recent, 1))
  // The sudoku card. Its title may wrap, and the days before it also say "Ready".
  const sudoku = at(r => r.face === 16 && /Sudoku$/.test(r.text))
  if (sudoku >= 0) {
    found.sudoku = 'Today’s Sudoku'
    const after = runs.slice(sudoku + 1)
    put('grade', after.find(r => /^(?:Easy|Medium)$/i.test(r.text))?.text.toLowerCase())
    const status = after.findIndex(r => r.face === 1 && /^(?:Ready|Solved.*|\d+ of 81 filled)$/.test(r.text))
    if (status >= 0) {
      put('sudokuStatus', after[status].text)
      put('sudokuNote', joinRuns(after.slice(0, status).filter(r => r.face === 18)))
    }
  }
  put('made', runs.find(r => r.text.startsWith('Made with love'))?.text)
  return found
}
// The wide solve screen draws the puzzle's title and then "15×15 · Medium".
function readPuzzleName(frame) {
  const i = frame.runs.findIndex(r => !r.overlay && /^\d+×\d+\s+·/.test(r.text))
  return i > 0 && frame.runs[i - 1].face === 16 ? { title: frame.runs[i - 1].text, meta: squash(frame.runs[i].text) } : null
}

const readGrade = frame => frame.runs.filter(r => !r.overlay)
  .map(r => /^(?:9×9\s+·\s+)?(Easy|Medium)(?:\s+·|$)/.exec(r.text)?.[1]).find(Boolean)

// Dearly patch: the clue bar's chip reads "12 Across" ("12A" on a phone), and solve.blood describes
// it as "12 Across, Menlo Park inventor, 6 letters, switch direction".
const findChip = frame => frame.controls.find(c => !c.overlay && /^\d+(?: Across| Down|[AD])$/.test(c.name)) ?? null
const readClue = frame => (findChip(frame)?.value ?? '').replace(/,? ?switch direction$/i, '')
// A toast is an overlay control but not a dialog, so only `modal` covers a grid.
// The crossword grid owns Tab, Enter, Space and the arrows while it is uncovered.
const isCrossword = frame => !!frame && !frame.modal
  && (frame.surfaces.some(s => s.slotId === 1 || s.slotId === 2) || !!findChip(frame))
// The sudoku has no clue bar. It is known by its squares ("Row 1, column 2, empty") and its digit
// keys ("5, 4 left"). Tab walks its controls as on any page.
const SUDOKU_CONTROL = /^(?:Row \d+, column \d+, (?:empty|given [1-9]|[1-9])\b|[1-9], \d left$)/
const isSudoku = frame => !!frame && !frame.modal && frame.controls.some(c => !c.overlay && SUDOKU_CONTROL.test(c.value))
const isSolving = frame => isCrossword(frame) || isSudoku(frame)
// A key of an on-screen keyboard or number pad. Grid squares can share a name but describe their row.
const isTypeKey = c => !!c && !c.overlay && !/^Row /.test(c.value)
  && (/^(?:[A-Z]|Delete|Erase|Across|Down)$/.test(c.name) || /^[1-9], \d left$/.test(c.value))

const isNavKey = key => typeof key === 'string' && (
  key === 'Tab' || key === 'Enter' || key === ' ' ||
  key.startsWith('Arrow') || key === 'Home' || key === 'End' || key === 'PageUp' || key === 'PageDown'
)
// Dearly patch: forward every key a crossword needs, using the wire codes Blood's
// `ui.engine.mac_key` decodes (Tab 9, Enter 13, Escape 27, Backspace 127, Space 32,
// arrows 0xF700..0xF703, Delete 0xF728, Home/End 0xF729/0xF72B, PageUp/Down 0xF72C/0xF72D).
// Only F1, F2 and F4 are ours. Reload, find, full screen and the rest stay with the browser.
const keyCode = key => key === 'Tab' ? 9
  : key === 'Enter' ? 13
  : key === 'Escape' ? 27
  : key === 'Backspace' ? 127
  : key === ' ' || key === 'Spacebar' ? 32
  : key === 'ArrowUp' ? 63232
  : key === 'ArrowDown' ? 63233
  : key === 'ArrowLeft' ? 63234
  : key === 'ArrowRight' ? 63235
  : key === 'Delete' ? 63272
  : key === 'Home' ? 63273
  : key === 'End' ? 63275
  : key === 'PageUp' ? 63276
  : key === 'PageDown' ? 63277
  : key === 'F1' || key === 'F2' || key === 'F4' ? 63235 + Number(key.slice(1))
  : typeof key === 'string' && key.length === 1 ? key.codePointAt(0)
  : 0

// Dearly patch: holding an arrow or Backspace keeps moving, as in any text field.
const repeats = key => key.startsWith('Arrow') || key === 'Backspace' || key === 'Delete'
// Shift is already part of a character like "?", and which keys need it depends on the layout.
const keyMods = e => e.shiftKey && !(e.key.length === 1 && !/[a-z ]/i.test(e.key)) ? 2 : 0

// Dearly patch: a save is a 9-byte header, one fixed-size record per crossword and, from version 4,
// a block for the day's sudoku. Two tabs can be combined one of those at a time.
const SAVE_HEADER = 9, SAVE_GAME = 690, SAVE_SUDOKU = 427
const sameBytes = (a, b, from, to) => {
  for (let i = from; i < to; i++) if (a[i] !== b[i]) return false
  return true
}
const sudokuAt = save => SAVE_HEADER + save[5] * SAVE_GAME
const wellFormed = save => save[4] === 3 ? save.length === sudokuAt(save)
  : save[4] === 4 && save.length === sudokuAt(save) + SAVE_SUDOKU
// Same magic and puzzle count. A version 3 save is a version 4 one without the sudoku.
const sameShape = (a, b) => wellFormed(a) && wellFormed(b) && sameBytes(a, b, 0, 4) && a[5] === b[5]
// The day a version 4 save's sudoku belongs to.
const sudokuDay = save => new DataView(save.buffer, save.byteOffset + sudokuAt(save) + 14, 4).getInt32(0, true)
// Keeps what another tab stored (`theirs`), except what this tab changed since `base`, with this
// tab's screen and puzzle. `clash` means both changed the same game. Returns null if the saves
// cannot be compared, or if `theirs` is from a newer version.
function mergeSave(base, mine, theirs) {
  if (!sameShape(base, mine) || !sameShape(theirs, mine) || theirs[4] > mine[4]) return null
  const out = mine.slice()
  let clash = false
  const take = (from, to) => out.set(theirs.subarray(from, to), from)
  const bothChanged = (from, to) => !sameBytes(theirs, base, from, to) && !sameBytes(theirs, mine, from, to)
  const at = sudokuAt(mine)
  for (let from = SAVE_HEADER; from < at; from += SAVE_GAME) {
    if (sameBytes(mine, base, from, from + SAVE_GAME)) take(from, from + SAVE_GAME)
    else if (bothChanged(from, from + SAVE_GAME)) clash = true
  }
  if (theirs[4] === 4) {
    const end = at + SAVE_SUDOKU
    // A later day's sudoku replaces an earlier one, whoever changed it.
    const later = sudokuDay(theirs) - sudokuDay(mine)
    // An unstarted grid (flag bit 1) must not replace real work, unless this tab cleared it.
    const cleared = base[4] === 4 && !!(base[at] & 1) && sudokuDay(base) === sudokuDay(mine)
    const blank = !(mine[at] & 1) && !cleared && !!(theirs[at] & 1)
    if (later > 0 || (!later && (blank || sameBytes(mine, base, at, end)))) take(at, end)
    else if (!later && bothChanged(at, end)) clash = true
  }
  return { out, clash }
}

// The DOM is a keyboard and accessibility surface split between base (`#access`) and overlay
// (`#access-overlay`) containers. Pointer hits are resolved inside Window.input, even when
// controls cross in the middle of a spring.
export function semantics(access, accessOverlay, send, commit, getPointerMode = null, announce = null) {
  const containers = accessOverlay ? [access, accessOverlay] : [access]
  const nodes = new Map()
  const pendingMoves = new Map()
  const pendingBlurDrops = new Map()
  const parked = new Set()
  let syncing = false, destroyed = false, lastFocus = 0n, syncedFocus = 0n, blurring = null
  let lastSyncOwned = false, hadExternalBlur = false
  let modalOpen = false, modalReturnId = 0n, modalReturnEl = null
  let prevAccessInert = false, prevAccessAriaHidden = null
  let prevOverlayRole = null, prevOverlayAriaModal = null, prevOverlayTabIndex = null, prevOverlayAriaLabel = null
  // Dearly patch: the open dialog's title and copy, for its accessible name and description.
  let dialogTitle = '', ownsDialogLabel = false, dialogNote = null, landOnPanel = false
  const nameDialog = (frame, justOpened) => {
    if (!ownsDialogLabel) return
    const { title, body } = dialogText(frame)
    if (!justOpened && title === dialogTitle) return
    dialogTitle = title
    // Enter is "next clue" while solving, so a habitual press must not skip the ending.
    landOnPanel = title === 'Solved, together.' || title === 'Beautifully done.'
    accessOverlay.setAttribute?.('aria-label', title || 'Dialog')
    if (body && !dialogNote && access.parentNode?.parentNode) {
      dialogNote = document.createElement('div')
      dialogNote.id = 'dearly-dialog-text'
      dialogNote.hidden = true
      access.parentNode.parentNode.insertBefore(dialogNote, access.parentNode)
    }
    if (dialogNote) dialogNote.textContent = body
    if (body && dialogNote) accessOverlay.setAttribute?.('aria-describedby', dialogNote.id)
    else accessOverlay.removeAttribute?.('aria-describedby')
    // One dialog replaced another in place, so no screen reader sees a new one open.
    if (!justOpened && title) announce?.(body && body.length < 240 ? `${title} ${body}` : title)
  }
  const restoreModalAttrs = () => {
    if (!modalOpen || !accessOverlay) return
    modalOpen = false
    access.inert = !!prevAccessInert
    if (prevAccessAriaHidden === null) access.removeAttribute?.('aria-hidden')
    else access.setAttribute?.('aria-hidden', prevAccessAriaHidden)
    if (prevOverlayRole === null) accessOverlay.removeAttribute?.('role')
    else accessOverlay.setAttribute?.('role', prevOverlayRole)
    if (prevOverlayAriaModal === null) accessOverlay.removeAttribute?.('aria-modal')
    else accessOverlay.setAttribute?.('aria-modal', prevOverlayAriaModal)
    if (prevOverlayTabIndex === null) accessOverlay.removeAttribute?.('tabindex')
    else accessOverlay.setAttribute?.('tabindex', prevOverlayTabIndex)
    if (prevOverlayAriaLabel === null) accessOverlay.removeAttribute?.('aria-label')
    else accessOverlay.setAttribute?.('aria-label', prevOverlayAriaLabel)
    if (ownsDialogLabel) accessOverlay.removeAttribute?.('aria-describedby')
    ownsDialogLabel = false
    dialogTitle = ''
  }
  const action = (kind, id) => send(ev.access, kind, Number(id & 0xffffffffn), Number(id >> 32n))
  const inAccess = target => !!target && containers.some(c => c.contains(target))
  const setClass = (name, on) => { for (const c of containers) c.classList.toggle(name, on) }
  const parkNode = b => {
    b.dataset.offscreen = '1'
    b._dearlyX = b._dearlyY = b._dearlyW = b._dearlyH = NaN
    b.style.position = 'fixed'
    b.style.left = '-9999px'
    b.style.top = '-9999px'
    b.style.width = '1px'
    b.style.height = '1px'
    b.style.opacity = '0'
    b.style.pointerEvents = 'none'
    b.style.overflow = 'hidden'
    b.style.transform = ''
  }
  const unparkNode = b => {
    delete b.dataset.offscreen
    b._dearlyX = b._dearlyY = b._dearlyW = b._dearlyH = NaN
    b.style.position = ''
    b.style.left = ''
    b.style.top = ''
    b.style.width = ''
    b.style.height = ''
    b.style.opacity = ''
    b.style.pointerEvents = ''
    b.style.overflow = ''
  }
  const clearBlurDrop = b => {
    const entry = pendingBlurDrops.get(b)
    if (!entry) return undefined
    pendingBlurDrops.delete(b)
    if (entry.timer !== null && typeof clearTimeout === 'function') clearTimeout(entry.timer)
    return entry.id
  }
  const dropNode = (id, b) => {
    parked.delete(id)
    pendingMoves.delete(id)
    clearBlurDrop(b)
    if (nodes.get(id) === b) nodes.delete(id)
    b.remove()
  }
  const scheduleBlurDrop = (id, b) => {
    if (!inAccess(b)) {
      const shouldClear = !syncing && lastFocus === id && !inAccess(document.activeElement)
      dropNode(id, b)
      if (shouldClear) action(focus, 0n)
      return
    }
    clearBlurDrop(b)
    // Keep `b` attached until `focusout` bubbles to `#access` / `#access-overlay` so an
    // external blur emits `action(focus, 0n)` before detaching; sweep on a macrotask (not a
    // microtask, which browsers run between `blur` and `focusout` while `activeElement` is
    // `body`) if a synthetic `blur` fires without a matching `focusout`.
    const entry = { id, timer: null }
    pendingBlurDrops.set(b, entry)
    if (typeof setTimeout === 'function') {
      entry.timer = setTimeout(() => {
        entry.timer = null
        if (destroyed || pendingBlurDrops.get(b) !== entry) return
        pendingBlurDrops.delete(b)
        if (!syncing && parked.has(id) && nodes.get(id) === b && !b.isComposing?.() && document.activeElement !== b) {
          const shouldClear = lastFocus === id && !inAccess(document.activeElement)
          dropNode(id, b)
          if (shouldClear) action(focus, 0n)
        }
      }, 0)
    }
  }
  const dropParked = (id, b) => {
    if (blurring === b) {
      scheduleBlurDrop(id, b)
      return
    }
    const shouldClear = !syncing && lastFocus === id && !inAccess(document.activeElement)
    dropNode(id, b)
    if (shouldClear) action(focus, 0n)
  }

  function insertPreservingFocus(b, host, ref) {
    const wasFocused = document.activeElement === b
    let saved = null, savedScroll = null
    if (wasFocused) {
      if (typeof b.setSelectionRange === 'function' && b.selectionStart != null && b.selectionEnd != null) {
        saved = { start: b.selectionStart, end: b.selectionEnd, dir: b.selectionDirection }
      }
      if (typeof b.scrollLeft === 'number') savedScroll = b.scrollLeft
    }
    b.setReparenting?.(true)
    try {
      host.insertBefore(b, ref)
      if (wasFocused) {
        b.focus({ preventScroll: true })
        if (saved) b.setSelectionRange(saved.start, saved.end, saved.dir)
        if (savedScroll !== null) b.scrollLeft = savedScroll
      }
    } finally {
      b.setReparenting?.(false)
    }
  }

  function flushPendingMove(id, b) {
    const pending = pendingMoves.get(id)
    if (!pending || destroyed || nodes.get(id) !== b || b.isComposing?.()) return
    pendingMoves.delete(id)
    const { host, idx } = pending
    const ref = host.children[idx] ?? null
    if (b.parentNode === host && (ref === b || b.nextSibling === ref)) return
    const prevSyncing = syncing
    syncing = true
    try {
      insertPreservingFocus(b, host, ref === b ? b.nextSibling : ref)
    } finally {
      syncing = prevSyncing
    }
  }

  function create(id, input) {
    const b = document.createElement(input ? 'input' : 'button')
    if (input) {
      b.syncEditor = bindEditor(
        b,
        id,
        (cid, op, anchor, caret, text, basis) => {
          if (destroyed || nodes.get(id) !== b) return
          return commit(cid, op, anchor, caret, text, basis)
        },
        () => {
          if (destroyed || nodes.get(id) !== b) return
          if (parked.has(id) && !b.isComposing?.() && (document.activeElement !== b || lastFocus !== id)) {
            dropParked(id, b)
            return
          }
          flushPendingMove(id, b)
        },
      )
      const prevBlur = b.onblur
      b.onblur = e => {
        const prevBlurring = blurring
        blurring = b
        try {
          prevBlur?.(e)
        } finally {
          blurring = prevBlurring
        }
        if (!syncing && parked.has(id) && nodes.get(id) === b && !b.isComposing?.() && !pendingBlurDrops.has(b)) {
          scheduleBlurDrop(id, b)
        }
      }
    } else b.type = 'button'
    b.dataset.id = id.toString(16).padStart(16, '0')
    b.onfocus = () => {
      if (syncing) return
      hadExternalBlur = false
      clearBlurDrop(b)
      for (const pid of [...parked]) {
        if (pid === id) continue
        const pb = nodes.get(pid)
        if (pb && !pb.isComposing?.()) dropNode(pid, pb)
      }
      setClass('pointer-focus', !!(getPointerMode && getPointerMode()))
      action(focus, id)
      if (input && !b.readOnly) {
        const end = encoder.encode(b.value).length
        commit(id, EDIT_OP.select, end, end, '', b.syncEditor.rev())
      }
    }
    if (!input) b.onclick = () => action(press, id)
    nodes.set(id, b)
    return b
  }

  const onFocusOut = e => {
    const target = e.target
    const dropId = target ? clearBlurDrop(target) : undefined
    if (!syncing && !inAccess(e.relatedTarget) && e.relatedTarget !== access.parentNode) {
      hadExternalBlur = true
    }
    const emitClear = !syncing && !inAccess(e.relatedTarget) && (dropId === undefined || lastFocus === dropId)
    if (dropId !== undefined && !syncing && parked.has(dropId) && !target.isComposing?.() && nodes.get(dropId) === target) {
      dropNode(dropId, target)
    }
    if (emitClear) action(focus, 0n)
  }
  const onKeyDown = e => {
    if (e.defaultPrevented || e.metaKey || e.altKey || e.ctrlKey || e.isComposing) return
    const wasPointer = !!(getPointerMode && getPointerMode())
    if (isTextTarget(e.target)) {
      if (e.target.isComposing?.()) return
      if (e.key === 'Escape' && isEditableTarget(e.target) && inAccess(e.target)) {
        e.preventDefault()
        setClass('pointer-focus', false)
        if (!e.repeat) send(ev.key, e.shiftKey ? 2 : 0, 27)
        else if (wasPointer) send(ev.key, 0, 0)
        return
      }
      if (e.key === 'Tab') {
        setClass('pointer-focus', false)
        if (wasPointer) send(ev.key, 0, 0)
      }
      return
    }
    const code = keyCode(e.key)
    if (code || isNavKey(e.key)) setClass('pointer-focus', false)
    if (!code) {
      // Emit zero-key sentinel when switching from pointer to keyboard so Blood clears
      // pointer modality without preventing native Tab/Shift+Tab or arrow navigation.
      if (wasPointer && isNavKey(e.key)) send(ev.key, 0, 0)
      return
    }
    e.preventDefault()
    if (!e.repeat || repeats(e.key)) send(ev.key, keyMods(e), code)
    else if (wasPointer) send(ev.key, 0, 0)
  }
  for (const c of containers) {
    c.addEventListener('focusout', onFocusOut)
    c.onkeydown = onKeyDown
  }

  const sync = (frame, pointerDown) => {
    const prevSyncing = syncing
    syncing = true
    let clearedParkedFocus = false
    let restoredFocusId = 0n
    const active = document.activeElement
    const prevFocus = lastFocus
    const nextFocus = frame.focus ?? 0n
    const surfaceEl = access.parentNode
    const isSurfaceOwned = node => !!node && (inAccess(node) || (surfaceEl != null && node === surfaceEl))
    const activeWasOwned = isSurfaceOwned(active)
    const activeWasInBase = !!(active && access.contains(active))
    const activeWasInAccess = inAccess(active)
    const activeComposing = !!(activeWasInAccess && active.isComposing?.())
    // Capture the active control's ID before control reconciliation drops occluded/removed nodes.
    let activeId = 0n
    if (activeWasInAccess) {
      for (const [id, b] of nodes) {
        if (b === active) { activeId = id; break }
      }
    }
    if (activeWasOwned) hadExternalBlur = false
    try {
      lastFocus = nextFocus
      const pointerFocus = !!(pointerDown || frame.pointerFocus || (getPointerMode && getPointerMode()))
      setClass('blood-focus', !!frame.ring && !pointerFocus)
      if (pointerFocus) setClass('pointer-focus', true)
      else if (getPointerMode || frame.pointerFocus === false || frame.ring || !frame.focus) setClass('pointer-focus', false)
      const live = new Set()
      let baseIx = 0, ovIx = 0
      for (const c of frame.controls) {
        live.add(c.id)
        const isOverlay = !!(c.flags & CTRL_OVERLAY)
        const host = (isOverlay && accessOverlay) ? accessOverlay : access
        const idx = host === accessOverlay ? ovIx++ : baseIx++
        const input = c.role === ROLE.textField
        let b = nodes.get(c.id)
        if (b && input !== isInputElement(b)) { dropNode(c.id, b); b = null }
        b ??= create(c.id, input)
        if (parked.delete(c.id)) {
          clearBlurDrop(b)
          unparkNode(b)
        }
        const [x, y, w, h] = c.rect
        if (b._dearlyX !== x || b._dearlyY !== y) {
          b.style.transform = `translate3d(${x}px,${y}px,0)`
          b._dearlyX = x
          b._dearlyY = y
        }
        if (b._dearlyW !== w) { b.style.width = `${w}px`; b._dearlyW = w }
        if (b._dearlyH !== h) { b.style.height = `${h}px`; b._dearlyH = h }
        const disabled = !!(c.flags & A11Y_FLAG.disabled)
        if (b.disabled !== disabled) b.disabled = disabled
        const readOnly = !!(c.flags & A11Y_FLAG.readOnly)
        if (input) {
          if (b.readOnly !== readOnly) b.readOnly = readOnly
        }
        const isPlainButton = !input && c.role !== ROLE.switch
        // Dearly patch: a button's description is written as its full name ("Row 1, column 4, blank").
        const label = isPlainButton ? c.value || c.name : c.name
        if (b.ariaLabel !== label) b.ariaLabel = label
        if (input) b.syncEditor(c, frame)
        if (isPlainButton && (c.flags & A11Y_FLAG.selectable)) b.ariaPressed = String(!!(c.flags & A11Y_FLAG.selected))
        else if (b.hasAttribute('aria-pressed')) b.removeAttribute('aria-pressed')
        // Only emit aria-expanded="true" on plain buttons: the 6-bit A11Y_FLAG ABI has no EXPANDABLE
        // bit, and ARIA 1.2 disallows aria-expanded on textbox/switch (and aria-posinset/aria-setsize
        // on button/switch/checkbox/textbox; posInSet/setSize stay decoded for Phase 1 set roles).
        if (isPlainButton && (c.flags & A11Y_FLAG.expanded)) {
          if (b.getAttribute('aria-expanded') !== 'true') b.setAttribute('aria-expanded', 'true')
        } else if (b.hasAttribute('aria-expanded')) b.removeAttribute('aria-expanded')
        if (b.hasAttribute('aria-posinset')) b.removeAttribute('aria-posinset')
        if (b.hasAttribute('aria-setsize')) b.removeAttribute('aria-setsize')
        const isMixedSwitch = c.role === ROLE.switch && c.value === 'mixed'
        if (c.role === ROLE.switch) {
          const wantRole = isMixedSwitch ? 'checkbox' : 'switch'
          const checked = isMixedSwitch ? 'mixed' : String(!!(c.flags & A11Y_FLAG.checked))
          if (b.role !== wantRole) b.role = wantRole
          if (b.ariaChecked !== checked) b.ariaChecked = checked
        } else if (b.role) {
          b.removeAttribute('role')
          b.removeAttribute('aria-checked')
        }
        const desc = !input && !isPlainButton && c.value && c.value !== c.name && !isMixedSwitch ? c.value : ''
        if (desc) {
          if (b.getAttribute('aria-description') !== desc) b.setAttribute('aria-description', desc)
        } else if (b.hasAttribute('aria-description')) b.removeAttribute('aria-description')
        const ref = host.children[idx] ?? null
        if (b.parentNode === host && (ref === b || b.nextSibling === ref)) {
          pendingMoves.delete(c.id)
        } else if (b.parentNode && typeof host.moveBefore === 'function' && b.isConnected && host.isConnected && (!b.getRootNode || !host.getRootNode || b.getRootNode() === host.getRootNode())) {
          pendingMoves.delete(c.id)
          b.setReparenting?.(true)
          try {
            host.moveBefore(b, ref === b ? b.nextSibling : ref)
          } finally {
            b.setReparenting?.(false)
          }
        } else if (b.parentNode && b.isComposing?.()) {
          pendingMoves.set(c.id, { host, idx })
        } else {
          pendingMoves.delete(c.id)
          insertPreservingFocus(b, host, ref === b ? b.nextSibling : ref)
        }
      }
      for (const [id, b] of nodes) {
        if (live.has(id)) continue
        if (isInputElement(b) && frame.focus === id && frame.focusValue === null) {
          if (!b.readOnly) b.readOnly = true
          b.cancelComposition?.(false)
        }
        const composing = !!b.isComposing?.()
        if (isEditableTarget(b) && (composing || (document.activeElement === b && frame.focus === id))) {
          pendingMoves.delete(id)
          if (!parked.has(id)) {
            parked.add(id)
            parkNode(b)
          }
          if (frame.focus === id && frame.focusValue !== undefined && frame.focusValue !== null) {
            if (b.readOnly) b.readOnly = false
            b.syncEditor({ value: frame.focusValue }, frame)
          }
          continue
        }
        if (parked.has(id) && !composing && frame.focus === id && !inAccess(document.activeElement)) {
          clearedParkedFocus = true
        }
        dropNode(id, b)
      }
      const activeStillComposing = !!(activeWasInAccess && active.isComposing?.())
      const wantModal = !!(frame.modal && accessOverlay)
      let modalJustOpened = false
      let modalRestoreTarget = null
      let modalRestoreId = 0n
      if (wantModal && !modalOpen) {
        modalOpen = true
        modalJustOpened = true
        prevAccessInert = !!access.inert
        prevAccessAriaHidden = access.getAttribute?.('aria-hidden') ?? null
        prevOverlayRole = accessOverlay.getAttribute?.('role') ?? null
        prevOverlayAriaModal = accessOverlay.getAttribute?.('aria-modal') ?? null
        prevOverlayTabIndex = accessOverlay.getAttribute?.('tabindex') ?? null
        prevOverlayAriaLabel = accessOverlay.getAttribute?.('aria-label') ?? null
        modalReturnId = 0n
        modalReturnEl = null
        if (active && (activeWasInBase || (surfaceEl != null && active === surfaceEl))) {
          modalReturnEl = active
          modalReturnId = activeId
        } else if (activeWasInAccess) {
          modalReturnEl = surfaceEl ?? null
        }
        access.inert = true
        access.setAttribute?.('aria-hidden', 'true')
        accessOverlay.setAttribute?.('role', 'dialog')
        accessOverlay.setAttribute?.('aria-modal', 'true')
        if (prevOverlayAriaLabel === null && accessOverlay.getAttribute?.('aria-labelledby') == null) {
          ownsDialogLabel = true
        }
      } else if (!wantModal && modalOpen) {
        restoreModalAttrs()
        const savedId = modalReturnId
        const savedEl = modalReturnEl
        modalReturnId = 0n
        modalReturnEl = null
        const body = typeof document !== 'undefined' ? document.body : null
        const docEl = typeof document !== 'undefined' ? document.documentElement : null
        const canRestore = !activeStillComposing && (
          activeWasOwned || (lastSyncOwned && !hadExternalBlur && (active == null || active === body || active === docEl))
        )
        if (canRestore && (nextFocus === 0n || nextFocus === savedId)) {
          const byId = savedId !== 0n && !parked.has(savedId) ? nodes.get(savedId) ?? null : null
          let cand = savedId !== 0n ? byId : savedEl
          if (!cand || cand.dataset?.offscreen === '1' || cand.disabled || cand.isConnected === false || !isSurfaceOwned(cand)) {
            cand = surfaceEl ?? null
          }
          if (cand && typeof cand.focus === 'function') {
            modalRestoreTarget = cand
            if (byId && cand === byId) modalRestoreId = savedId
          }
        }
      }

      if (wantModal) nameDialog(frame, modalJustOpened)
      const toPanel = wantModal && landOnPanel
      landOnPanel = false

      const focusMoved = nextFocus !== prevFocus
      if (focusMoved) syncedFocus = 0n
      const target = nextFocus !== 0n && !parked.has(nextFocus) ? nodes.get(nextFocus) ?? null : null
      const targetUsable = !!(target && !target.disabled && (!modalOpen || !access.contains(target)))
      const effectiveComposing = activeStillComposing && !(modalOpen && activeWasInBase)
      const focusDom = el => {
        if (!el || typeof el.focus !== 'function') return
        el.setReparenting?.(true)
        try {
          el.focus({ preventScroll: true })
        } finally {
          el.setReparenting?.(false)
        }
      }
      const focusOverlayFallback = () => {
        if (!accessOverlay) return
        const firstOv = [...(accessOverlay.children ?? [])].find(ch => !ch.disabled && !ch.dataset?.offscreen && typeof ch.focus === 'function')
        if (firstOv) {
          if (document.activeElement !== firstOv) focusDom(firstOv)
          for (const [id, b] of nodes) {
            if (b === firstOv) { syncedFocus = id; if (nextFocus !== id) restoredFocusId = id; break }
          }
        } else if (typeof accessOverlay.focus === 'function') {
          if (prevOverlayTabIndex === null) accessOverlay.setAttribute?.('tabindex', '-1')
          if (document.activeElement !== accessOverlay) focusDom(accessOverlay)
        } else if (surfaceEl && document.activeElement !== surfaceEl) {
          focusDom(surfaceEl)
        }
      }
      if (toPanel && !effectiveComposing && (activeWasOwned || lastSyncOwned)) {
        // The dialog itself takes focus: Tab reaches its buttons, Enter and Space press nothing.
        accessOverlay.setAttribute?.('tabindex', '-1')
        focusDom(accessOverlay)
        syncedFocus = nextFocus
        if (nextFocus !== 0n) clearedParkedFocus = true
      } else if (pointerDown) {
        if (targetUsable) {
          target.focus({ preventScroll: true })
          syncedFocus = nextFocus
        } else if (modalJustOpened && activeWasInBase) {
          focusOverlayFallback()
        }
      } else if (!effectiveComposing) {
        if (targetUsable && syncedFocus !== nextFocus && activeWasOwned) {
          if (document.activeElement !== target) focusDom(target)
          syncedFocus = nextFocus
        } else if (targetUsable && document.activeElement === target) {
          syncedFocus = nextFocus
        } else if (modalJustOpened && activeWasOwned && (!accessOverlay.contains(active) || active.isConnected === false)) {
          focusOverlayFallback()
        } else if (modalRestoreTarget && document.activeElement !== modalRestoreTarget) {
          focusDom(modalRestoreTarget)
          if (modalRestoreId !== 0n) {
            syncedFocus = modalRestoreId
            if (nextFocus === 0n) restoredFocusId = modalRestoreId
          }
        } else if (focusMoved && nextFocus === 0n && activeWasInAccess && active !== accessOverlay) {
          if (modalOpen) focusOverlayFallback()
          else if (surfaceEl && typeof surfaceEl.focus === 'function') focusDom(surfaceEl)
          else active.blur?.()
        } else if (modalOpen && activeWasOwned && (!accessOverlay.contains(document.activeElement) || document.activeElement?.isConnected === false)) {
          focusOverlayFallback()
        }
      }
      // Dearly patch: scrolling a focused control out of view removes its button. Keep focus on the
      // page, and hand it back when the control returns.
      if (activeWasInAccess && active.isConnected === false && surfaceEl && document.activeElement === document.body) {
        focusDom(surfaceEl)
        syncedFocus = 0n
      }
      lastSyncOwned = isSurfaceOwned(document.activeElement)
    } finally {
      syncing = prevSyncing
    }
    if (clearedParkedFocus && !destroyed && !syncing) action(focus, 0n)
    else if (restoredFocusId !== 0n && !destroyed && !syncing) action(focus, restoredFocusId)
  }
  sync.destroy = () => {
    destroyed = true
    restoreModalAttrs()
    dialogNote?.remove()
    lastSyncOwned = false
    hadExternalBlur = false
    modalReturnId = 0n
    modalReturnEl = null
    for (const c of containers) {
      c.removeEventListener('focusout', onFocusOut)
      c.onkeydown = null
    }
    for (const b of [...pendingBlurDrops.keys()]) clearBlurDrop(b)
    for (const id of [...parked]) nodes.get(id)?.remove()
    parked.clear()
    pendingMoves.clear()
    nodes.clear()
  }
  return sync
}

// Compiles while the download is still arriving. Streaming needs the exact MIME type.
async function compileWasm() {
  const res = await load('surface.wasm')
  if (WebAssembly.compileStreaming && /^\s*application\/wasm\s*$/i.test(res.headers?.get('content-type') ?? '')) {
    return WebAssembly.compileStreaming(res)
  }
  return WebAssembly.compile(await res.arrayBuffer())
}

export async function start(opts = {}) {
  const surface = el('surface'), access = el('access'), back = el('back'), labelsEl = el('labels')
  const missing = [
    ['#surface', surface],
    ['#access', access],
    ['#back', back],
    ['#labels', labelsEl],
  ].filter(([, node]) => !node).map(([id]) => id)
  if (missing.length) {
    throw Error(`Missing required surface element: ${missing.join(', ')}`)
  }
  const captureScroll = opts?.captureScroll !== undefined
    ? !!opts.captureScroll : surface.dataset.captureScroll === 'true'
  const fixedHeight = surface.dataset.height && surface.dataset.height !== 'auto'
    ? posFinite(Number(surface.dataset.height)) : 0
  if (fixedHeight > 0) surface.style.height = `${fixedHeight}px`
  const ink = labelsEl.getContext('2d')
  const { overlayBack, overlayLabels, accessOverlay, createdIds: createdOverlayIds } = ensureOverlayCanvases(surface, access)
  const overlayInk = overlayLabels.getContext('2d')
  let releaseHostStyle = () => {}
  let createdLiveIds = []
  let announcer = createAnnouncer(null, null)
  const removeCreatedOverlays = () => {
    announcer.destroy()
    for (const id of createdOverlayIds) el(id)?.remove()
    for (const id of createdLiveIds) el(id)?.remove()
    releaseHostStyle()
  }
  try {
    releaseHostStyle = ensureHostStyle()
    const live = ensureLiveRegions(surface)
    createdLiveIds = live.createdIds
    announcer = createAnnouncer(live.polite, live.assertive)
  } catch (err) {
    removeCreatedOverlays()
    throw err
  }

  let startupLoss = null
  let runtimeReady = false
  const onDeviceLost = err => {
    if (!runtimeReady) {
      startupLoss ??= err
      return
    }
    failRuntime(err, true)
  }
  const [wasmRes, renRes] = await Promise.allSettled([
    compileWasm(),
    renderer(back, onDeviceLost, overlayBack),
  ])
  let destroyRenderer = renRes.status === 'fulfilled' ? renRes.value[2] : () => {}
  if (wasmRes.status === 'rejected') { destroyRenderer(); removeCreatedOverlays(); throw wasmRes.reason }
  if (renRes.status === 'rejected') { removeCreatedOverlays(); throw renRes.reason }
  if (startupLoss) { destroyRenderer(); removeCreatedOverlays(); throw startupLoss }
  const wasm = wasmRes.value
  const [kind, draw] = renRes.value
  let width = 0, height = fixedHeight || posFinite(surface.clientHeight) || 134
  let lastPoint = [-16, -16], lastFocusId = 0n, clicked = false
  let scale = 1, serial = 0, sendSeq = 0, raf = 0, timer = 0, pointer = null, pointerCaptured = false
  let detachWindowPointer = null, observer = null, sync = null, tornDown = false
  let lastInputWasPointer = false, lastFrame = null, lastDigest = null, lastStepNow = 0
  let showShapes = el('back-toggle')?.checked !== false, showLabels = el('labels-toggle')?.checked !== false, lastInterleaved = false
  function applyShapesVis() {
    const vis = showShapes ? 'visible' : 'hidden'
    const backEl = el('back')
    if (backEl) backEl.style.visibility = vis
    const ov = el('overlay')
    if (ov) ov.style.visibility = vis
    access.classList.toggle('no-shapes', !showShapes)
    accessOverlay.classList.toggle('no-shapes', !showShapes)
  }
  function applyLabelsVis() {
    const vis = showLabels ? 'visible' : 'hidden'
    const lbl = el('labels')
    if (lbl) lbl.style.visibility = vis
    const ovl = el('overlay-labels')
    if (ovl) ovl.style.visibility = vis
  }
  const cleanups = []
  const listen = (target, type, fn, opts) => {
    if (!target) return
    target.addEventListener(type, fn, opts)
    cleanups.push(() => target.removeEventListener(type, fn, opts))
  }
  // Dearly patch: today's local date and hour come from the browser; the game itself
  // turns them into the daily puzzle, greeting, and archive.
  const query = new URLSearchParams(typeof location !== 'undefined' ? location.search : '')
  const today = () => {
    const now = new Date()
    let dayKey = now.getFullYear() * 10000 + (now.getMonth() + 1) * 100 + now.getDate()
    let hour = now.getHours()
    if (/^\d{8}$/.test(query.get('day') || '')) dayKey = Number(query.get('day'))
    if (/^\d{1,2}$/.test(query.get('hour') || '')) hour = Math.max(0, Math.min(23, Number(query.get('hour'))))
    return { dayKey, hour }
  }
  let day = today()
  const reduceQuery = matchMedia('(prefers-reduced-motion: reduce)')
  // A finger needs on-screen keys at any width. A touch laptop still reports a fine main pointer.
  const touch = matchMedia('(pointer: coarse)').matches
    || (globalThis.navigator?.maxTouchPoints > 0 && !matchMedia('(any-pointer: fine)').matches)
  let ui
  try {
    ui = await openWindow(wasm, posFinite(surface.clientWidth), height, reduceQuery.matches, day.dayKey, day.hour, touch)
  } catch (err) {
    destroyRenderer()
    removeCreatedOverlays()
    throw err
  }
  // Dearly patch: restore and persist the compact save that Blood produces.
  const storageKey = opts?.storageKey || 'dearly.save.v1'
  const encodeSave = bytes => {
    let out = ''
    for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000))
    return btoa(out)
  }
  const decodeSave = text => {
    const bin = atob(text)
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
    return out
  }
  const badKey = 'dearly.save.bad', conflictKey = 'dearly.save.conflict'
  const snapshot = () => {
    const bytes = ui.saveState()
    return bytes ? encodeSave(bytes) : null
  }
  const tryDecode = text => { try { return decodeSave(text) } catch { return null } }
  // `synced` is this tab's state when it last agreed with storage: until the state moves off it,
  // nothing is written, so an idle tab never overwrites newer progress. `seen` is the stored text
  // that state already includes. `keepStored` protects a save that could not be backed up.
  let restored = null, seen = null, synced = null, keepStored = false
  try { restored = localStorage.getItem(storageKey) } catch {}
  if (restored) {
    let loaded = false
    try { loaded = ui.loadState(decodeSave(restored)) } catch (err) { console.error(err) }
    if (loaded) seen = restored
    // An unreadable save is set aside before a fresh one replaces it.
    else if (!ui.dead) try { localStorage.setItem(badKey, restored) } catch { keepStored = true }
  }
  if (!ui.dead) synced = snapshot()
  let warned = false
  const storageWorks = ok => {
    const bar = el('storage-warning')
    if (!bar || bar.hidden === ok) return
    bar.hidden = ok
    // The page moves down to make room, so the notice covers nothing.
    document.documentElement.style.setProperty('--warning-h', ok ? '0px' : `${bar.offsetHeight}px`)
    if (!ok && !warned) {
      warned = true
      announcer.announce(bar.textContent.trim())
    }
  }
  let saveTimer = 0
  const persistNow = () => {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = 0 }
    if (tornDown || ui.dead) return
    try {
      const mine = snapshot()
      if (!mine || mine === synced) return
      if (keepStored) { storageWorks(false); return }
      // localStorage has no transaction, but this read and write run without a break.
      const stored = localStorage.getItem(storageKey)
      let text = mine
      if (stored && stored !== mine) {
        const theirs = tryDecode(stored)
        const merged = theirs && synced ? mergeSave(decodeSave(synced), decodeSave(mine), theirs) : null
        if (merged) {
          // Both tabs changed one puzzle: this edit wins and their save is kept beside it.
          if (merged.clash) localStorage.setItem(conflictKey, stored)
          text = encodeSave(merged.out)
        } else if (stored !== restored) {
          // Another version of Dearly wrote this. Leave it alone and keep ours beside it.
          localStorage.setItem(conflictKey, mine)
          storageWorks(false)
          return
        }
      }
      localStorage.setItem(storageKey, text)
      synced = mine
      if (text === mine) seen = text
      storageWorks(true)
    } catch {
      storageWorks(false)
    }
  }
  const schedulePersist = () => {
    if (saveTimer || tornDown || ui.dead) return
    saveTimer = setTimeout(() => { saveTimer = 0; persistNow() }, 220)
  }
  if (typeof window !== 'undefined') {
    window.__dearly = { ui, frame: () => lastFrame, persist: () => persistNow(), storageKey }
  }
  // Dearly patch: the first paint waits for the fonts, so no fallback face ever shows. A stalled
  // font holds it for four seconds at most, then the page repaints when the font arrives.
  let fontsLate = false
  if (opts?.fontsReady) {
    fontsLate = await Promise.race([
      Promise.resolve(opts.fontsReady).then(() => false, () => false),
      new Promise(resolve => setTimeout(resolve, 4000, true)),
    ])
  }
  if (startupLoss) {
    destroyRenderer()
    removeCreatedOverlays()
    try { ui?.close() } catch {}
    throw startupLoss
  }
  runtimeReady = true
  // Until the first frame is up, a failure is kept for `start` to report.
  let booting = true, failure = null

  function clearSchedule() {
    if (raf) { cancelAnimationFrame(raf); raf = 0 }
    if (timer) { clearTimeout(timer); timer = 0 }
  }

  function paint(frame) {
    lastInterleaved = !!draw(frame, width, height, scale, { baseInk: ink, overlayInk, showShapes, showLabels })
  }

  function releasePointer() {
    if (detachWindowPointer) {
      const detach = detachWindowPointer
      detachWindowPointer = null
      detach()
    }
    if (pointer === null) return
    const id = pointer
    const wasCaptured = pointerCaptured
    pointer = null
    pointerCaptured = false
    if (!wasCaptured || typeof surface.releasePointerCapture !== 'function') return
    try {
      if (typeof surface.hasPointerCapture !== 'function' || surface.hasPointerCapture(id)) {
        surface.releasePointerCapture(id)
      }
    } catch {}
  }

  function teardown() {
    if (tornDown) return
    tornDown = true
    lastFrame = null
    lastInterleaved = false
    releasePointer()
    observer?.disconnect()
    clearSchedule()
    sync?.destroy()
    while (cleanups.length) cleanups.pop()()
    destroyRenderer()
    while (access.firstChild) access.firstChild.remove()
    while (accessOverlay.firstChild) accessOverlay.firstChild.remove()
    removeCreatedOverlays()
    try { ui?.close() } catch {}
  }

  function failRuntime(err, forceTeardown = false) {
    lastFrame = null
    lastInterleaved = false
    if (!booting) persistNow()
    if (forceTeardown || ui?.dead) teardown()
    else clearSchedule()
    if (booting) { failure ??= err; return }
    console.error(err)
    fail(err, true)
  }

  function send(type = 0, mods = 0, a = 0, b = 0, now = performance.now()) {
    if (tornDown || ui.dead) return null
    if (type === ev.down || (type === ev.access && mods === focus && (a || b))) clicked = true
    else if (type === ev.key && clicked) {
      // Dearly patch: on the solve screen, typing after a click (or after a dialog hands focus back
      // to its button) drops that focus. Otherwise Blood keeps painting the control as pressed.
      clicked = false
      // Tab on the sudoku walks on from the clicked control, so that one keeps focus.
      if (lastFrame?.focus && isSolving(lastFrame) && !(a === 9 && isSudoku(lastFrame))) {
        send(ev.down, 0, -16, -16, now)
        send(ev.cancel, 0, 0, 0, now)
        send(ev.move, 0, lastPoint[0], lastPoint[1], now)
        clicked = false
        const active = document.activeElement
        if (active && (access.contains(active) || accessOverlay.contains(active))) surface.focus({ preventScroll: true })
        if (tornDown || ui.dead) return null
      }
    }
    const mySeq = ++sendSeq
    let frame, same = false
    const focusBefore = lastFocusId, wasInterleaved = lastInterleaved
    // Dearly patch: most pointer moves change nothing. Read the old frame before the step reuses it.
    const digestBefore = type === ev.move && lastFrame ? lastDigest ?? frameDigest(lastFrame) : null
    lastFrame = null
    lastDigest = null
    lastInterleaved = false
    try {
      if (type === ev.key) lastInputWasPointer = false
      lastStepNow = now
      frame = ui.step(now, type, mods, a, b)
      if (frame.quit) {
        setText('status', 'Closed')
        setText('counter', `${++serial} · closed`)
        teardown()
        return null
      }
      lastFrame = frame
      frame.pointerFocus = lastInputWasPointer
      if (digestBefore !== null) {
        lastDigest = frameDigest(frame)
        same = lastDigest === digestBefore && frame.focus === focusBefore
      }
      if (same) lastInterleaved = wasInterleaved
      else {
        paint(frame)
        sync(frame, type === ev.down)
        // Opening or closing a dialog moves focus, which steps again from inside `sync`.
        if (sendSeq === mySeq) {
          lastFocusId = frame.focus
          drawRing(frame, type, focusBefore)
          speak(frame, type)
          summarize(frame, type)
        }
        schedulePersist()
      }
    } catch (err) {
      failRuntime(err, serial === 0)
      return null
    }
    if (tornDown || ui.dead) return null
    if (sendSeq !== mySeq) return lastFrame
    if (type === ev.key || type === ev.up || (type === ev.access && mods === press)) queueMicrotask(followClue)
    const state = frame.wakeup.kind === 'now' ? 'moving' : frame.wakeup.kind === 'at' ? 'waiting' : 'at rest'
    setText('counter', `${++serial} · ${state}`)
    setText('stats', `${frame.count} shapes · ${frame.runs.length} labels · ${frame.controls.length} HTML controls`)
    clearSchedule()
    if (frame.wakeup.kind === 'now') {
      raf = requestAnimationFrame(() => { raf = 0; send() })
    } else if (frame.wakeup.kind === 'at') {
      const waitMs = clampTimeoutMs(frame.wakeup.deadline - performance.now())
      timer = setTimeout(() => { timer = 0; send() }, waitMs)
    }
    return frame
  }

  function repaintIfInterleaved() {
    if (!lastInterleaved || !lastFrame || tornDown || ui.dead || !(width > 0 && height > 0)) return
    try {
      paint(lastFrame)
    } catch (err) {
      failRuntime(err)
    }
  }

  // Reuses the same timestamp for the preceding `EV.move` and `EV.scroll` so `route_event_tick`
  // never injects a `Tick` between them; an unconsumed scroll leaves `FrameBuffers` untouched.
  function dispatchScroll(movePt, sx, sy) {
    const now = movePt ? performance.now() : lastStepNow
    if (movePt && !send(ev.move, 0, movePt[0], movePt[1], now)) return false
    if (tornDown || ui.dead) return false
    const before = !captureScroll && lastFrame ? frameDigest(lastFrame) : null
    const after = send(ev.scroll, 0, sx, sy, now)
    if (!after) return false
    return captureScroll || (before !== null && frameDigest(after) !== before)
  }

  // Dearly patch: like `dispatchScroll`, but says whether anything moved.
  function scrollMoved(pt, sy) {
    const now = performance.now()
    if (!send(ev.move, 0, pt[0], pt[1], now) || !lastFrame) return false
    const before = scrollMark(lastFrame)
    const after = send(ev.scroll, 0, 0, sy, now)
    return !!after && scrollMark(after) !== before
  }

  // Dearly patch: read out toasts, the current clue and the selected square. The clock is never
  // announced.
  let spokenToast = '', spokenClue = '', spokenSquare = ''
  // Blood describes a square as "Row 1, column 3, letter T, …, selected, needs another look", or in
  // the sudoku "Row 1, column 3, empty, notes 1 3, selected, wrong".
  function readSquare(frame) {
    for (const c of frame.controls) {
      if (c.overlay || !/, selected\b/.test(c.value)) continue
      const m = /^Row (\d+), column (\d+), (?:letter )?(given [1-9]|[A-Z]\b|[1-9]|blank|empty)/.exec(c.value)
      if (!m) continue
      const notes = /, notes(?: [1-9])+/.exec(c.value)?.[0] ?? ''
      const marks = [', needs another look', ', wrong', ', repeated nearby', ', revealed']
        .filter(mark => c.value.includes(mark)).join('')
      return `${capital(m[3])}, row ${m[1]} column ${m[2]}${notes}${marks}`
    }
    return ''
  }
  function speak(frame, type) {
    if (frame.modal || type === ev.move) return
    const toast = frame.runs.filter(r => r.overlay).map(r => r.text).join(' ').trim()
    if (toast !== spokenToast) {
      spokenToast = toast
      announcer.announce(toast)
    }
    const clue = readClue(frame)
    if (clue !== spokenClue) {
      spokenClue = clue
      if (type !== ev.resize && type !== ev.hotkey) announcer.announce(clue)
    }
    const square = readSquare(frame)
    if (square && square !== spokenSquare) {
      spokenSquare = square
      if (type === ev.key || type === ev.access) announcer.announce(square)
    }
  }

  // Dearly patch: the page is painted, so its headings and words are repeated in hidden HTML for
  // screen readers. It is not a live region and takes no focus.
  const pageText = document.createElement('div')
  pageText.id = 'dearly-page-text'
  pageText.className = 'blood-ui-sr-only'
  const heading = document.createElement('h1')
  heading.textContent = 'Dearly'
  const summary = document.createElement('div')
  summary.id = 'dearly-summary'
  pageText.append(heading, summary)
  surface.parentNode.insertBefore(pageText, surface)
  cleanups.push(() => pageText.remove())
  let home = {}, askedHome = false, wasSolving = false, summaryText = '', sudokuSeen = {}
  const puzzleNames = new Map()
  // Lines scrolled out of a small screen are not drawn, and phone and tablet puzzles show no title.
  // A spare copy of the game, laid out wide, is asked for them. The one being played is untouched.
  async function askSpare(screen, save, read) {
    let spare, found
    try {
      spare = await openWindow(wasm, 1366, 768, true, day.dayKey, day.hour)
      const copy = save.slice()
      copy[6] = screen
      // A solved game would be restored to the home screen.
      if (screen) copy[SAVE_HEADER + copy[7] * SAVE_GAME] &= ~2
      if (!spare.loadState(copy)) return
      spare.step(1, ev.resize, 0, 1366 * 16, 768 * 16)
      found = read(spare.step(2, ev.hotkey, 0, 98, 0))
    } catch (err) {
      console.warn('Could not read the page summary:', err)
    } finally {
      try { spare?.close() } catch {}
    }
    return found
  }
  const redoSummary = () => { if (lastFrame && !tornDown && !ui.dead) summarize(lastFrame, ev.hotkey) }
  function solveLines(frame) {
    const save = ui.saveState()
    if (!save) return []
    const ix = save[7], at = SAVE_HEADER + ix * SAVE_GAME
    const drawn = readPuzzleName(frame)
    if (drawn) puzzleNames.set(ix, drawn)
    else if (!puzzleNames.has(ix)) {
      puzzleNames.set(ix, null)
      askSpare(1, save, readPuzzleName).then(name => { puzzleNames.set(ix, name); redoSummary() })
    }
    const name = puzzleNames.get(ix)
    const filled = countFilled(save, at + 15, 225)
    const status = solvedStatus(save[at])
      ?? (filled ? `${filled} ${filled === 1 ? 'square' : 'squares'} filled in.` : 'Nothing filled in yet.')
    return [['h2', name?.title ?? 'Crossword'], ['p', name?.meta], ['p', status]]
  }
  const countFilled = (save, from, n) => save.subarray(from, from + n).reduce((sum, cell) => sum + (cell ? 1 : 0), 0)
  const solvedStatus = flags => flags & 2 ? (flags & 4 ? 'Solved, with some help.' : 'Solved.') : null
  function sudokuLines(frame) {
    const save = ui.saveState()
    if (!save || save[4] !== 4) return [['h2', 'Sudoku']]
    const at = sudokuAt(save), day = sudokuDay(save)
    // The title and grade may be scrolled out of view, so the day's are kept once seen.
    if (sudokuSeen.day !== day) sudokuSeen = { day }
    const title = frame.runs.find(r => !r.overlay && r.face === 16 && /Sudoku$/.test(r.text))?.text
    if (title) sudokuSeen.title = title
    sudokuSeen.grade = readGrade(frame) ?? sudokuSeen.grade
    return [
      ['h2', sudokuSeen.title ?? 'Sudoku'], ['p', sudokuSeen.grade && `9×9 · ${sudokuSeen.grade}`],
      ['p', solvedStatus(save[at]) ?? `${countFilled(save, at + 22, 81)} of 81 squares filled.`],
    ]
  }
  function homeLines(frame) {
    // Progress may have changed while solving, even if its line is now scrolled away.
    if (wasSolving) {
      delete home.status
      delete home.sudokuStatus
      askedHome = false
    }
    Object.assign(home, readHome(frame))
    const save = !askedHome && !(home.status && home.sudokuStatus && home.made) && ui.saveState()
    if (save) {
      askedHome = true
      const asked = home
      // What is on screen wins: the spare copy only fills the gaps.
      askSpare(0, save, readHome).then(found => {
        for (const key in found) asked[key] ??= found[key]
        redoSummary()
      })
    }
    return [
      ['h2', home.greeting], ['p', home.date],
      ['h2', home.title && `Today’s crossword: ${home.title}`], ['p', home.note], ['p', home.meta], ['p', home.status],
      ['h2', home.sudoku], ['p', home.grade && `9×9 · ${capital(home.grade)}`], ['p', home.sudokuNote],
      ['p', home.sudokuStatus], ['p', home.made],
    ]
  }
  function summarize(frame, type) {
    // A dialog covers the page, and its words go with it.
    pageText.inert = !!frame.modal
    // Type 0 is a timer or animation step: the clock never rewrites this.
    if (frame.modal || type === ev.move || type === 0) return
    const sudoku = isSudoku(frame), solving = sudoku || isCrossword(frame)
    const lines = (sudoku ? sudokuLines(frame) : solving ? solveLines(frame) : homeLines(frame)).filter(line => line[1])
    wasSolving = solving
    const text = JSON.stringify(lines)
    if (text === summaryText) return
    summaryText = text
    summary.replaceChildren(...lines.map(([tag, words]) => {
      const node = document.createElement(tag)
      node.textContent = words
      return node
    }))
  }

  // Dearly patch: Blood's Tab only knows the controls on screen. These walk a scrolling list to its
  // end before leaving it, and enter one from its near end.
  const layerControls = frame => {
    const over = frame.controls.some(c => c.overlay)
    return frame.controls.filter(c => c.overlay === over && !(c.flags & A11Y_FLAG.disabled))
  }
  // A scroll area shows up as the clip its text shares. Returns the smallest one around a control.
  function scrollArea(frame, c) {
    const [x, y, w, h] = c.rect
    let best = null
    for (const r of frame.runs) {
      const b = r.bounds
      if (r.overlay !== c.overlay || !(b[3] > 0)) continue
      if (x < b[0] - 1 || y < b[1] - 1 || x + w > b[0] + b[2] + 1 || y + h > b[1] + b[3] + 1) continue
      if (!best || b[2] * b[3] < best[2] * best[3]) best = b
    }
    return best
  }
  const sameArea = (a, b) => !!a && !!b && a.every((v, i) => Math.abs(v - b[i]) < 1)
  const areaControls = (frame, area) => layerControls(frame).filter(c => sameArea(scrollArea(frame, c), area))
  function nextInArea(from, area, dir) {
    if (!lastFrame) return null
    const list = areaControls(lastFrame, area)
    const at = list.findIndex(c => c.id === from.id)
    return (at < 0 ? list.at(dir > 0 ? 0 : -1) : list[at + dir]) ?? null
  }
  const areaScroll = (area, dy) =>
    scrollMoved([Math.round((area[0] + area[2] / 2) * 16), Math.round((area[1] + area[3] / 2) * 16)], clampI32(dy * 16))
  // Scrolls an area to its near end, then on until a control shows. Returns that control.
  function enterArea(area, dir) {
    areaScroll(area, dir * 1e5)
    for (let i = 0; i < 12 && lastFrame; i++) {
      const c = areaControls(lastFrame, area).at(dir > 0 ? 0 : -1)
      if (c) return c
      if (!areaScroll(area, -dir * area[3] * 0.6)) break
    }
    return null
  }
  const focusControl = c => send(ev.access, focus, Number(c.id & 0xffffffffn), Number(c.id >> 32n))
  function sendTab(mods) {
    lastInputWasPointer = false
    if (!lastFrame || isCrossword(lastFrame)) { send(ev.key, mods, 9); return }
    const dir = mods & 2 ? -1 : 1
    const focused = () => lastFrame && lastFrame.focus ? layerControls(lastFrame).find(c => c.id === lastFrame.focus) ?? null : null
    const from = focused()
    const area = from && scrollArea(lastFrame, from)
    let next = null, scrolled = false
    if (area && !nextInArea(from, area, dir)) {
      for (let i = 0; i < 6 && !next && areaScroll(area, -dir * area[3] * 0.6); i++) {
        scrolled = true
        next = nextInArea(from, area, dir)
      }
    }
    const order = from && lastFrame ? layerControls(lastFrame).map(c => c.id) : []
    if (!next && !area && from && !from.overlay && from.id === order.at(dir > 0 ? -1 : 0)) {
      // On a short window the page can hold no visible control at all, so Tab would skip it.
      const page = lastFrame.runs.find(r => !r.overlay && r.bounds[3] > 0 && !areaControls(lastFrame, r.bounds).length)
      if (page) {
        next = enterArea(page.bounds, dir)
        scrolled = true
      }
    }
    if (next) focusControl(next)
    else {
      send(ev.key, mods, 9)
      // A dialog's backdrop takes focus but is not a control. Step over it.
      if (lastFrame?.focus && !lastFrame.controls.some(c => c.id === lastFrame.focus)) send(ev.key, mods, 9)
      const to = focused()
      const into = to && scrollArea(lastFrame, to)
      const wrapped = !!to && (order.indexOf(to.id) - order.indexOf(from?.id)) * dir <= 0
      if (from && into && (wrapped || !sameArea(area, into))) {
        scrolled = true
        const end = enterArea(into, dir)
        if (end && end.id !== to.id) focusControl(end)
      }
    }
    // A row cut off by the edge comes fully into view.
    const now = focused(), edge = now && scrollArea(lastFrame, now)
    if (edge) {
      const low = now.rect[1] + now.rect[3] >= edge[1] + edge[3] - 1, high = now.rect[1] <= edge[1] + 1
      if (low !== high) scrolled = areaScroll(edge, (low ? -0.3 : 0.3) * edge[3]) || scrolled
      else if (!scrolled) return
    }
    if (scrolled) send(ev.move, 0, lastPoint[0], lastPoint[1])
  }
  const sendKey = (mods, code) => { if (code === 9) sendTab(mods); else send(ev.key, mods, code) }

  // Dearly patch: Blood's own ring is white, made for dark surfaces. Draw an ink one when a key
  // (not a click) moved focus to a control, or opened the dialog that did.
  let ringId = 0n
  const ringEl = document.createElement('div')
  ringEl.id = 'focus-ring'
  ringEl.hidden = true
  surface.appendChild(ringEl)
  cleanups.push(() => ringEl.remove())
  function drawRing(frame, type, focusBefore) {
    if (type === ev.down || !frame.focus) ringId = 0n
    else if ((type === ev.key || type === ev.access) && frame.focus !== focusBefore) ringId = lastInputWasPointer ? 0n : frame.focus
    const c = ringId && ringId === frame.focus ? frame.controls.find(c => c.id === ringId) : null
    ringEl.hidden = !c
    if (!c) return
    const [x, y, w, h] = c.rect
    ringEl.style.cssText = `left:${x - 4}px;top:${y - 4}px;width:${w + 8}px;height:${h + 8}px`
  }

  // Dearly patch: solve.blood marks the current Across and Down rows with surface slots 1 and 2.
  // After a key or a click, bring each back into its list's viewport.
  function followClue() {
    for (const slot of [1, 2]) {
      const frame = lastFrame
      const mark = frame?.surfaces?.find(s => s.slotId === slot && (s.overlay || !frame.modal))
      if (!mark) continue
      const [, y, , h] = mark.rect, [cx, cy, cw, ch] = mark.clip
      if (ch < 80 || (y >= cy + 4 && y + h <= cy + ch - 12)) continue
      const dy = cy + Math.max((ch - h) * 0.3, 8) - y
      dispatchScroll([Math.round((cx + cw / 2) * 16), Math.round((cy + ch / 2) * 16)], 0, clampI32(dy * 16))
      send(ev.move, 0, lastPoint[0], lastPoint[1])
    }
  }

  function resize() {
    if (tornDown || ui.dead) return
    const nextW = posFinite(surface.clientWidth)
    const nextH = fixedHeight || posFinite(surface.clientHeight)
    const rawDpr = typeof devicePixelRatio === 'number' ? posFinite(devicePixelRatio) : 0
    const nextS = Math.min(rawDpr || 1, 3)
    if (!nextW || !nextH || (nextW === width && nextH === height && nextS === scale)) return
    width = nextW
    height = nextH
    scale = nextS
    for (const canvas of surface.querySelectorAll('canvas')) {
      canvas.width = Math.round(width * scale)
      canvas.height = Math.round(height * scale)
    }
    const booted = lastFrame !== null
    send(ev.resize, 0, Math.round(width * 16), Math.round(height * 16))
    // Dearly patch: a resize only stretches the old tree. This hotkey (Msg.Resized) lays it out again.
    if (booted) send(ev.hotkey, 0, 98, 0)
  }

  function readPoint(e) {
    const box = surface.getBoundingClientRect()
    const bw = posFinite(box?.width)
    const bh = posFinite(box?.height)
    if (!bw || !bh) return null
    const x = Math.round(16 * (e.clientX - box.left) * width / bw)
    const y = Math.round(16 * (e.clientY - box.top) * height / bh)
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null
    lastPoint = e.pointerType === 'touch' ? [-16, -16] : [x, y]
    return [x, y]
  }

  function point(type, e) {
    const pt = readPoint(e)
    if (!pt) return false
    send(type, 0, pt[0], pt[1])
    return true
  }

  try {
    const hasTabIndex = (typeof surface.getAttribute === 'function'
      ? surface.getAttribute('tabindex')
      : surface.attrs?.tabindex) != null
    const addAttrOnce = (node, name, val) => {
      const had = (typeof node.getAttribute === 'function' ? node.getAttribute(name) : node.attrs?.[name]) != null
      if (!had && typeof node.setAttribute === 'function') {
        node.setAttribute(name, val)
        cleanups.push(() => node.removeAttribute?.(name))
      }
    }
    if (!hasTabIndex && typeof surface.setAttribute === 'function') {
      surface.setAttribute('tabindex', '-1')
      cleanups.push(() => surface.removeAttribute?.('tabindex'))
    }
    addAttrOnce(back, 'aria-hidden', 'true')
    addAttrOnce(labelsEl, 'aria-hidden', 'true')
    for (const c of [access, accessOverlay]) {
      addAttrOnce(c, 'translate', 'no')
      if (c.classList && !c.classList.contains('notranslate')) {
        c.classList.add('notranslate')
        cleanups.push(() => c.classList.remove('notranslate'))
      }
    }
    const sendFromMirror = (type, mods, a, b) => {
      if (type === ev.key && a) sendKey(mods, a)
      else send(type, mods, a, b)
    }
    sync = semantics(access, accessOverlay, sendFromMirror, (id, op, anchor, caret, text, basis) => {
      if (tornDown || ui.dead) return false
      lastFrame = null
      lastInterleaved = false
      try {
        const ok = ui.edit(performance.now(), id, op, anchor, caret, text, basis)
        send()
        return ok
      } catch (err) {
        failRuntime(err)
        return false
      }
    }, () => lastInputWasPointer, announcer.announce)
    setText('status', `Blood / Wasm / ${kind}`)
    setText('renderer', kind === 'WebGPU' ? 'WebGPU uses the shared WGSL shader' : 'Canvas 2D draws the shapes here')
    // Dearly patch: a finger drags the list under it, with a short glide after release.
    // Blood's web wire only has wheel scrolling, so the drag is sent as EV_SCROLL.
    let drag = null, glide = 0
    const stopGlide = () => { if (glide) { cancelAnimationFrame(glide); glide = 0 } }
    cleanups.push(stopGlide)
    const controlAt = pt => {
      const x = pt[0] / 16, y = pt[1] / 16
      return lastFrame?.controls.findLast(c => x >= c.rect[0] && y >= c.rect[1] && x < c.rect[0] + c.rect[2] && y < c.rect[1] + c.rect[3]) ?? null
    }
    // Holding the on-screen Delete: one letter at once, then a steady repeat after 400 ms.
    let hold = null
    const stopHold = () => {
      if (!hold) return false
      clearTimeout(hold.timer)
      hold = null
      return true
    }
    cleanups.push(stopHold)
    const startHold = key => {
      const mine = hold = { timer: 0 }
      const erase = wait => {
        send(ev.access, press, Number(key.id & 0xffffffffn), Number(key.id >> 32n))
        if (hold !== mine) return
        mine.timer = setTimeout(() => {
          if (hold === mine && lastFrame?.controls.some(c => c.id === key.id)) erase(60)
        }, wait)
      }
      erase(400)
    }
    // A finger becomes a scroll only once something under it really scrolls. Until then a wobbly
    // tap is still a tap.
    const dragScroll = e => {
      if (e.pointerType !== 'touch' || !drag || e.pointerId !== drag.id) return false
      const dy = e.clientY - drag.y, dt = Math.max(e.timeStamp - drag.t, 1)
      const far = Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0)
      if (!drag.on) {
        if (hold || Math.abs(dy) < (drag.key ? 24 : 10)) {
          if (drag.key || hold || far < 24) return true
          drag.on = true
          send(ev.cancel)
          return true
        }
        const moved = scrollMoved(drag.at, clampI32(dy * 16))
        if (moved || (!drag.key && far >= 24)) {
          drag.on = true
          send(ev.cancel)
        }
      } else if (dy) scrollMoved(drag.at, clampI32(dy * 16))
      drag.v = drag.v * 0.4 + dy / dt * 0.6
      drag.y = e.clientY
      drag.t = e.timeStamp
      return true
    }
    const endDrag = e => {
      const d = drag
      drag = null
      if (!d?.on) return false
      releasePointer()
      const settle = () => send(ev.move, 0, -16, -16)
      if (e.timeStamp - d.t > 80 || Math.abs(d.v) < 0.15) { settle(); return true }
      let v = Math.max(-3.5, Math.min(3.5, d.v)), last = performance.now()
      const step = now => {
        glide = 0
        const dt = Math.min(now - last, 40)
        last = now
        const sy = clampI32(v * dt * 16)
        const stuck = sy !== 0 && !scrollMoved(d.at, sy)
        v *= Math.exp(-dt / 325)
        if (stuck || Math.abs(v) < 0.03) settle()
        else glide = requestAnimationFrame(step)
      }
      glide = requestAnimationFrame(step)
      return true
    }
    // Lifts the held finger where it landed, so its key or button counts.
    const commitPress = () => {
      const at = drag.at, held = stopHold()
      drag = null
      releasePointer()
      if (held) send(ev.cancel)
      else send(ev.up, 0, at[0], at[1])
    }
    const onPointerUp = e => {
      if (pointer === null || pointer !== e.pointerId) return
      if (drag && !drag.on) {
        const pt = readPoint(e), r = drag.rect, slop = 12
        const near = pt && r && pt[0] / 16 >= r[0] - slop && pt[0] / 16 <= r[0] + r[2] + slop
          && pt[1] / 16 >= r[1] - slop && pt[1] / 16 <= r[1] + r[3] + slop
        if (near || hold) { commitPress(); return }
      }
      const held = stopHold()
      if (endDrag(e)) return
      releasePointer()
      if (held || !point(ev.up, e)) send(ev.cancel)
    }
    const onPointerCancel = e => {
      if (pointer === null || e.pointerId !== pointer) return
      drag = null
      stopHold()
      releasePointer()
      send(ev.cancel)
    }
    listen(surface, 'pointerdown', e => {
      if (tornDown) return
      lastInputWasPointer = true
      access.classList.add('pointer-focus')
      accessOverlay.classList.add('pointer-focus')
      const touch = e.pointerType === 'touch'
      if (e.button !== 0 || (!touch && !e.isPrimary)) return
      if (pointer !== null) {
        // Two thumbs overlap when typing fast: the first key counts as soon as the second lands.
        // Two fingers anywhere else are a pinch, which presses nothing.
        if (!touch || !drag || drag.on) return
        const second = readPoint(e)
        if (!second || !(drag.key || isTypeKey(controlAt(second)))) {
          drag = null
          stopHold()
          releasePointer()
          send(ev.cancel)
          return
        }
        commitPress()
        if (tornDown || ui.dead) return
      }
      if (isInputElement(e.target)) {
        if (point(ev.down, e)) send(ev.cancel)
        return
      }
      e.preventDefault()
      const pt = readPoint(e)
      if (!pt) return
      let captured = false
      if (typeof surface.setPointerCapture === 'function') {
        try {
          surface.setPointerCapture(e.pointerId)
          captured = true
        } catch {}
      }
      pointer = e.pointerId
      pointerCaptured = captured
      stopGlide()
      const target = controlAt(pt)
      drag = touch ? {
        id: e.pointerId, x0: e.clientX, y0: e.clientY, y: e.clientY, t: e.timeStamp, v: 0, on: false,
        at: pt, rect: target?.rect ?? null, key: isTypeKey(target),
      } : null
      if (!captured) {
        const capture = { capture: true }
        window.addEventListener('pointerup', onPointerUp, capture)
        window.addEventListener('pointercancel', onPointerCancel, capture)
        detachWindowPointer = () => {
          window.removeEventListener('pointerup', onPointerUp, capture)
          window.removeEventListener('pointercancel', onPointerCancel, capture)
        }
      }
      const frame = send(ev.down, 0, pt[0], pt[1])
      if (target?.name === 'Delete' && isTypeKey(target)) startHold(target)
      if (frame && !tornDown && !access.contains(e.target) && !accessOverlay.contains(e.target)
          && (!frame.focus || (!access.contains(document.activeElement) && !accessOverlay.contains(document.activeElement)))
          && document.activeElement !== surface) {
        surface.focus?.({ preventScroll: true })
      }
    })
    listen(surface, 'pointermove', e => {
      if (isInputElement(e.target)) return
      if (dragScroll(e)) return
      if (pointer === null ? e.isPrimary && e.pointerType !== 'touch' : e.pointerId === pointer) point(ev.move, e)
    })
    listen(surface, 'pointerup', onPointerUp)
    listen(surface, 'pointerleave', () => { if (pointer === null) send(ev.move, 0, -16, -16) })
    listen(surface, 'lostpointercapture', onPointerCancel)
    listen(surface, 'pointercancel', onPointerCancel)
    listen(surface, 'wheel', e => {
      if (tornDown || ui.dead || e.defaultPrevented || e.ctrlKey || e.metaKey) return
      if (!Number.isFinite(e.deltaX) || !Number.isFinite(e.deltaY)) return
      const mult = e.deltaMode === 1 ? 24 : e.deltaMode === 2 ? (height || 600) : 1
      // EV_SCROLL uses content-motion sign (+a content right, +b content down); DOM wheel is viewport-offset.
      const dx = -e.deltaX * mult
      const dy = -e.deltaY * mult
      if (!Number.isFinite(dx) || !Number.isFinite(dy)) return
      const sx = clampI32(dx * 16)
      const sy = clampI32(dy * 16)
      if ((dx === 0 && dy === 0) || (sx === 0 && sy === 0)) return
      if (dispatchScroll(readPoint(e), sx, sy)) e.preventDefault()
    }, { passive: false })
    const isRootTarget = node => !node || node === window || node === document
      || (document.body != null && node === document.body)
      || (document.documentElement != null && node === document.documentElement)
    const inSurface = node => !!node && (surface.contains(node) || access.contains(node) || accessOverlay.contains(node))
    listen(window, 'keydown', e => {
      if (tornDown || ui.dead) return
      const noMod = !e.metaKey && !e.ctrlKey && !e.altKey
      let needKeyModeSync = false
      if (noMod && !e.isComposing && !e.defaultPrevented && (e.key === 'Tab' || (!isTextTarget(e.target) && isNavKey(e.key)))) {
        needKeyModeSync = lastInputWasPointer
        lastInputWasPointer = false
        access.classList.remove('pointer-focus')
        accessOverlay.classList.remove('pointer-focus')
      }
      const syncKeyMode = () => {
        if (needKeyModeSync && !tornDown && !ui.dead) {
          needKeyModeSync = false
          send(ev.key, 0, 0)
        }
      }
      if (e.defaultPrevented || !noMod || e.isComposing) return
      if (isTextTarget(e.target)) { syncKeyMode(); return }
      if (e.key === 'PageDown' || e.key === 'PageUp') {
        syncKeyMode()
        if (e.shiftKey) return
        const active = document.activeElement
        if (active && !isRootTarget(active) && !inSurface(active)) return
        if (!inSurface(e.target) && !(captureScroll && isRootTarget(e.target))) return
        // PageDown scrolls the viewport down -> negative EV_SCROLL content-motion delta.
        const delta = (e.key === 'PageDown' ? -1 : 1) * Math.round((height || 600) * 0.85)
        const sy = clampI32(delta * 16)
        if (sy === 0) return
        if (dispatchScroll([Math.round(width * 8), Math.round(height * 8)], 0, sy)) {
          e.preventDefault()
        }
        return
      }
      if (access.contains(e.target) || accessOverlay.contains(e.target)) { syncKeyMode(); return }
      const active = document.activeElement
      const targetIn = inSurface(e.target)
      const activeIn = inSurface(active)
      const ownsKeys = (targetIn || (captureScroll && isRootTarget(e.target)))
        && (!active || activeIn || (captureScroll && isRootTarget(active)))
        && (targetIn || !isInteractiveOutside(e.target))
        && (!active || activeIn || !isInteractiveOutside(active))
      if (!ownsKeys) { syncKeyMode(); return }
      // Dearly patch: send arrows, Tab, Enter, Space, Backspace and Delete as well as
      // printable keys. Blood's Scene decides whether a key is a shortcut or focus movement.
      const code = keyCode(e.key)
      if (code) {
        e.preventDefault()
        if (!e.repeat || repeats(e.key)) sendKey(keyMods(e), code)
        else syncKeyMode()
      } else {
        syncKeyMode()
      }
    })
    const dropPress = () => {
      drag = null
      stopHold()
      releasePointer()
      send(ev.cancel)
    }
    listen(window, 'blur', dropPress)
    // Dearly patch: takes in what another tab saved, keeping this tab's own screen and puzzle.
    const adopt = () => {
      if (tornDown || ui.dead || keepStored) return
      persistNow()
      try {
        const stored = localStorage.getItem(storageKey)
        if (!stored || stored === seen) return
        const mine = ui.saveState()
        // A write that failed leaves this tab ahead of storage. Keep what it has.
        if (!mine || encodeSave(mine) !== synced) return
        // This tab's screen and puzzle stay. A version 3 save leaves this tab's sudoku alone.
        const incoming = mergeSave(mine, mine, decodeSave(stored))?.out
        if (!incoming) return
        if (sameBytes(incoming, mine, SAVE_HEADER, mine.length)) { seen = stored; return }
        const covered = !!lastFrame?.modal
        if (!ui.loadState(incoming)) return
        seen = stored
        synced = snapshot()
        // Loading stops the clock and closes dialogs. A side window or a paused one stays paused,
        // so two clocks never run against each other. A dialog still on screen ignores all but
        // hotkey 98, so lay the page out first.
        send(ev.hotkey, 0, 98, 0)
        send(ev.hotkey, 0, 99, 0)
        if (covered || !document.hasFocus()) send(ev.hotkey, 0, 97, 0)
        send(ev.hotkey, 0, 98, 0)
        followClue()
      } catch (err) {
        if (ui.dead) failRuntime(err)
        else console.warn('Could not read the newer save:', err)
      }
    }
    // Dearly patch: a page left open overnight moves on to the new day when it is looked at again.
    const refreshDay = () => {
      if (tornDown || ui.dead) return
      const next = today()
      if (next.dayKey === day.dayKey && next.hour === day.hour) return
      day = next
      // Lines kept from yesterday may be scrolled out of view now.
      home = {}
      askedHome = false
      try {
        if (ui.setToday(day.dayKey, day.hour)) send(ev.hotkey, 0, 98, 0)
      } catch (err) {
        failRuntime(err)
      }
    }
    const comeBack = () => {
      if (document.hidden) return
      // The new day first: only today's sudoku can be loaded from the newer save.
      refreshDay()
      adopt()
    }
    listen(window, 'focus', comeBack)
    listen(window, 'pageshow', comeBack)
    listen(window, 'online', comeBack)
    // A focused or hidden tab catches up when it is next looked at. Saving merges meanwhile.
    listen(window, 'storage', e => {
      if (e.key === storageKey && e.newValue && !document.hidden && !document.hasFocus()) { refreshDay(); adopt() }
    })
    listen(reduceQuery, 'change', () => {
      if (tornDown || ui.dead) return
      try {
        if (ui.setReduced(reduceQuery.matches)) send(ev.hotkey, 0, 98, 0)
      } catch (err) {
        failRuntime(err)
      }
    })
    // Dearly patch: a hidden tab pauses the clock (Msg.AutoPause) and saves. A phone may never
    // come back to this page, or send `pagehide`.
    listen(document, 'visibilitychange', () => {
      if (tornDown || ui.dead) return
      if (!document.hidden) { comeBack(); return }
      stopGlide()
      dropPress()
      send(ev.hotkey, 0, 97, 0)
      persistNow()
    })
    observer = new ResizeObserver(resize)
    observer.observe(surface)
    listen(window, 'resize', resize)
    listen(window, 'orientationchange', resize)
    listen(window, 'pagehide', e => {
      persistNow()
      if (e.persisted) return
      teardown()
    })
    listen(el('back-toggle'), 'change', e => {
      showShapes = !!e.target.checked
      applyShapesVis()
      repaintIfInterleaved()
    })
    listen(el('labels-toggle'), 'change', e => {
      showLabels = !!e.target.checked
      applyLabelsVis()
      repaintIfInterleaved()
    })
    showShapes = el('back-toggle')?.checked !== false
    showLabels = el('labels-toggle')?.checked !== false
    listen(el('inspect'), 'change', e => {
      access.classList.toggle('inspect', e.target.checked)
      accessOverlay.classList.toggle('inspect', e.target.checked)
    })
    teardown.announce = announcer.announce
    if (!showShapes) applyShapesVis()
    if (!showLabels) applyLabelsVis()
    resize()
    // Dearly patch: one boot hotkey lets Blood restart a saved puzzle timer after reload.
    send(ev.hotkey, 0, 99, 0)
    followClue()
    // Dearly patch: own the keyboard from the start, so the first Tab moves real focus.
    if (!tornDown && document.activeElement === document.body) surface.focus({ preventScroll: true })
    if (fontsLate) opts.fontsReady.then(() => { if (lastFrame && !tornDown && !ui.dead) send(ev.hotkey, 0, 98, 0) }, () => {})
    booting = false
    if (failure || tornDown || ui.dead || !lastFrame) {
      const err = failure ?? Error('Dearly stopped while starting')
      teardown()
      if (retryWithoutSave(storageKey, badKey, restored)) {
        console.error(err)
        location.reload()
        return new Promise(() => {})
      }
      throw err
    }
    try { sessionStorage.removeItem(RETRY_KEY) } catch {}
    return teardown
  } catch (err) {
    teardown()
    throw err
  }
}

// Dearly patch: a save that stops the page from starting is set aside, once, so it cannot lock the
// puzzles forever. If starting without it fails too, it was not the cause and goes back.
const RETRY_KEY = 'dearly.recover'
function retryWithoutSave(key, badKey, save) {
  try {
    if (sessionStorage.getItem(RETRY_KEY)) {
      const bad = localStorage.getItem(badKey)
      if (bad && !localStorage.getItem(key)) localStorage.setItem(key, bad)
      sessionStorage.removeItem(RETRY_KEY)
      return false
    }
    if (!save) return false
    sessionStorage.setItem(RETRY_KEY, '1')
    localStorage.setItem(badKey, save)
    localStorage.removeItem(key)
    return true
  } catch {
    return false
  }
}

// Dearly patch: every failure ends in a visible panel with a way to try again.
function fail(err, started = false) {
  setText('status', 'Preview unavailable')
  const panel = el('fatal')
  if (!panel) return
  if (started) {
    setText('fatal-title', 'Something went wrong.')
    setText('fatal-text', 'Try again to reload the page.')
  }
  panel.hidden = false
  const app = el('app')
  if (app) app.inert = true
  el('fatal-retry')?.focus()
}

// Dearly patch: resolves true after the first paint, or false if the page could not start.
export const booted = typeof document !== 'undefined' && document.getElementById('surface')
  ? start({ fontsReady: globalThis.__dearlyFontsReady }).then(() => true, err => { fail(err); console.error(err); return false })
  : Promise.resolve(false)

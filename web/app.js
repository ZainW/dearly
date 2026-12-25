// Dearly's only page script: start Blood's web host while the local fonts load, then lift the cover.
const faces = [
  '500 24px Fraunces',
  '600 24px Fraunces',
  '700 24px Fraunces',
  'italic 500 24px Fraunces',
  '400 16px "Instrument Sans"',
  '500 16px "Instrument Sans"',
  '600 16px "Instrument Sans"',
  '700 16px "Instrument Sans"',
]
// The host holds its first paint until this settles, so set it before importing the host.
window.__dearlyFontsReady = Promise.allSettled(faces.map(face => document.fonts.load(face)))

const loading = document.getElementById('loading')
const fatal = document.getElementById('fatal')
document.getElementById('fatal-retry').addEventListener('click', () => location.reload())
// A slow start says so. The cover stays until the page has really opened or failed.
const slow = setTimeout(() => {
  loading.removeAttribute('aria-hidden')
  loading.setAttribute('role', 'status')
  // Changed a moment later, so a screen reader is already watching the region.
  setTimeout(() => { loading.querySelector('p').textContent = 'Still loading…' }, 100)
}, 12000)
let opened = false
try {
  opened = await import('./host.js').then(host => host.booted)
} catch (err) {
  console.error(err)
}
clearTimeout(slow)
if (opened) {
  loading.classList.add('hidden')
  setTimeout(() => loading.remove(), 420)
} else {
  loading.remove()
  fatal.hidden = false
  document.getElementById('fatal-retry').focus()
}

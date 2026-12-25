#!/usr/bin/env bun
// Static server for Dearly's built dist/: gzip, application/wasm, no-cache with ETag revalidation.
// Usage: bun scripts/serve.js [port] [root]
import { readFile, stat } from 'node:fs/promises'
import { extname, join, resolve, sep } from 'node:path'

const port = Number(process.argv[2] || 4173)
const root = resolve(process.argv[3] || join(import.meta.dir, '..', 'dist'))

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.wgsl': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
}
const COMPRESSIBLE = new Set(['.html', '.css', '.js', '.json', '.wasm', '.wgsl', '.svg', '.txt', '.webmanifest'])
const gzipCache = new Map()

async function gzipped(path, info) {
  const key = `${path}:${info.mtimeMs}:${info.size}`
  const hit = gzipCache.get(key)
  if (hit) return hit
  const raw = await readFile(path)
  const packed = Bun.gzipSync(new Uint8Array(raw), { level: 6 })
  if (gzipCache.size > 64) gzipCache.clear()
  gzipCache.set(key, packed)
  return packed
}

async function resolveFile(pathname) {
  let rel
  try {
    rel = decodeURIComponent(pathname)
  } catch {
    return null
  }
  const target = resolve(root, `.${rel === '/' ? '/index.html' : rel}`)
  if (target !== root && !target.startsWith(root + sep)) return null
  try {
    let info = await stat(target)
    let path = target
    if (info.isDirectory()) {
      path = join(target, 'index.html')
      info = await stat(path)
    }
    return info.isFile() ? { path, info } : null
  } catch {
    return null
  }
}

function notFound(head) {
  const body = 'Not found\n'
  return new Response(head ? null : body, {
    status: 404,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': String(body.length) },
  })
}

// Weak, because the gzip and plain bodies of a file share it.
const etagOf = info => `W/"${info.size.toString(16)}-${Math.trunc(info.mtimeMs).toString(16)}"`
const matches = (header, etag) => !!header && header.split(',')
  .some(t => t.trim() === '*' || t.trim().replace(/^W\//, '') === etag.slice(2))

const server = Bun.serve({
  port,
  hostname: '0.0.0.0',
  async fetch(req) {
    const head = req.method === 'HEAD'
    if (req.method !== 'GET' && !head) return new Response('Method not allowed\n', { status: 405 })
    const pathname = new URL(req.url).pathname
    const found = await resolveFile(pathname)
    if (!found) return notFound(head)
    const { path, info } = found
    const ext = extname(path).toLowerCase()
    const type = MIME[ext] || 'application/octet-stream'
    const acceptsGzip = (req.headers.get('accept-encoding') || '').includes('gzip')
    const useGzip = acceptsGzip && COMPRESSIBLE.has(ext) && info.size >= 512
    const headers = {
      'Content-Type': type,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      ETag: etagOf(info),
    }
    if (COMPRESSIBLE.has(ext)) headers.Vary = 'Accept-Encoding'
    if (matches(req.headers.get('if-none-match'), headers.ETag)) {
      delete headers['Content-Type']
      return new Response(null, { status: 304, headers })
    }
    if (useGzip) {
      const body = await gzipped(path, info)
      headers['Content-Encoding'] = 'gzip'
      headers['Content-Length'] = String(body.length)
      return new Response(head ? null : body, { headers })
    }
    const body = await readFile(path)
    headers['Content-Length'] = String(body.length)
    return new Response(head ? null : body, { headers })
  },
})

console.log(`Dearly is at http://artemis-1.taile6a2ff.ts.net:${server.port}/ (and http://127.0.0.1:${server.port}/)`)

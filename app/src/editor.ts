import { timingSafeEqual, createHash } from 'crypto'
import { readFileSync } from 'fs'
import { createServer, IncomingMessage } from 'http'
import path from 'path'
import { getAllAlbums } from '@immich/sdk'
import { ConfigStore, connection } from './config'
import { record } from './rules'
import { sharedYearlyAlbums } from './shared-series'
import { allPeople, inspect } from './inspect'
import { StatusStore } from './status'

async function body (req: IncomingMessage) {
  if (req.headers['content-type'] !== 'application/json' || req.headers['x-config-editor'] !== '1') {
    throw new Error('Expected a JSON request from the editor')
  }
  const chunks: Buffer[] = []
  let length = 0
  for await (const chunk of req) {
    length += chunk.length
    if (length > 1024 * 1024) throw new Error('Request exceeds 1 MiB')
    chunks.push(chunk)
  }
  let input: unknown
  try { input = JSON.parse(Buffer.concat(chunks).toString()) } catch { throw new Error('Invalid JSON') }
  if (!record(input)) throw new Error('Expected an object')
  return input
}

async function catalog (options: ReturnType<typeof connection>) {
  const [owned, shared] = await Promise.all([
    getAllAlbums({ isOwned: true }, options), getAllAlbums({ isOwned: false }, options)
  ])
  const albums = [...owned, ...shared]
  const people = await allPeople(options)
  const series = new Map<string, { ownerId: string; ownerName: string; template: string; example: string }>()
  for (const { ownerId, ownerName, template, name } of sharedYearlyAlbums(shared)) {
    series.set(JSON.stringify([ownerId, template]), { ownerId, ownerName, template, example: name })
  }
  return { albums: albums.map(a => ({ id: a.id, name: a.albumName })), people, sharedSeries: [...series.values()] }
}

export function editor (store: ConfigStore, password: string, saved: () => void, run: () => boolean, status: StatusStore) {
  const hash = (text: string) => createHash('sha256').update(text).digest()
  const auth = hash('Basic ' + Buffer.from('admin:' + password).toString('base64'))
  const assets = new Map([
    ['/', ['text/html', 'index.html']], ['/editor.js', ['text/javascript', 'editor.js']], ['/style.css', ['text/css', 'style.css']]
  ].map(([route, [type, file]]) => [route, { type, body: readFileSync(path.join(__dirname, '../public', file)) }] as const))
  return createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
    if (!timingSafeEqual(auth, hash(req.headers.authorization ?? ''))) {
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Album configuration", charset="UTF-8"' }).end('Admin password required')
      return
    }
    const route = req.url ?? '/'
    const asset = assets.get(route)
    if (req.method === 'GET' && asset) {
      res.writeHead(200, { 'Content-Type': asset.type + '; charset=utf-8' }).end(asset.body)
      return
    }
    res.setHeader('Content-Type', 'application/json')
    try {
      if (req.method === 'GET' && route === '/api/config') {
        res.end(JSON.stringify(store.summary()))
      } else if (req.method === 'POST' && route === '/api/catalog') {
        const { server, key } = store.credentials(await body(req))
        try {
          res.end(JSON.stringify(await catalog(connection(server, key))))
        } catch (e) {
          const status = record(e) && typeof e.status === 'number' ? ` (HTTP ${e.status})` : ''
          res.writeHead(502).end(JSON.stringify({ error: `Cannot load albums and people from Immich${status}. Check the URL, API key and permissions.` }))
        }
      } else if (req.method === 'GET' && route === '/api/status') {
        res.end(JSON.stringify(status.view(store.current)))
      } else if (req.method === 'POST' && route === '/api/inspect') {
        const input = await body(req)
        const { server, key } = store.credentials(input)
        try {
          res.end(JSON.stringify(await inspect(connection(server, key), input.personLinks)))
        } catch (e) {
          const code = record(e) && typeof e.status === 'number' ? ` (HTTP ${e.status})` : ''
          res.writeHead(502).end(JSON.stringify({ error: `Cannot check the rules against Immich${code}. Check the URL, API key and permissions.` }))
        }
      } else if (req.method === 'POST' && route === '/api/account') {
        const index = store.saveAccount(await body(req))
        saved()
        res.end(JSON.stringify({ index, config: store.summary() }))
      } else if (req.method === 'POST' && route === '/api/run') {
        await body(req)
        if (!store.current) throw new Error('Save an account before syncing')
        res.end(JSON.stringify({ started: run() }))
      } else {
        res.writeHead(404).end(JSON.stringify({ error: 'Not found' }))
      }
    } catch (e) {
      if (record(e) && typeof e.code === 'string') {
        console.error('Configuration operation failed:', e.code)
        res.writeHead(500).end(JSON.stringify({ error: 'Could not save configuration. Check that the data directory is writable.' }))
      } else {
        res.writeHead(400).end(JSON.stringify({ error: e instanceof Error ? e.message : 'Invalid request' }))
      }
    }
  })
}

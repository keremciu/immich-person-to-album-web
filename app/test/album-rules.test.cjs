const test = require('node:test')
const assert = require('node:assert/strict')
const { mkdtempSync, statSync, unlinkSync, rmdirSync } = require('node:fs')
const { tmpdir } = require('node:os')
const path = require('node:path')
const { normaliseRule, years } = require('../dist/rules')
const { ConfigStore, connection } = require('../dist/config')
const { PersonToAlbum } = require('../dist/function')
const { editor } = require('../dist/editor')

test('capture windows split precisely at new year, with inclusive days and exclusive timestamp ends', () => {
  const config = { personId: 'p', yearlyAlbumName: 'Family {year}', dateFrom: '2023-12-31T23:59:59Z', dateTo: '2024-02-29' }
  assert.deepEqual([...years(normaliseRule(config))], [
    { name: 'Family 2023', takenAt: { gte: '2023-12-31T23:59:59.000Z', lt: '2024-01-01T00:00:00.000Z' } },
    { name: 'Family 2024', takenAt: { gte: '2024-01-01T00:00:00.000Z', lt: '2024-03-01T00:00:00.000Z' } }
  ])
  assert.equal([...years(normaliseRule({ ...config, dateTo: '2024-01-01T00:00:00Z' }))].length, 1)
  assert.equal([...years(normaliseRule({ ...config, dateTo: undefined }), new Date('2025-01-01'))].at(-1).name, 'Family 2025')
  for (const change of [{ dateTo: '2023-02-29' }, { dateTo: '2020-12-31' }, { dateFrom: undefined }, { albumId: 'a' }, { yearlyAlbumName: 'Family' }]) {
    assert.throws(() => normaliseRule({ ...config, ...change }))
  }
  assert.equal(normaliseRule({ albumId: 'a', personId: 'p' }).takenAt, undefined)
})

test('yearly sync reuses, creates only after all filters, and stays idempotent', async t => {
  const albums = [{ id: 'existing', albumName: 'Family 2021' }]
  const contents = new Map([['existing', new Set()]])
  const photos = [
    { id: 'a', taken: '2021-12-31T23:59:59.999Z', people: [{ id: 'p' }] },
    { id: 'b', taken: '2022-01-01T00:00:00.000Z', people: [{ id: 'p' }] },
    { id: 'c', taken: '2023-05-01T00:00:00.000Z', people: [{ id: 'p' }, { id: 'other' }] }
  ]
  const mutations = []
  t.mock.method(global, 'fetch', async (url, opts) => {
    assert.equal(new Headers(opts.headers).get('x-api-key'), 'test-key')
    const { pathname, searchParams } = new URL(url)
    if (pathname === '/api/albums' && !opts.body) {
      assert.equal(searchParams.get('isOwned'), 'true')
      return Response.json(albums)
    }
    const body = JSON.parse(opts.body)
    if (pathname === '/api/search/metadata') {
      const { takenAt, albumIds, personIds } = body.filter
      assert.deepEqual(personIds, { any: ['p'] })
      assert.equal(body.withPeople, true)
      const items = photos.filter(x => x.taken >= takenAt.gte && x.taken < takenAt.lt && !contents.get(albumIds?.none[0])?.has(x.id))
      return Response.json({ assets: { items, nextCursor: null } })
    }
    mutations.push([pathname, body])
    if (pathname === '/api/albums') {
      const album = { id: 'new', ...body }
      contents.set('new', new Set())
      albums.push(album)
      return Response.json(album)
    }
    for (const id of body.ids) contents.get(pathname.split('/')[3]).add(id)
    return Response.json(body.ids.map(id => ({ id, success: true })))
  })
  const sync = new PersonToAlbum(connection('http://immich.test', 'test-key'))
  const rule = { personIds: ['p'], yearlyAlbumName: 'Family {year}', noOtherPeople: true, dateFrom: '2020-01-01', dateTo: '2023-12-31' }
  await sync.sync([rule])
  await sync.sync([rule])
  assert.deepEqual(mutations, [
    ['/api/albums/existing/assets', { ids: ['a'] }],
    ['/api/albums', { albumName: 'Family 2022' }],
    ['/api/albums/new/assets', { ids: ['b'] }]
  ])
})

test('ambiguous generated names never create an album or prune with an incomplete rule set', async t => {
  const calls = []
  t.mock.method(global, 'fetch', async (url, opts) => {
    const path = new URL(url).pathname
    calls.push(path)
    if (path === '/api/albums') return Response.json([{ id: 'a', albumName: 'Family 2024' }, { id: 'b', albumName: 'Family 2024' }])
    return Response.json({ assets: { items: [] } })
  })
  await new PersonToAlbum(connection('http://immich.test', 'test-key')).sync([
    { personId: 'p', yearlyAlbumName: 'Family {year}', dateFrom: '2024-01-01', dateTo: '2024-12-31' },
    { personId: 'p', albumId: 'a', removeUnmatched: true }
  ])
  assert.deepEqual(calls, ['/api/albums', '/api/search/metadata'])
})

function sharedAlbum (id, name, owner, role = 'editor') {
  return { id, albumName: name, albumUsers: [
    { role: 'owner', user: { id: owner, name: owner } }, { role, user: { id: 'me' } },
    { role: 'editor', user: { id: 'another-editor' } }
  ] }
}

test('one shared rule follows newly editable years for the selected owner without ever creating an album', async t => {
  let albums = [
    sharedAlbum('a', 'Family 2024', 'owner'), sharedAlbum('view', 'Family 2025', 'owner', 'viewer'),
    sharedAlbum('other', 'Family 2024', 'different-owner'), sharedAlbum('extra', 'Family 2024 trip', 'owner'),
    sharedAlbum('outside', 'Family 2023', 'owner')
  ]
  const calls = []
  t.mock.method(global, 'fetch', async (url, opts) => {
    const path = new URL(url).pathname
    if (path === '/api/albums' && !opts.body) {
      calls.push(new URL(url).search)
      return Response.json(albums)
    }
    const body = JSON.parse(opts.body)
    if (path === '/api/search/metadata') {
      calls.push(body.filter)
      return Response.json({ assets: { items: [{ id: 'photo' }] } })
    }
    calls.push(`${opts.method} ${path}`)
    return Response.json([{ id: 'photo', success: true }])
  })
  const rule = { personId: 'p', sharedSeries: { ownerId: 'owner', template: 'Family {year}' }, dateFrom: '2024-06-01', dateTo: '2025-11-30' }
  const sync = new PersonToAlbum(connection('http://immich.test', 'test-key'))
  await sync.sync([rule])
  // The original seed disappears and a different year is shared before the next run.
  albums = [sharedAlbum('b', 'Family 2025', 'owner'), sharedAlbum('other', 'Family 2024', 'different-owner')]
  await sync.sync([rule])
  assert.deepEqual(calls, [
    '?isOwned=false',
    { personIds: { any: ['p'] }, albumIds: { none: ['a'] }, takenAt: { gte: '2024-06-01T00:00:00.000Z', lt: '2025-01-01T00:00:00.000Z' } },
    'PUT /api/albums/a/assets', '?isOwned=false',
    { personIds: { any: ['p'] }, albumIds: { none: ['b'] }, takenAt: { gte: '2025-01-01T00:00:00.000Z', lt: '2025-12-01T00:00:00.000Z' } },
    'PUT /api/albums/b/assets'
  ])
})

test('shared series ignore ambiguous year tokens and stop before writing to duplicate destinations', () => {
  const { sharedYearlyAlbums, sharedLinks } = require('../dist/shared-series')
  const discovered = sharedYearlyAlbums([
    sharedAlbum('a', 'Trip [66] 2024', 'owner'), sharedAlbum('b', 'Trip [66] 2025', 'owner'),
    sharedAlbum('long', 'Trip 12024', 'owner'), sharedAlbum('pair', '2024 to 2025', 'owner')
  ])
  const input = { personId: 'p', sharedSeries: { template: 'Trip [66] {year}', ownerId: 'owner' } }
  const rule = normaliseRule(input)
  assert.deepEqual(discovered.map(x => x.albumId), ['a', 'b'])
  assert.deepEqual(sharedLinks(rule, discovered).map(x => x.albumId), ['a', 'b'])
  assert.throws(() => sharedLinks(rule, [...discovered, { ...discovered[1], albumId: 'c' }]), /More than one editable album/)
  for (const change of [{ albumId: 'a' }, { yearlyAlbumName: 'Trip {year}' }, { sharedSeries: null }, { sharedSeries: { template: 'No year', ownerId: 'owner' } }]) {
    assert.throws(() => normaliseRule({ ...input, ...change }))
  }
})

test('date-limited cleanup respects all rules for an album and only removes owned assets', async t => {
  const calls = []
  const removals = []
  t.mock.method(global, 'fetch', async (url, opts) => {
    if (url.endsWith('/users/me')) return Response.json({ id: 'me' })
    const body = JSON.parse(opts.body)
    if (opts.method === 'DELETE') {
      removals.push(...body.ids)
      return Response.json([])
    }
    const branches = body.filter.or
    let items = []
    if (body.size === 1) items = [{ id: 'exists' }]
    if (branches) {
      calls.push(branches)
      items = [{ id: 'outside', ownerId: 'me' }, { id: 'shared', ownerId: 'other' }]
      if (calls.length === 1) items.push({ id: 'other-rule-matches', ownerId: 'me' })
    }
    return Response.json({ assets: { items } })
  })
  const sync = new PersonToAlbum(connection('http://immich.test', 'test-key'))
  await sync.sync([
    { personId: 'p', albumId: 'album', dateFrom: '2024-01-01', dateTo: '2024-12-31', removeUnmatched: true },
    { personId: 'p', albumId: 'album', dateFrom: '2025-01-01' }
  ])
  assert.deepEqual(calls, [
    [{ personIds: { none: ['p'] } }, { takenAt: { lt: '2024-01-01T00:00:00.000Z' } }, { takenAt: { gte: '2025-01-01T00:00:00.000Z' } }],
    [{ personIds: { none: ['p'] } }, { takenAt: { lt: '2025-01-01T00:00:00.000Z' } }]
  ])
  assert.deepEqual(removals, ['outside'])
})

test('editor persists independent accounts, never returns keys, and rejects stale or invalid edits', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'album-editor-'))
  const file = path.join(dir, 'config.json')
  const store = new ConfigStore(file, '', true)
  const server = editor(store, 'test-password', () => {}, () => false)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    server.close()
    if (store.current) unlinkSync(file)
    rmdirSync(dir)
  })
  const root = `http://127.0.0.1:${server.address().port}`
  const auth = { Authorization: 'Basic ' + Buffer.from('admin:test-password').toString('base64') }
  const request = (route, body, extraHeaders) => fetch(root + route, {
    method: body ? 'POST' : 'GET', headers: { ...auth, 'Content-Type': 'application/json', 'X-Config-Editor': '1', ...extraHeaders },
    body: body && JSON.stringify(body)
  })
  assert.equal((await fetch(root + '/api/config')).status, 401)
  const legacy = { personId: 'p', albumId: 'a' }
  const input = {
    userIndex: null, revision: store.revision, apiKey: 'key-for-one', immichServer: 'http://immich.test', personLinks: [legacy]
  }
  assert.equal((await request('/api/account', input, { 'X-Config-Editor': '' })).status, 400)
  const saved = await request('/api/account', input)
  assert.equal(saved.status, 200)
  assert.doesNotMatch(await saved.text(), /key-for-one|apiKey/)
  assert.equal((await request('/api/account', input)).status, 400)
  assert.equal((await request('/api/account', { ...input, revision: store.revision, apiKey: 'key-for-two' })).status, 200)
  assert.equal((await request('/api/account', { ...input, userIndex: 0, apiKey: '', revision: store.revision, personLinks: [{ ...legacy, dateTo: 'bad' }] })).status, 400)
  assert.equal((await request('/api/catalog', { ...input, userIndex: 0, apiKey: '', immichServer: 'http://other.test' })).status, 400)
  assert.doesNotMatch(await (await request('/api/config')).text(), /key-for-|apiKey/)
  assert.equal(statSync(file).mode & 0o777, 0o600)
  const restored = new ConfigStore(file, '')
  assert.deepEqual(restored.current.users.map(x => x.apiKey), ['key-for-one', 'key-for-two'])
  assert.deepEqual(restored.current.users[0].personLinks, [legacy])
  const inline = new ConfigStore(file, JSON.stringify({ immichServer: 'http://inline.test', users: [] }))
  assert.equal(inline.current.immichServer, 'http://inline.test')
})

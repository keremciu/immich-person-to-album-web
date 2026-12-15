'use strict'

const el = id => document.getElementById(id)
const statusLine = el('status')
let config
let index = null
let library
let keyVerified = false
let dirty = false

function message (text, error = false) {
  statusLine.textContent = text
  statusLine.classList.toggle('error', error)
}

async function request (route, data) {
  const response = await fetch('/api/' + route, data === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Config-Editor': '1' }, body: JSON.stringify(data)
  })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`)
  return result
}

async function busy (action) {
  el('editor').disabled = true
  try { await action() } catch (error) { message(error.message, true) } finally { el('editor').disabled = !config }
}

function credentials () {
  return { immichServer: el('server').value, userIndex: index, apiKey: el('key').value }
}

function choices (select, items, ids) {
  const options = new Map(items.map(item => [item.id, item.name ? `${item.name} (${item.id.slice(0, 8)})` : `Unnamed (${item.id})`]))
  for (const id of ids) if (!options.has(id)) options.set(id, `Configured ID: ${id}`)
  if (!select.multiple) select.add(new Option('Choose an album', '', false, !ids.length))
  for (const [id, label] of [...options].sort((a, b) => a[1].localeCompare(b[1]))) {
    select.add(new Option(label, id, false, ids.includes(id)))
  }
}

function seriesChoices (select, saved) {
  const series = library?.sharedSeries || []
  const key = ({ ownerId, template }) => JSON.stringify({ ownerId, template })
  const selected = saved ? key(saved) : ''
  const hint = !library ? 'Load albums and people first' : series.length ? 'Choose a shared series' : 'No editable shared albums with a year in the name'
  select.add(new Option(hint, '', false, !selected))
  for (const item of series) {
    const value = key(item)
    const label = `${item.template} — ${item.ownerName || 'Owner'} (${item.ownerId.slice(0, 8)}), e.g. ${item.example}`
    select.add(new Option(label, value, false, value === selected))
  }
  if (saved && !series.some(item => key(item) === selected)) {
    const state = library ? 'not currently available' : 'saved'
    select.add(new Option(`${saved.template} (${saved.ownerId.slice(0, 8)}, ${state})`, selected, false, true))
  }
}

function ruleCard (value = {}) {
  const card = el('rule').content.firstElementChild.cloneNode(true)
  const f = name => card.querySelector(`[data-field="${name}"]`)
  for (const name of ['description', 'dateFrom', 'dateTo', 'yearlyAlbumName']) f(name).value = value[name] || ''
  for (const name of ['noOtherPeople', 'removeUnmatched']) f(name).checked = value[name] === true
  f('logic').value = value.logic || 'OR'
  f('mode').value = value.sharedSeries !== undefined ? 'shared' : value.yearlyAlbumName !== undefined ? 'years' : 'album'
  function mode () {
    f('albumId').parentElement.hidden = f('mode').value !== 'album'
    f('yearlyAlbumName').parentElement.hidden = f('mode').value !== 'years'
    f('sharedSeries').parentElement.hidden = f('sharedHelp').hidden = f('mode').value !== 'shared'
  }
  mode()
  f('mode').onchange = mode
  choices(f('albumId'), library?.albums || [], value.albumId ? [value.albumId] : [])
  seriesChoices(f('sharedSeries'), value.sharedSeries)
  choices(f('personIds'), library?.people || [], value.personIds || (value.personId ? [value.personId] : []))
  choices(f('excludePersonIds'), library?.people || [], value.excludePersonIds || [])
  f('remove').onclick = () => { card.remove(); dirty = true }
  el('rules').append(card)
}

function readRules () {
  return [...el('rules').children].map(card => {
    const f = name => card.querySelector(`[data-field="${name}"]`)
    const ids = name => [...f(name).selectedOptions].map(o => o.value)
    const mode = f('mode').value
    const destination = mode === 'shared' ? { sharedSeries: JSON.parse(f('sharedSeries').value || 'null') }
      : mode === 'years' ? { yearlyAlbumName: f('yearlyAlbumName').value } : { albumId: f('albumId').value }
    return {
      ...destination,
      description: f('description').value || undefined, dateFrom: f('dateFrom').value || undefined,
      dateTo: f('dateTo').value || undefined, personIds: ids('personIds'), excludePersonIds: ids('excludePersonIds'),
      logic: f('logic').value, noOtherPeople: f('noOtherPeople').checked, removeUnmatched: f('removeUnmatched').checked
    }
  })
}

function show (selected) {
  index = selected
  keyVerified = false
  const user = config.users[index]
  el('account').replaceChildren(...config.users.map((u, i) => new Option(u.name || `Account ${i + 1}`, i)), new Option('New account', 'new'))
  el('account').value = index === null ? 'new' : String(index)
  el('server').value = config.immichServer
  el('server').readOnly = Boolean(config.immichServer)
  el('name').value = user?.name || ''
  el('key').value = ''
  el('key').placeholder = user ? 'Saved key (enter a new key to replace)' : 'Paste API key'
  el('schedule').value = config.schedule
  el('rules').replaceChildren()
  for (const rule of user?.personLinks || []) ruleCard(rule)
  dirty = false
}

el('editor').oninput = event => {
  if (event.target !== el('account')) dirty = true
  if (event.target === el('key') || event.target === el('server')) keyVerified = false
}
el('account').onchange = () => {
  if (dirty && !confirm('Discard unsaved changes to this account?')) {
    el('account').value = index === null ? 'new' : String(index)
    return
  }
  library = undefined
  show(el('account').value === 'new' ? null : Number(el('account').value))
  message('Load albums and people for this account.')
}
el('discover').onclick = () => busy(async () => {
  const rules = readRules()
  library = await request('catalog', credentials())
  keyVerified = true
  el('rules').replaceChildren()
  rules.forEach(ruleCard)
  message(`Loaded ${library.albums.length} albums and ${library.people.length} people.`)
})
el('add').onclick = () => { ruleCard(); dirty = true }
el('save').onclick = () => busy(async () => {
  if ((index === null || el('key').value) && !keyVerified) throw new Error('Load albums and people to verify this connection before saving.')
  const result = await request('account', {
    ...credentials(), revision: config.revision, name: el('name').value, schedule: el('schedule').value, personLinks: readRules()
  })
  config = result.config
  show(result.index)
  message('Saved. Rules will run on the next scheduled sync, or you can sync now.')
})
el('run').onclick = () => busy(async () => {
  if (dirty) throw new Error('Save your changes before starting a sync.')
  const result = await request('run', {})
  message(result.started ? 'Sync started. See the container logs for results.' : 'A sync is already running.')
})
busy(async () => {
  config = await request('config')
  show(config.users.length ? 0 : null)
  message(config.users.length ? 'Choose an account to edit its rules.' : 'Connect an Immich account to get started.')
})

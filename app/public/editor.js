'use strict'

const el = id => document.getElementById(id)
const statusLine = el('status')
let config
let index = null
let library
let keyVerified = false
let dirty = false
let lastStatus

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

function choices (select, items, ids, names = {}) {
  const options = new Map(items.map(item => [item.id, item.name ? `${item.name} (${item.id.slice(0, 8)})` : `Unnamed (${item.id})`]))
  for (const id of ids) {
    if (options.has(id)) continue
    options.set(id, names[id] ? `${names[id]} (${library ? 'not in the list' : 'saved'})` : `Configured ID: ${id}`)
  }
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

function ruleCard (value = {}, saved) {
  const card = el('rule').content.firstElementChild.cloneNode(true)
  const f = name => card.querySelector(`[data-field="${name}"]`)
  if (saved !== undefined) card.dataset.saved = saved
  card.dataset.people = JSON.stringify(value.people || {})
  for (const name of ['description', 'dateFrom', 'dateTo', 'yearlyAlbumName']) f(name).value = value[name] || ''
  for (const name of ['noOtherPeople', 'removeUnmatched', 'allowLargeRemoval']) f(name).checked = value[name] === true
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
  const names = value.people || {}
  choices(f('personIds'), library?.people || [], value.personIds || (value.personId ? [value.personId] : []), names)
  choices(f('excludePersonIds'), library?.people || [], value.excludePersonIds || [], names)
  const removal = () => { f('allowLargeRemovalLabel').hidden = !f('removeUnmatched').checked }
  removal()
  f('removeUnmatched').onchange = removal
  f('remove').onclick = () => { card.remove(); dirty = true }
  el('rules').append(card)
}

function readRules () {
  return [...el('rules').children].map(card => {
    const f = name => card.querySelector(`[data-field="${name}"]`)
    const ids = name => [...f(name).selectedOptions].map(o => o.value)
    const mode = f('mode').value
    const known = new Map([...(library?.people || []).map(p => [p.id, p.name]), ...Object.entries(JSON.parse(card.dataset.people))])
    const selected = [...ids('personIds'), ...ids('excludePersonIds')]
    const people = Object.fromEntries(selected.filter(id => known.get(id)).map(id => [id, known.get(id)]))
    const destination = mode === 'shared' ? { sharedSeries: JSON.parse(f('sharedSeries').value || 'null') }
      : mode === 'years' ? { yearlyAlbumName: f('yearlyAlbumName').value } : { albumId: f('albumId').value }
    return {
      ...destination,
      description: f('description').value || undefined, dateFrom: f('dateFrom').value || undefined,
      dateTo: f('dateTo').value || undefined, personIds: ids('personIds'), excludePersonIds: ids('excludePersonIds'),
      logic: f('logic').value, noOtherPeople: f('noOtherPeople').checked, removeUnmatched: f('removeUnmatched').checked,
      allowLargeRemoval: f('removeUnmatched').checked && f('allowLargeRemoval').checked, people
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
  ;(user?.personLinks || []).forEach((rule, i) => ruleCard(rule, i))
  dirty = false
  renderLastRuns()
}

function describe (album, dry) {
  const range = album.startDate && album.endDate ? `, ${album.startDate.slice(0, 10)} to ${album.endDate.slice(0, 10)}` : ''
  const state = album.created ? (dry ? 'new album, will be created' : 'new album, created')
    : `${album.assetCount} photo${album.assetCount === 1 ? '' : 's'}${range}${album.shared ? ', shared' : ''}`
  return `${album.name} (${state}): ${dry ? 'would add' : 'added'} ${album.added}, ${dry ? 'remove' : 'removed'} ${album.removed}`
}

function renderResult (box, result, dry, fixes = [], apply) {
  box.replaceChildren()
  box.hidden = !result
  if (!result) return
  box.className = `result ${result.status}`
  const heading = document.createElement('p')
  heading.textContent = (dry ? 'Preview: ' : 'Last sync: ') + (result.status === 'error' ? 'failed' : dry
    ? `would add ${result.added} and remove ${result.removed} photos` : `added ${result.added} and removed ${result.removed} photos`)
  const list = document.createElement('ul')
  for (const album of result.albums) list.append(Object.assign(document.createElement('li'), { textContent: describe(album, dry) }))
  for (const text of result.messages) {
    const item = Object.assign(document.createElement('li'), { textContent: text })
    for (const fix of fixes.filter(x => text.startsWith(`Person "${x.name}"`))) {
      const button = Object.assign(document.createElement('button'), { textContent: `Use ${fix.name} (${fix.newId.slice(0, 8)})` })
      button.onclick = () => { apply(fix); item.remove() }
      item.append(button)
    }
    list.append(item)
  }
  box.append(heading, list)
}

function applyFix (card, fix) {
  const f = name => card.querySelector(`[data-field="${name}"]`)
  const people = { ...JSON.parse(card.dataset.people), [fix.newId]: fix.name }
  card.dataset.people = JSON.stringify(people)
  for (const name of ['personIds', 'excludePersonIds']) {
    const old = [...f(name).options].find(o => o.value === fix.oldId && o.selected)
    if (!old) continue
    old.remove()
    const option = [...f(name).options].find(o => o.value === fix.newId) || f(name).appendChild(new Option(`${fix.name} (${fix.newId.slice(0, 8)})`, fix.newId))
    option.selected = true
  }
  dirty = true
  message('Replaced the missing person. Save the configuration to keep the change.')
}

function renderLastRuns () {
  const account = index === null ? undefined : lastStatus?.accounts[index]
  for (const card of el('rules').children) {
    renderResult(card.querySelector('[data-field="lastRun"]'), account?.results[card.dataset.saved], false)
  }
  const time = lastStatus?.finishedAt || lastStatus?.startedAt
  const when = time ? new Date(time).toLocaleString() : ''
  const text = lastStatus?.running ? 'A sync is running. Results appear under each rule when it finishes.'
    : !time ? 'No sync has run yet.'
      : `Last sync: ${when}.` + (lastStatus.error ? ` ${lastStatus.error}` : '') + (account?.error ? ` This account failed: ${account.error}` : '') +
        (account === null && index !== null && !lastStatus.error ? ' These rules have not been synced since they were saved.' : '')
  el('lastSync').textContent = text
}

async function refreshStatus () {
  lastStatus = await request('status')
  renderLastRuns()
}

async function watch () {
  for (;;) {
    await refreshStatus()
    if (!lastStatus.running) return
    await new Promise(resolve => setTimeout(resolve, 3000))
  }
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
  const saved = [...el('rules').children].map(card => card.dataset.saved)
  library = await request('catalog', credentials())
  keyVerified = true
  el('rules').replaceChildren()
  rules.forEach((rule, i) => ruleCard(rule, saved[i]))
  renderLastRuns()
  message(`Loaded ${library.albums.length} albums and ${library.people.length} people.`)
})
el('add').onclick = () => { ruleCard(); dirty = true }
el('inspect').onclick = () => busy(async () => {
  if ((index === null || el('key').value) && !keyVerified) throw new Error('Load albums and people to verify this connection before checking.')
  const rules = readRules()
  if (!rules.length) throw new Error('Add a rule to check.')
  message('Checking the rules against Immich. Large libraries can take a while...')
  const { results, suggestions } = await request('inspect', { ...credentials(), personLinks: rules })
  ;[...el('rules').children].forEach((card, i) => renderResult(
    card.querySelector('[data-field="preview"]'), results[i], true, suggestions.filter(x => x.rule === i), fix => applyFix(card, fix)
  ))
  const problems = results.filter(x => x.status !== 'ok').length
  message(`Checked ${results.length} rule${results.length === 1 ? '' : 's'} without changing anything. ` + (problems ? `${problems} need attention.` : 'No problems found.'))
})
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
  message(result.started ? 'Sync started. Results appear under each rule.' : 'A sync is already running.')
  watch().catch(error => message(error.message, true))
})
busy(async () => {
  config = await request('config')
  show(config.users.length ? 0 : null)
  message(config.users.length ? 'Choose an account to edit its rules.' : 'Connect an Immich account to get started.')
  watch().catch(error => message(error.message, true))
})

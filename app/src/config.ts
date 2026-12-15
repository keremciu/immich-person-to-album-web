import { randomUUID } from 'crypto'
import { readFileSync, renameSync, writeFileSync, unlinkSync } from 'fs'
import path from 'path'
import cron from 'node-cron'
import { Config, User } from './types'
import { record, validLinks } from './rules'

export const defaultSchedule = '0,30 * * * *'

function serverUrl (value: unknown) {
  if (typeof value !== 'string') throw new Error('Enter the Immich server URL')
  const url = new URL(value)
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('Use an HTTP(S) server URL without credentials, query, or fragment')
  }
  return url.href.replace(/\/+$/, '')
}

function schedule (value: unknown) {
  if (value === undefined || value === '') return defaultSchedule
  if (typeof value !== 'string' || !cron.validate(value)) throw new Error('Invalid cron schedule')
  return value
}

function account (value: unknown): User {
  if (!record(value) || typeof value.apiKey !== 'string' || !value.apiKey.trim()) throw new Error('Enter an Immich API key')
  if (value.name !== undefined && typeof value.name !== 'string') throw new Error('Invalid account label')
  if (!validLinks(value.personLinks)) throw new Error('Expected a list of rules')
  return { name: value.name, apiKey: value.apiKey.trim(), personLinks: value.personLinks }
}

export function connection (server: string, key: string) {
  return { baseUrl: server + '/api', headers: { 'x-api-key': key }, redirect: 'error' as const }
}

export class ConfigStore {
  current?: Config
  revision = randomUUID()

  constructor (readonly file = path.resolve('../data/config.json'), inline = process.env.CONFIG, allowMissing = false) {
    let text = inline
    if (!text) {
      try {
        text = readFileSync(file, 'utf8')
      } catch (e) {
        if (allowMissing && (e as NodeJS.ErrnoException).code === 'ENOENT') return
        throw e
      }
    }
    let input: unknown
    try { input = JSON.parse(text) } catch { throw new Error('Invalid configuration JSON') }
    if (!record(input) || !Array.isArray(input.users)) throw new Error('Expected a configuration with a users list')
    this.current = { immichServer: serverUrl(input.immichServer), schedule: schedule(input.schedule), users: input.users.map(account) }
  }

  summary () {
    return {
      revision: this.revision, immichServer: this.current?.immichServer ?? '', schedule: this.current?.schedule ?? defaultSchedule,
      users: this.current?.users.map(({ name, personLinks }) => ({ name, personLinks })) ?? []
    }
  }

  credentials (input: Record<string, unknown>) {
    const server = serverUrl(input.immichServer)
    if (this.current && server !== this.current.immichServer) throw new Error('This instance is already configured for another server')
    const index = input.userIndex
    if (index !== null && (typeof index !== 'number' || !Number.isInteger(index) || !this.current?.users[index])) {
      throw new Error('Unknown account')
    }
    const key = input.apiKey || (index !== null ? this.current?.users[index]?.apiKey : undefined)
    if (typeof key !== 'string' || !key.trim()) throw new Error('Enter an Immich API key')
    return { server, key: key.trim(), index }
  }

  saveAccount (input: Record<string, unknown>) {
    if (input.revision !== this.revision) throw new Error('Configuration changed. Reload the page before saving.')
    const { server, key, index } = this.credentials(input)
    const users = [...(this.current?.users ?? [])]
    if (users.some((u, i) => i !== index && u.apiKey === key)) throw new Error('That key is already configured in another account')
    const user = account({ name: input.name, apiKey: key, personLinks: input.personLinks })
    users[index ?? users.length] = user
    const next = { immichServer: server, schedule: schedule(input.schedule), users }
    const temp = this.file + '.' + randomUUID() + '.tmp'
    writeFileSync(temp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
    try { renameSync(temp, this.file) } catch (e) { unlinkSync(temp); throw e }
    this.current = next
    this.revision = randomUUID()
    return index ?? users.length - 1
  }
}

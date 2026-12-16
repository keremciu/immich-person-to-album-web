import { LinkConfig, Link, Rule, YearlyRule } from './types'

export function record (value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function strings (field: unknown, name: string): string[] {
  if (!Array.isArray(field) || !field.every(x => typeof x === 'string' && x.trim())) {
    throw new Error(`${name} must be a list of non-empty IDs`)
  }
  return field
}

function bound (value: unknown, end: boolean): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d(?:T\d\d:\d\d:\d\d(?:\.\d{3})?Z)?$/.test(value)) {
    throw new Error('Use YYYY-MM-DD or a UTC timestamp such as 2024-01-01T12:00:00Z')
  }
  const date = new Date(value)
  const expected = value.length === 10 ? `${value}T00:00:00.000Z` : value.replace(/:(\d\d)Z$/, ':$1.000Z')
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== expected) throw new Error(`Invalid date: ${value}`)
  if (end && value.length === 10) date.setUTCDate(date.getUTCDate() + 1)
  return date.toISOString()
}

/** Validate JSON from the editor as well as hand-written configurations. */
export function normaliseRule (config: unknown): Rule {
  if (!record(config)) throw new Error('Expected a person link')
  const personIds = strings(config.personIds ?? (config.personId ? [config.personId] : []), 'personIds')
  const logic = config.logic ?? (personIds.length === 1 ? 'OR' : undefined)
  const excludePersonIds = strings(config.excludePersonIds ?? [], 'excludePersonIds')
  if (!personIds.length) throw new Error('Select at least one person')
  if (logic !== 'AND' && logic !== 'OR') throw new Error('Select AND or OR for multiple people')
  if (personIds.some(id => excludePersonIds.includes(id))) throw new Error('A person cannot be both included and excluded')
  if (config.description !== undefined && typeof config.description !== 'string') throw new Error('Invalid description')
  for (const field of ['noOtherPeople', 'removeUnmatched', 'allowLargeRemoval']) {
    if (config[field] !== undefined && typeof config[field] !== 'boolean') throw new Error(`Invalid ${field}`)
  }
  if (config.people !== undefined && (!record(config.people) || !Object.values(config.people).every(x => typeof x === 'string'))) {
    throw new Error('Invalid people names')
  }
  const gte = bound(config.dateFrom, false)
  const lt = bound(config.dateTo, true)
  if (gte && lt && Date.parse(gte) >= Date.parse(lt)) throw new Error('The end must be after the start')
  const common = {
    description: config.description, personIds, excludePersonIds, logic,
    noOtherPeople: config.noOtherPeople === true, removeUnmatched: config.removeUnmatched === true,
    allowLargeRemoval: config.allowLargeRemoval === true,
    takenAt: gte || lt ? { gte, lt } : undefined
  } satisfies Omit<Link, 'albumId'>
  if (config.sharedSeries !== undefined) {
    const series = config.sharedSeries
    if (config.albumId !== undefined || config.yearlyAlbumName !== undefined || !record(series) ||
      typeof series.ownerId !== 'string' || !series.ownerId.trim() || typeof series.template !== 'string' ||
      series.template.split('{year}').length !== 2) {
      throw new Error('Choose a shared yearly series with one owner and one {year} placeholder, instead of another destination')
    }
    return { ...common, sharedSeries: { ownerId: series.ownerId, template: series.template } }
  }
  if (config.yearlyAlbumName !== undefined) {
    if (config.albumId !== undefined || typeof config.yearlyAlbumName !== 'string' || !config.yearlyAlbumName.includes('{year}')) {
      throw new Error('Specify either an album ID or a yearly album name containing {year}')
    }
    if (!gte) throw new Error('A yearly rule needs a start date')
    return { ...common, yearlyAlbumName: config.yearlyAlbumName.trim(), takenAt: { gte, lt } }
  }
  if (typeof config.albumId !== 'string' || !config.albumId.trim()) throw new Error('Select a destination album')
  return { ...common, albumId: config.albumId }
}

export function validLinks (values: unknown): values is LinkConfig[] {
  if (!Array.isArray(values)) return false
  values.forEach(normaliseRule)
  return true
}

/** Split a half-open interval at UTC new years; an open end rolls forward each year. */
export function * years (rule: YearlyRule, now = new Date()) {
  const start = new Date(rule.takenAt.gte)
  const end = rule.takenAt.lt ? new Date(rule.takenAt.lt) : new Date(Date.UTC(now.getUTCFullYear() + 1, 0, 1))
  const cursor = new Date(start)
  while (cursor < end) {
    const year = String(cursor.getUTCFullYear()).padStart(4, '0')
    const gte = cursor.toISOString()
    cursor.setUTCFullYear(cursor.getUTCFullYear() + 1, 0, 1)
    cursor.setUTCHours(0, 0, 0, 0)
    yield { name: rule.yearlyAlbumName.split('{year}').join(year), takenAt: { gte, lt: (cursor < end ? cursor : end).toISOString() } }
  }
}

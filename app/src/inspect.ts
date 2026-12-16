import { getAllPeople } from '@immich/sdk'
import { PersonToAlbum } from './function'
import { record } from './rules'
import { LinkConfig } from './types'
import { connection } from './config'

export async function allPeople (options: ReturnType<typeof connection>, withHidden = false) {
  const people: { id: string; name: string }[] = []
  for (let page = 1; ; page++) {
    const result = await getAllPeople({ page, size: 100, withHidden: withHidden || undefined }, options)
    people.push(...result.people.map(p => ({ id: p.id, name: p.name })))
    if (!result.hasNextPage) break
  }
  return people
}

/**
 * Check the rules against Immich and report what a sync would do, without changing anything.
 * A person that Immich lost gets a replacement when exactly one person has the name saved in the rule.
 */
export async function inspect (options: ReturnType<typeof connection>, links: unknown) {
  if (!Array.isArray(links)) throw new Error('Expected a list of rules')
  const configs = links as LinkConfig[]
  const results = await new PersonToAlbum(options).sync(configs, { dryRun: true })
  const suggestions: { rule: number; oldId: string; newId: string; name: string }[] = []
  if (results.some(x => x.missingPeople.length)) {
    const people = await allPeople(options, true)
    results.forEach((result, rule) => {
      const config = configs[rule]
      const names = record(config) && record(config.people) ? config.people : {}
      for (const oldId of result.missingPeople) {
        const name = names[oldId]
        if (typeof name !== 'string' || !name.trim()) continue
        const matches = people.filter(x => x.name.trim().toLowerCase() === name.trim().toLowerCase())
        if (matches.length === 1) suggestions.push({ rule, oldId, newId: matches[0].id, name })
      }
    })
  }
  return { results, suggestions }
}

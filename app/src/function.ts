import { AlbumOutcome, Link, LinkConfig, Rule, RuleResult } from './types'
import { normaliseRule, years } from './rules'
import { sharedLinks, sharedYearlyAlbums } from './shared-series'
import {
  addAssetsToAlbum,
  AlbumResponseDto,
  createAlbum,
  getAlbumInfo,
  getAllAlbums,
  getMyUser,
  getPersonStatistics,
  IdsFilter,
  removeAssetFromAlbum,
  SearchFilter,
  SearchFilterBranch,
  searchAssets
} from '@immich/sdk'

/** Maximum number of assets in one search page, and in one add-to-album request */
const PAGE_SIZE = 1000

/** A removal smaller than this is never held back */
const GUARDED_REMOVAL_MIN = 10

/** The only asset fields the sync reads. Keeping just these bounds memory on large libraries. */
interface FoundAsset {
  id: string;
  ownerId: string;
  people?: { id: string }[];
}

function outcome (album: AlbumResponseDto, created = false): AlbumOutcome {
  return {
    id: album.id, name: album.albumName, assetCount: album.assetCount, startDate: album.startDate, endDate: album.endDate,
    shared: album.shared, created, added: 0, removed: 0
  }
}

/** Display data for an album whose details the API key may not read */
function unknownAlbum (id: string): AlbumOutcome {
  return { id, name: id, assetCount: 0, shared: false, created: false, added: 0, removed: 0 }
}

function denied (e: unknown) {
  return status(e) === 401 || status(e) === 403
}

function status (e: unknown) {
  return typeof e === 'object' && e !== null && 'status' in e ? (e as { status: unknown }).status : undefined
}

export class PersonToAlbum {
  private readonly albums = new Map<string, AlbumResponseDto | undefined>()
  private readonly peopleAssets = new Map<string, number | null | undefined>()

  constructor (private readonly options: { baseUrl: string; headers: { 'x-api-key': string }; redirect: 'error' }) {}

  /**
   * Run every rule of one user.
   *
   * With `dryRun` nothing is created, added or removed; the result shows what a real sync would do.
   *
   * @returns One result for each rule, in the order of `configs`
   */
  async sync (configs: LinkConfig[], { dryRun = false } = {}): Promise<RuleResult[]> {
    const results: RuleResult[] = configs.map(() => ({ status: 'ok', added: 0, removed: 0, albums: [], messages: [], missingPeople: [] }))
    const resolved: { link: Link; rule: number }[] = []
    let incomplete = false
    let owned: AlbumResponseDto[] | undefined
    let shared: ReturnType<typeof sharedYearlyAlbums> | undefined
    for (const [index, config] of configs.entries()) {
      const result = results[index]
      try {
        const rule = normaliseRule(config)
        if (!dryRun && rule.description) console.log(`=== ${rule.description} ===`)
        await this.checkPeople(rule, config.people, result)
        if (!('yearlyAlbumName' in rule)) {
          let links: Link[]
          if ('sharedSeries' in rule) {
            shared ??= sharedYearlyAlbums(await getAllAlbums({ isOwned: false }, this.options))
            links = sharedLinks(rule, shared)
            if (!links.length) result.messages.push(`No editable shared albums in range for "${rule.sharedSeries.template}" from the selected owner`)
          } else {
            links = [rule]
          }
          for (const link of links) {
            resolved.push({ link, rule: index })
            const album = await this.album(link.albumId)
            await this.deliver(result, album ? outcome(album) : unknownAlbum(link.albumId), await this.matchingIds(link, link.albumId), dryRun)
          }
          continue
        }
        owned ??= await getAllAlbums({ isOwned: true }, this.options)
        for (const { name, takenAt } of years(rule)) {
          const matches = owned.filter(x => x.albumName === name)
          if (matches.length > 1) throw new Error(`More than one owned album named "${name}"; resolve the duplicate names`)
          let album = matches[0]
          const scoped = { ...rule, takenAt }
          const ids = await this.matchingIds(scoped, album?.id)
          let created = false
          if (!album) {
            if (!ids.length) continue
            if (dryRun) {
              result.albums.push({ name, assetCount: 0, shared: false, created: true, added: ids.length, removed: 0 })
              result.added += ids.length
              continue
            }
            album = await createAlbum({ createAlbumDto: { albumName: name } }, this.options)
            owned.push(album)
            created = true
          }
          this.albums.set(album.id, album)
          resolved.push({ link: { ...scoped, albumId: album.id }, rule: index })
          await this.deliver(result, outcome(album, created), ids, dryRun)
        }
      } catch (e) {
        incomplete = true
        const message = e instanceof Error ? e.message : 'Immich request failed'
        result.status = 'error'
        result.messages.push(message)
        console.error('Rule failed:', message)
      }
    }
    // An unresolved yearly rule could share a destination with any other rule of this user.
    if (incomplete) {
      console.warn('Skipping unmatched removal for this user because a rule failed.')
      for (const result of results) {
        if (result.status !== 'error') result.messages.push('Unmatched photos were not removed because another rule failed.')
      }
    } else {
      await this.removeUnmatched(resolved, results, dryRun)
    }
    for (const result of results) {
      if (result.status === 'ok' && result.messages.length) result.status = 'warning'
    }
    return results
  }

  /** Get an album from Immich once per sync. Without the `album.read` permission this is undefined. */
  private async album (id: string) {
    if (!this.albums.has(id)) {
      try {
        this.albums.set(id, await getAlbumInfo({ id }, this.options))
      } catch (e) {
        if (status(e) === 400 || status(e) === 404) throw new Error(`Album ${id} was not found or is not accessible`)
        if (!denied(e)) throw e
        this.albums.set(id, undefined)
      }
    }
    return this.albums.get(id)
  }

  private async deliver (result: RuleResult, album: AlbumOutcome, ids: string[], dryRun: boolean) {
    if (!dryRun) await this.add(album.id as string, ids)
    album.added = ids.length
    result.added += ids.length
    result.albums.push(album)
  }

  /**
   * The number of assets of a person, or null when Immich does not have the person.
   * A person disappears when people are merged or face recognition is reset.
   * Without the `person.statistics` permission this is undefined.
   */
  private async personAssets (id: string) {
    if (!this.peopleAssets.has(id)) {
      try {
        this.peopleAssets.set(id, (await getPersonStatistics({ id }, this.options)).assets)
      } catch (e) {
        if (denied(e)) this.peopleAssets.set(id, undefined)
        else if (status(e) === 400 || status(e) === 404) this.peopleAssets.set(id, null)
        else throw e
      }
    }
    return this.peopleAssets.get(id)
  }

  private async checkPeople (rule: Rule, names: Record<string, string> | undefined, result: RuleResult) {
    for (const id of new Set([...rule.personIds, ...rule.excludePersonIds])) {
      const assets = await this.personAssets(id)
      const label = names?.[id] ? `"${names[id]}"` : id
      if (assets === null) {
        result.missingPeople.push(id)
        result.messages.push(`Person ${label} no longer exists in Immich. They were merged, or face recognition was reset. Choose the person again.`)
      } else if (assets === 0 && rule.personIds.includes(id)) {
        result.messages.push(`Person ${label} has no photos right now.`)
      }
    }
  }

  private async matchingIds (link: Rule, albumId?: string) {
    const personIds: IdsFilter = link.logic === 'AND' ? { all: link.personIds } : { any: link.personIds }
    if (link.excludePersonIds.length) personIds.none = link.excludePersonIds
    const assets = await this.searchAll({ personIds, takenAt: link.takenAt, albumIds: albumId ? { none: [albumId] } : undefined }, link.noOtherPeople)
    return this.applyNoOtherPeople(link, assets).map(x => x.id)
  }

  private async add (albumId: string, ids: string[]) {
    for (let i = 0; i < ids.length; i += PAGE_SIZE) {
      const results = await addAssetsToAlbum({
        id: albumId,
        bulkIdsDto: { ids: ids.slice(i, i + PAGE_SIZE) }
      }, this.options)
      const failed = results.find(x => !x.success && x.error !== 'duplicate')
      if (failed) throw new Error(`Could not add ${failed.id} to album ${albumId}: ${failed.error}`)
    }
    console.log(` - Added ${ids.length} assets to album ${albumId}`)
  }

  /**
   * Get every asset that matches a search filter.
   *
   * The search cursor is an offset. A change to an album changes the results of a search that
   * filters on that album, so this collects every page before the caller adds or removes assets.
   */
  async searchAll (filter: SearchFilter, withPeople = false) {
    const assets: FoundAsset[] = []
    let cursor: string | undefined
    do {
      const res = await searchAssets({
        metadataSearchDto: { filter, withPeople: withPeople || undefined, size: PAGE_SIZE, cursor }
      }, this.options)
      for (const { id, ownerId, people } of res.assets.items) {
        assets.push({ id, ownerId, people: people?.map(person => ({ id: person.id })) })
      }
      cursor = res.assets.nextCursor ?? undefined
    } while (cursor)
    return assets
  }

  /**
   * Remove the assets that match none of the links of an album. Only the albums that have
   * a link with `removeUnmatched` are processed.
   *
   * @param resolved - All the links of one user, with the index of the rule that made each link
   */
  async removeUnmatched (resolved: { link: Link; rule: number }[], results: RuleResult[], dryRun = false) {
    const albumIds = new Set(resolved.filter(x => x.link.removeUnmatched === true).map(x => x.link.albumId))
    if (!albumIds.size) return
    // Other users can add assets to a shared album. Those assets are never removed.
    const userId = (await getMyUser(this.options)).id

    for (const albumId of albumIds) {
      const entries = resolved.filter(x => x.link.albumId === albumId)
      const links = entries.map(x => x.link)
      const involved = [...new Set(entries.map(x => x.rule))].map(rule => results[rule])
      const note = (text: string) => {
        for (const result of involved) result.messages.push(text)
      }
      if (!dryRun) console.log(`Removing unmatched assets from album ${albumId}`)
      try {
        /*
        A person ID stops matching when the person is merged or face recognition is reset.
        The album would then lose all the photos of that person, so do nothing instead.
        */
        const missing = await this.findPeopleWithNoAssets(links.flatMap(x => x.personIds))
        if (missing.length) {
          console.log(` - Skipped: no assets found for people ${missing.join(', ')}. Check the person IDs.`)
          note(`Removal skipped: no photos found for people ${missing.join(', ')}. Check the people in this rule.`)
          continue
        }

        // An asset is removed only when every link of the album rejects it
        let ids: string[] | undefined
        for (const link of links) {
          const assets = await this.searchAll({ albumIds: { any: [albumId] }, or: this.unmatchedBranches(link) })
          const unmatched = new Set(assets.filter(x => x.ownerId === userId).map(x => x.id))
          ids = ids ? ids.filter(id => unmatched.has(id)) : [...unmatched]
          if (!ids.length) break
        }
        ids = ids ?? []

        // A wrong date, person or rule edit would otherwise empty an album in one run
        const album = await this.album(albumId)
        if (!album) {
          note('Removal skipped: the API key needs the album.read permission so the sync can check how much it removes.')
          continue
        }
        if (ids.length >= GUARDED_REMOVAL_MIN && ids.length > album.assetCount / 2 && !links.some(x => x.allowLargeRemoval)) {
          console.log(` - Skipped: removing ${ids.length} of ${album.assetCount} assets needs "allowLargeRemoval".`)
          note(`Removal skipped: it would remove ${ids.length} of ${album.assetCount} photos from "${album.albumName}". If that is intended, enable "Allow removing more than half of the album".`)
          continue
        }

        if (!dryRun) {
          for (let i = 0; i < ids.length; i += PAGE_SIZE) {
            await removeAssetFromAlbum({
              id: albumId,
              bulkIdsDto: { ids: ids.slice(i, i + PAGE_SIZE) }
            }, this.options)
          }
          console.log(` - Removed ${ids.length} assets`)
        }
        for (const result of involved) {
          const entry = result.albums.find(x => x.id === albumId)
          if (entry) {
            entry.removed = ids.length
            result.removed += ids.length
          }
        }
      } catch (e) {
        const message = e instanceof Error ? e.message : 'Immich request failed'
        console.error('Removal failed:', message)
        for (const result of involved) result.status = 'error'
        note(`Removal failed: ${message}`)
      }
    }
    if (!dryRun) console.log()
  }

  /**
   * The search branches that find the assets a link rejects. An asset that matches one branch is rejected.
   *
   * `noOtherPeople` has no search filter, so an asset that it rejects is not found here.
   */
  unmatchedBranches (link: Link): SearchFilterBranch[] {
    const branches: SearchFilterBranch[] = link.logic === 'AND'
      ? link.personIds.map(id => ({ personIds: { none: [id] } }))
      : [{ personIds: { none: link.personIds } }]
    if (link.excludePersonIds.length) branches.push({ personIds: { any: link.excludePersonIds } })
    if (link.takenAt?.gte) branches.push({ takenAt: { lt: link.takenAt.gte } })
    if (link.takenAt?.lt) branches.push({ takenAt: { gte: link.takenAt.lt } })
    return branches
  }

  /**
   * Get the person IDs from a list that have no assets in Immich
   */
  async findPeopleWithNoAssets (personIds: string[]) {
    const missing: string[] = []
    for (const id of new Set(personIds)) {
      const res = await searchAssets({
        metadataSearchDto: { filter: { personIds: { any: [id] } }, size: 1 }
      }, this.options)
      if (!res.assets.items.length) missing.push(id)
    }
    return missing
  }

  /**
   * When `noOtherPeople` is set, remove the assets that contain a person who is not in `personIds`
   */
  applyNoOtherPeople (link: Rule, assets: FoundAsset[]) {
    if (!link.noOtherPeople) return assets
    return assets.filter(asset => {
      // Each search result contains a person from the link, so an empty list means Immich did not send the people
      if (!asset.people?.length) throw new Error(`Immich returned no people for asset ${asset.id}. Check the API key permissions.`)
      return asset.people.every(person => link.personIds.includes(person.id))
    })
  }
}

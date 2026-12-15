import { Link, LinkConfig, Rule } from './types'
import { normaliseRule, years } from './rules'
import { sharedLinks, sharedYearlyAlbums } from './shared-series'
import {
  addAssetsToAlbum,
  createAlbum,
  getAllAlbums,
  getMyUser,
  IdsFilter,
  removeAssetFromAlbum,
  SearchFilter,
  SearchFilterBranch,
  searchAssets
} from '@immich/sdk'

/** Maximum number of assets in one search page, and in one add-to-album request */
const PAGE_SIZE = 1000

/** The only asset fields the sync reads. Keeping just these bounds memory on large libraries. */
interface FoundAsset {
  id: string;
  ownerId: string;
  people?: { id: string }[];
}

export class PersonToAlbum {
  constructor (private readonly options: { baseUrl: string; headers: { 'x-api-key': string }; redirect: 'error' }) {}

  async sync (configs: LinkConfig[]) {
    const resolved: Link[] = []
    let incomplete = false
    let owned: Awaited<ReturnType<typeof getAllAlbums>> | undefined
    let shared: ReturnType<typeof sharedYearlyAlbums> | undefined
    for (const config of configs) {
      try {
        const rule = normaliseRule(config)
        if (rule.description) console.log(`=== ${rule.description} ===`)
        if (!('yearlyAlbumName' in rule)) {
          let links: Link[]
          if ('sharedSeries' in rule) {
            shared ??= sharedYearlyAlbums(await getAllAlbums({ isOwned: false }, this.options))
            links = sharedLinks(rule, shared)
            if (!links.length) console.log(` - No editable shared albums in range for "${rule.sharedSeries.template}" from the selected owner`)
          } else {
            links = [rule]
          }
          for (const link of links) {
            resolved.push(link)
            await this.add(link.albumId, await this.matchingIds(link, link.albumId))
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
          if (!album) {
            if (!ids.length) continue
            album = await createAlbum({ createAlbumDto: { albumName: name } }, this.options)
            owned.push(album)
          }
          resolved.push({ ...scoped, albumId: album.id })
          await this.add(album.id, ids)
        }
      } catch (e) {
        incomplete = true
        console.error('Rule failed:', e instanceof Error ? e.message : 'Immich request failed')
      }
    }
    // An unresolved yearly rule could share a destination with any other rule of this user.
    if (incomplete) console.warn('Skipping unmatched removal for this user because a rule failed.')
    else await this.removeUnmatched(resolved)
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
   * @param configs - All the links of one user
   */
  async removeUnmatched (configs: Link[]) {
    const albumIds = new Set(configs.filter(x => x.removeUnmatched === true).map(x => x.albumId))
    if (!albumIds.size) return
    // Other users can add assets to a shared album. Those assets are never removed.
    const userId = (await getMyUser(this.options)).id

    for (const albumId of albumIds) {
      console.log(`Removing unmatched assets from album ${albumId}`)
      try {
        const links = configs.filter(x => x.albumId === albumId)

        /*
        A person ID stops matching when the person is merged or face recognition is reset.
        The album would then lose all the photos of that person, so do nothing instead.
        */
        const missing = await this.findPeopleWithNoAssets(links.flatMap(x => x.personIds))
        if (missing.length) {
          console.log(` - Skipped: no assets found for people ${missing.join(', ')}. Check the person IDs.`)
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

        for (let i = 0; i < ids.length; i += PAGE_SIZE) {
          await removeAssetFromAlbum({
            id: albumId,
            bulkIdsDto: { ids: ids.slice(i, i + PAGE_SIZE) }
          }, this.options)
        }
        console.log(` - Removed ${ids.length} assets`)
      } catch (e) {
        console.log(e)
      }
    }
    console.log()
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

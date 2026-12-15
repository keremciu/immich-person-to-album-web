import { AlbumResponseDto, AlbumUserRole } from '@immich/sdk'
import { Link, SharedRule } from './types'

/** Call only with isOwned=false: Immich then lists the owner first and the authenticated member second. */
export function sharedYearlyAlbums (sharedWithMe: AlbumResponseDto[]) {
  return sharedWithMe.flatMap(album => {
    const [owner, member] = album.albumUsers
    if (owner?.role !== AlbumUserRole.Owner || !owner.user.id || member?.role !== AlbumUserRole.Editor) return []
    const name = album.albumName
    const yearTokens = name.match(/\d+/g)?.filter(token => token.length === 4)
    if (yearTokens?.length !== 1 || name.includes('{year}')) return []
    const template = name.replace(/\d+/g, digits => digits.length === 4 ? '{year}' : digits)
    return [{ albumId: album.id, name, year: yearTokens[0], template, ownerId: owner.user.id, ownerName: owner.user.name }]
  })
}

export function sharedLinks (rule: SharedRule, albums: ReturnType<typeof sharedYearlyAlbums>): Link[] {
  const links: Link[] = []
  const seen = new Set<string>()
  for (const album of albums) {
    if (album.ownerId !== rule.sharedSeries.ownerId || album.template !== rule.sharedSeries.template) continue
    const start = new Date(`${album.year}-01-01T00:00:00Z`)
    const end = new Date(start)
    end.setUTCFullYear(start.getUTCFullYear() + 1)
    const from = Math.max(start.getTime(), rule.takenAt?.gte ? Date.parse(rule.takenAt.gte) : -Infinity)
    const until = Math.min(end.getTime(), rule.takenAt?.lt ? Date.parse(rule.takenAt.lt) : Infinity)
    if (from >= until) continue
    if (seen.has(album.year)) throw new Error(`More than one editable album named "${album.name}" from the selected owner; resolve the duplicate names`)
    seen.add(album.year)
    links.push({ ...rule, albumId: album.albumId, takenAt: { gte: new Date(from).toISOString(), lt: new Date(until).toISOString() } })
  }
  return links
}

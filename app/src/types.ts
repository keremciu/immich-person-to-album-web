export interface Config {
  immichServer: string;
  schedule?: string;
  users: User[]
}

export interface User {
  name?: string;
  apiKey: string;
  personLinks: LinkConfig[]
}

export type Logic = 'AND' | 'OR'

export interface SharedSeries {
  ownerId: string;
  template: string;
}

/**
 * A person-album link as written in the config file
 */
export interface LinkConfig {
  description?: string;
  albumId?: string;
  yearlyAlbumName?: string;
  sharedSeries?: SharedSeries;
  dateFrom?: string;
  dateTo?: string;
  personIds?: string[];
  /** Old single-person field. `normaliseLink` changes it to `personIds`. */
  personId?: string;
  logic?: Logic;
  excludePersonIds?: string[];
  noOtherPeople?: boolean;
  removeUnmatched?: boolean;
  /** Lets `removeUnmatched` remove more than half of an album in one sync */
  allowLargeRemoval?: boolean;
  /** Names of the selected people when the rule was saved. The editor uses them to find people after a face recognition reset. */
  people?: Record<string, string>;
}

/**
 * A person-album link with the defaults applied and the fields checked
 */
export interface Link {
  description?: string;
  albumId: string;
  personIds: string[];
  logic: Logic;
  excludePersonIds: string[];
  noOtherPeople: boolean;
  removeUnmatched: boolean;
  allowLargeRemoval: boolean;
  takenAt?: { gte?: string; lt?: string };
}

export type YearlyRule = Omit<Link, 'albumId' | 'takenAt'> & { yearlyAlbumName: string; takenAt: { gte: string; lt?: string } }
export type SharedRule = Omit<Link, 'albumId'> & { sharedSeries: SharedSeries }
export type Rule = Link | YearlyRule | SharedRule

/** What a sync did, or in a dry run would do, to one album */
export interface AlbumOutcome {
  id?: string;
  name: string;
  /** Number of assets before this sync */
  assetCount: number;
  startDate?: string;
  endDate?: string;
  shared: boolean;
  created: boolean;
  added: number;
  removed: number;
}

export interface RuleResult {
  status: 'ok' | 'warning' | 'error';
  added: number;
  removed: number;
  albums: AlbumOutcome[];
  messages: string[];
  /** Included or excluded people that Immich no longer has */
  missingPeople: string[];
}

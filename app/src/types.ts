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
  takenAt?: { gte?: string; lt?: string };
}

export type YearlyRule = Omit<Link, 'albumId' | 'takenAt'> & { yearlyAlbumName: string; takenAt: { gte: string; lt?: string } }
export type SharedRule = Omit<Link, 'albumId'> & { sharedSeries: SharedSeries }
export type Rule = Link | YearlyRule | SharedRule

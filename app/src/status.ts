import { createHash, randomUUID } from 'crypto'
import { readFileSync, renameSync, unlinkSync, writeFileSync } from 'fs'
import { Config, LinkConfig, RuleResult } from './types'
import { record } from './rules'

interface AccountRun {
  /** Identifies the rules the results belong to, so results of replaced rules are never shown */
  rules: string;
  error?: string;
  results: RuleResult[];
}

interface Run {
  startedAt: string;
  finishedAt?: string;
  error?: string;
  accounts: Record<number, AccountRun>;
}

const hash = (links: LinkConfig[]) => createHash('sha256').update(JSON.stringify(links)).digest('hex')

/** The result of the latest sync. Kept in memory and, when a file is given, on disk. */
export class StatusStore {
  private run?: Run
  private running = false

  constructor (private readonly file?: string) {
    if (!file) return
    try {
      const saved: unknown = JSON.parse(readFileSync(file, 'utf8'))
      if (record(saved) && typeof saved.startedAt === 'string' && record(saved.accounts)) this.run = saved as unknown as Run
    } catch { /* No earlier results */ }
  }

  begin () {
    this.running = true
    this.run = { startedAt: new Date().toISOString(), accounts: {} }
  }

  account (index: number, links: LinkConfig[], results: RuleResult[], error?: string) {
    if (this.run) this.run.accounts[index] = { rules: hash(links), results, error }
  }

  finish (error?: string) {
    if (this.run) {
      this.run.finishedAt = new Date().toISOString()
      this.run.error = error
    }
    this.running = false
    if (!this.file || !this.run) return
    const temp = this.file + '.' + randomUUID() + '.tmp'
    try {
      writeFileSync(temp, JSON.stringify(this.run) + '\n', { mode: 0o600, flag: 'wx' })
      renameSync(temp, this.file)
    } catch (e) {
      try { unlinkSync(temp) } catch { /* Nothing was written */ }
      console.error('Could not save the sync results:', (e as NodeJS.ErrnoException).code)
    }
  }

  /** The latest results, only for the accounts whose rules have not changed since */
  view (config?: Config) {
    const accounts = (config?.users ?? []).map((user, index) => {
      const account = this.run?.accounts[index]
      return account && account.rules === hash(user.personLinks) ? { error: account.error, results: account.results } : null
    })
    return {
      running: this.running, startedAt: this.run?.startedAt, finishedAt: this.run?.finishedAt, error: this.run?.error, accounts
    }
  }
}

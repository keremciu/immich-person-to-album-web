import cron, { ScheduledTask } from 'node-cron'
import path from 'path'
import { ConfigStore, connection, defaultSchedule } from './config'
import { PersonToAlbum } from './function'
import { editor } from './editor'
import { StatusStore } from './status'

const password = process.env.CONFIG_UI_PASSWORD
if (password && process.env.CONFIG) throw new Error('Choose either inline CONFIG or the writable configuration editor, not both')
const store = new ConfigStore(undefined, process.env.CONFIG, Boolean(password))
const status = new StatusStore(process.env.CONFIG ? undefined : path.join(path.dirname(store.file), 'status.json'))

async function sync () {
  const config = store.current
  if (!config) return
  console.log('Starting sync:', new Date().toISOString())
  status.begin()
  const pingUrl = config.immichServer + '/api/server/ping'
  try {
    const response = await fetch(pingUrl)
    if (!response.ok || (await response.json()).res !== 'pong') throw new Error('Unexpected ping response')
  } catch (e) {
    const reason = e instanceof Error ? e.message : 'Ping failed'
    console.error(`Cannot reach Immich at ${pingUrl} from this container:`, reason)
    status.finish(`Cannot reach Immich from this container: ${reason}`)
    return
  }
  for (const [index, user] of config.users.entries()) {
    try {
      const results = await new PersonToAlbum(connection(config.immichServer, user.apiKey)).sync(user.personLinks)
      status.account(index, user.personLinks, results)
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Immich request failed'
      console.error('Account sync failed:', message)
      status.account(index, user.personLinks, [], message)
    }
  }
  status.finish()
  console.log('Waiting for next scheduled task...')
}

let running = false
function run () {
  if (running || !store.current) return false
  running = true
  void sync().finally(() => { running = false })
  return true
}

let task: ScheduledTask | undefined
let activeSchedule: string | undefined
function schedule () {
  if (!store.current) return
  const expression = store.current.schedule || defaultSchedule
  if (activeSchedule === expression) return
  task?.destroy()
  task = cron.schedule(expression, () => { run() })
  activeSchedule = expression
}

if (password) {
  editor(store, password, schedule, run, status).listen(3000, () => console.log('Configuration editor listening on port 3000'))
}
process.on('SIGTERM', () => process.exit(0))
schedule()
run()

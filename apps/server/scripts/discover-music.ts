import { scoutByContext, scoutTrending } from '../src/music/scout'

const topic = process.argv.slice(2).join(' ').trim()
const result = topic ? await scoutByContext(topic, [], 3) : await scoutTrending()
console.log(JSON.stringify(result, null, 2))
if (!result.added.length) process.exitCode = 1

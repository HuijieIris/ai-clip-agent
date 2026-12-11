import { library } from '../src/music/library'
import { seedMusic } from '../src/music/provider'

const added = await seedMusic()
const tracks = library.all().filter(track => !track.removed && track.origin)
console.log(`新增 ${added} 首，开放曲库共 ${tracks.length} 首，其中 ${tracks.filter(track => track.metadata?.analysis_status === 'ready').length} 首已分析。`)
if (tracks.length < 30) process.exitCode = 1

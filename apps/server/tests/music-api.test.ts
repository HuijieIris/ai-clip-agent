import {test,expect} from 'bun:test'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
test('音乐API：真实合成库可读取、LLM引用受限与缓存、上传检测、配置范围校验',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'music-api-'))
 const service=join(import.meta.dir,'../src/music/service.ts'),store=join(import.meta.dir,'../src/store.ts')
 const script=`
 const {musicRoutes,resolveBgm}=await import(${JSON.stringify(service)});const {projects,UPLOAD_DIR}=await import(${JSON.stringify(store)});
 delete process.env.MOTIONGIT_API_KEY;
 const assert=(v,m)=>{if(!v)throw Error(m)};
 musicRoutes.onError((error,c)=>c.json({error:error.message},error.status??500));
 const res=await musicRoutes.request('/library'),library=await res.json();assert(library.length===3,'缺少真实素材');
 assert((await Bun.file(UPLOAD_DIR+'/'+library[0].url.split('/').pop()).arrayBuffer()).byteLength>100000,'没有实际音频');
 projects.put({id:'p',transcript:[{id:'a',start:0,end:3000,text:'机器人正在进入工厂'}],duration:3000,fileName:'test.mp4',brand:{channelId:'technology'},clips:[{id:'c',start:0,end:3000,title:'机器人应用',subtitles:[{id:'a',start:0,end:3000,text:'机器人正在进入工厂'}],operations:[],replacements:[],status:'draft'}]});
 let calls=0;const mock=Bun.serve({port:0,hostname:'127.0.0.1',async fetch(req){
  calls++;
  const body=await req.json(), {input}=JSON.parse(body.messages[1].content);
  const result=input.candidates_json
    ? {best:{id:input.candidates_json[0].id,start_sec:0,volume:.2,fade_in:.5,fade_out:.5,reason:'适合人声'},
       alternatives:input.candidates_json.slice(1,3).map(t=>({id:t.id,reason:'备选'})),fallback_to_generate:false}
    : {mood:['平稳'],energy:.3,bpm_range:[65,110],genre:[],vocal:'none',structure_hint:'平稳',need_beat_sync:false,
       clap_query_en:'calm music',musicgen_prompt_en:'quiet',reason:'科技口播'};
  if (!input.candidates_json) assert(input.speechRate>0,'未统计语速');
  return Response.json({choices:[{message:{content:JSON.stringify(result)}}]})
 }});
 process.env.HIGHLIGHT_API_KEY='test';process.env.MUSIC_API_KEY='music-test';process.env.MUSIC_BASE_URL='http://127.0.0.1:'+mock.port;process.env.HIGHLIGHT_BASE_URL='http://127.0.0.1:'+mock.port;
 const r=await musicRoutes.request('/recommend/p/c',{method:'POST'});assert(r.ok,await r.text());
 const cached=await(await musicRoutes.request('/recommend/p/c',{method:'POST'})).json();assert(cached.tracks.length===3&&calls===2,'未缓存或候选不实');
 const saved=await(await musicRoutes.request('/recommend/p/c')).json();assert(saved.mode==='rule'&&!saved.stale&&saved.revision===0,'未保存推荐版本');
 const force = body => musicRoutes.request('/recommend/p/c',{method:'POST',body:JSON.stringify(body)});
 assert((await force({force:'true'})).status===400,'接受了无效的 force');
 const refreshed=await (await force({force:true})).json();
 assert(calls===4&&refreshed.best.id!==cached.best.id&&refreshed.alternatives.length===2,'强制推荐未重算或未替换首选');
 assert(refreshed.tracks.slice(1).every(track=>track.metadata && 'chorus_start' in track.metadata),'备选缺少副歌起点元数据');
 const reopened=await (await force({force:false})).json();
 assert(calls===4&&reopened.best.id===refreshed.best.id,'普通请求未复用更新后的缓存');
 const settings={enabled:true,trackId:library[0].id,volume:.2,sourceIn:0,start:0,end:3000,fadeIn:100,fadeOut:100,ducking:true};assert(resolveBgm(settings,3000)?.file,'无法解析真实素材');
 let rejected=false;try{resolveBgm({...settings,end:9000},3000)}catch{rejected=true}assert(rejected,'未校验范围');
 const bad=new FormData();bad.append('file',new File(['invalid'],'bad.wav'));assert((await musicRoutes.request('/upload',{method:'POST',body:bad})).status===400,'假音频被接受');
 const data=new FormData();data.append('file',new File([await Bun.file(UPLOAD_DIR+'/'+library[0].url.split('/').pop()).arrayBuffer()],'my-track.wav',{type:'audio/wav'}));const upload=await musicRoutes.request('/upload',{method:'POST',body:data}),track=await upload.json();assert(upload.ok&&track.duration>60000&&track.bpm===0,'上传音频不真实');
 mock.stop(true);console.log('ok');
 `
 try{const child=Bun.spawn(['bun','-e',script],{env:{...process.env,APP_DATA_DIR:dir,MUSIC_AUTO_REFILL:"0",MUSIC_AUTO_DISCOVER: "0", MUSIC_LEGACY_FALLBACK:"1"},stdout:'pipe',stderr:'pipe'});const [out,err,code]=await Promise.all([new Response(child.stdout).text(),new Response(child.stderr).text(),child.exited]);expect({code,err}).toEqual({code:0,err:''});expect(out).toContain('ok')}finally{rmSync(dir,{recursive:true,force:true})}
},15000)

test('音频服务降级、重复导入补分析、曲库筛选和删除保留渲染文件', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'music-catalog-'))
  const service = join(import.meta.dir, '../src/music/service.ts')
  const store = join(import.meta.dir, '../src/store.ts')
  const script = `
  const trackService = await import(${JSON.stringify(service)})
  const { UPLOAD_DIR } = await import(${JSON.stringify(store)})
  const { musicRoutes, resolveBgm } = trackService
  const { existsSync } = await import('node:fs')
  const assert = (ok, label) => { if (!ok) throw Error(label) }
  let online = false
  const vectors = new Set()
  const mock = Bun.serve({ port: 0, hostname: '127.0.0.1', async fetch(req) {
    const path = new URL(req.url).pathname
    if (!online) return new Response(null, { status: 503 })
    if (path === '/analyze' || path === '/embed/audio') {
      const body = await req.json()
      assert(body.file_path.startsWith(UPLOAD_DIR + '/') && existsSync(body.file_path), '音频未保存')
    }
    if (path === '/analyze') return Response.json({
      duration_sec: 64, bpm: 112, key: 'C major', energy: .4, mood: ['calm'], genre: ['electronic'],
      chorus_start_sec: 3, chorus_end_sec: 18, chorus_method: 'energy_peak',
    })
    if (path === '/embed/audio') return Response.json({ embedding: [1, 0], dimension: 2, model_id: 'test' })
    if (path.startsWith('/index/tracks/')) {
      if (req.method === 'DELETE') { vectors.delete(path); return new Response(null, { status: 204 }) }
      const body = await req.json()
      assert(body.model_id === 'test' && body.embedding.length === 2, '索引参数无效')
      vectors.add(path)
      return Response.json({ indexed_at: '2026-01-01T00:00:00Z' })
    }
    return new Response(null, { status: 404 })
  } })
  process.env.AUDIO_AI_URL = 'http://127.0.0.1:' + mock.port
  const library = await (await musicRoutes.request('/library')).json()
  const fixture = await Bun.file(UPLOAD_DIR + '/' + library[0].url.split('/').pop()).arrayBuffer()
  const upload = async () => {
    const body = new FormData()
    body.set('file', new File([fixture], 'track.wav'))
    const res = await musicRoutes.request('/upload', { method: 'POST', body })
    assert(res.ok, '上传失败')
    return res.json()
  }
  const pending = await upload()
  assert(pending.metadata.analysis_status === 'pending' && pending.metadata.index_status === 'pending', '降级状态错误')
  online = true
  const track = await upload()
  assert(track.id === pending.id && track.bpm === 112 && track.metadata.chorus_start === 3000, '重复导入未补分析')
  assert(track.metadata.index_status === 'ready' && vectors.size === 1 && !track.file_path, '索引状态或公开字段错误')
  const endpoint = '/library/' + track.id
  const patch = await musicRoutes.request(endpoint, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ hot_score: 72, trend_tags: [' launch ', 'launch'] }),
  })
  const edited = await patch.json()
  assert(patch.ok && edited.metadata.hot_score === 72 && edited.metadata.trend_tags.length === 1, '标签更新失败')
  const filtered = await (await musicRoutes.request('/library?q=track&source=user&tag=launch')).json()
  assert(filtered.length === 1 && filtered[0].id === track.id, '筛选或去重失败')
  online = false
  assert((await musicRoutes.request(endpoint, { method: 'DELETE' })).status === 204, '离线删除失败')
  const active = await (await musicRoutes.request('/library?source=user')).json()
  assert(active.length === 0, '删除曲目仍可被选用')
  online = true
  await musicRoutes.request(endpoint, { method: 'DELETE' })
  assert(!vectors.size, '删除重试未清除向量')
  const settings = { enabled: true, trackId: track.id, volume: .2, sourceIn: 0, start: 0, end: 3000, fadeIn: 100, fadeOut: 100, ducking: true }
  assert(existsSync(resolveBgm(settings, 3000).file), '历史成片丢失音频')
  mock.stop(true)
  console.log('catalog ok')
  `
  try {
    const child = Bun.spawn([process.execPath, '-e', script], {
      env: { ...process.env, APP_DATA_DIR: dir, MUSIC_AUTO_REFILL: "0", MUSIC_AUTO_DISCOVER: "0", MUSIC_LEGACY_FALLBACK: "1" }, stdout: 'pipe', stderr: 'pipe',
    })
    const [out, err, code] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
    ])
    expect({ code, err }).toEqual({ code: 0, err: '' })
    expect(out).toContain('catalog ok')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}, 15000)

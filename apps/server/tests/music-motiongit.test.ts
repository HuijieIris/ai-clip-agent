import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('MotionGit 合并配额、缓存、试听和显式选用走各自接口', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'music-motiongit-'))
  const music = join(import.meta.dir, '../src/music')
  const script = `
    const { findMotionGit, previewMotionGit, prepareMotionGit } = await import(${JSON.stringify(join(music,'motiongit.ts'))});
    const { mixRecommendations } = await import(${JSON.stringify(join(music,'mix-recommendations.ts'))});
    const { resolveBgm } = await import(${JSON.stringify(join(music,'service.ts'))});
    const { createHash } = await import('node:crypto');
    const check = (ok, msg) => { if (!ok) throw Error(msg) };
    const audio = Buffer.alloc(44 + 3 * 16000);
    audio.write('RIFF'); audio.writeUInt32LE(audio.length - 8, 4); audio.write('WAVEfmt ', 8);
    audio.writeUInt32LE(16, 16); audio.writeUInt16LE(1, 20); audio.writeUInt16LE(1, 22);
    audio.writeUInt32LE(8000, 24); audio.writeUInt32LE(16000, 28); audio.writeUInt16LE(2, 32);
    audio.writeUInt16LE(16, 34); audio.write('data', 36); audio.writeUInt32LE(audio.length-44, 40);
    const sha = createHash('sha256').update(audio).digest('hex');
    const calls = [];
    let remaining = 8;
    globalThis.fetch = async (url, options) => {
      const u = new URL(url); calls.push(u.pathname + u.search);
      if (u.hostname === 'motiongit-private.0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com') {
        check(!new Headers(options.headers).has('Authorization'), 'credential forwarded to media storage');
        return new Response(audio,{headers:{'Content-Type':'audio/wav'}});
      }
      check(u.origin === 'https://motiongit.cn', 'unexpected remote');
      if (u.pathname.endsWith('/capabilities')) return Response.json({ models: [{ id:'licensed-music', status:'ready' }] });
      check(new Headers(options.headers).get('Authorization') === 'Bearer test-motiongit', 'missing scoped auth');
      if (u.pathname.endsWith('/usage')) return Response.json({ free_material_requests: { remaining_today: remaining } });
      if (u.pathname.endsWith('/search')) {
        check(u.searchParams.get('min_duration') === '2', 'duration units');
        return Response.json({ results:[{ id:'fixture', title:'远端曲目', source_ref:'fixture-reference',
          expires_at:Math.floor(Date.now()/1000)+600, duration_s:3, sha256:sha, preview_sha256:sha,
          attribution:{artist:'Test Artist'}, license:{name:'CC BY',url:'https://example.com/license'},
          music:{types:['technology'],moods:['calm'],voiceover:'preferred',vocals:'none'} }] });
      }
      if (u.pathname.endsWith('/select')) {
        check(JSON.parse(options.body).source_ref === 'fixture-reference', 'source ref');
        return Response.json({ id:'ast_fixture', rights:{scope:'fixture'} },{status:201});
      }
      if (u.searchParams.get('mode') === 'preview')
        return new Response(null,{status:307,headers:{Location:'https://motiongit-private.0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com/catalog/fixture'}});
      if (u.pathname.endsWith('/download'))
        return new Response(audio,{headers:{'Content-Type':'audio/wav'}});
      throw Error(u.pathname);
    };
    const tags={seconds:2,type:'technology',mood:'calm',energy:'low',hasVoice:true};
    const remote = await findMotionGit(tags,'p:c');
    await findMotionGit(tags,'p:c');
    check(remote.length===1 && calls.filter(x=>x.includes('/search')).length===1 && !calls.some(x=>x.endsWith('/select')), 'search or cache');
    const locals=['甲','乙','丙'].map((name,index)=>({id:'local'+index,name,source:'内置曲库',metadata:{title:name},reason:'本地'}));
    const localResult={tracks:locals,best:{id:'local0'},alternatives:[],brief:null};
    const mixed=mixRecommendations(localResult,locals,remote,2000);
    check(mixed.tracks.length===3 && mixed.tracks.filter(t=>t.source==='MotionGit').length===1, 'source mix');
    const id=remote[0].track.id;
    check((await previewMotionGit(id)).ok && !calls.some(x=>x.endsWith('/select')), 'preview changed selection');
    const chosen=await prepareMotionGit(id,'p:c');
    const repeated=await prepareMotionGit(id,'p:c');
    check(chosen.id===repeated.id && calls.filter(x=>x.endsWith('/select')).length===1 && chosen.source==='MotionGit', 'selection not idempotent');
    const mix=resolveBgm({enabled:true,trackId:chosen.id,volume:.2,sourceIn:0,start:0,end:2000,fadeIn:0,fadeOut:0,ducking:true},2000);
    check(await Bun.file(mix.file).exists(), 'render asset missing');
    remaining=0;
    const empty=await findMotionGit(tags,'p:other');
    check(empty.length===0 && calls.filter(x=>x.includes('/search')).length===1 &&
      mixRecommendations(localResult,locals,empty,2000).tracks.length===3, 'quota fallback');
  `
  try {
    const child = Bun.spawn([process.execPath, '-e', script], {
      env: { ...process.env, APP_DATA_DIR: dir, MUSIC_LIBRARY_DIR: join(dir,'assets'), MOTIONGIT_API_KEY:'test-motiongit' },
      stdout: 'pipe', stderr: 'pipe',
    })
    const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()])
    expect({ code, stderr }).toEqual({ code: 0, stderr: '' })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

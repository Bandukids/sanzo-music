import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {studioBridge,studioOverrides} from '../cli/lib/colab.mjs';
import {Client} from '../cli/lib/client.mjs';
import {initializeMedia} from '../server/file-bucket.mjs';
import {selfHostedStorage} from '../server/self-hosted-storage.mjs';
import {serveApi} from '../server/site-api.mjs';
import {createInvite} from '../server/auth.mjs';

const json=body=>Response.json(body);
const audio=new Uint8Array([73,68,51,0,0,1,2,3,4,5]);
const gatewayKey='local-demo-key-only';
async function fixture(t) {
  const dir=await mkdtemp(join(tmpdir(),'sanzo-studio-'));
  const media=join(dir,'media');
  const env=await selfHostedStorage({DATA_DIR:join(dir,'state'),MEDIA_ROOT:media,MEDIA_STORAGE_ID:await initializeMedia(media)});
  t.after(async()=>{await env.runtime.dispose();await rm(dir,{recursive:true,force:true,maxRetries:3});});
  env.RUNNINGHUB_CN_API_KEY='test-cn';
  env.DEEPSEEK_API_KEY='test-ds';
  const stats={hub:0,wakes:0,runs:0,state:'COLD',song:'running'};
  const upstream=async url=>{
    if (url==='https://api.deepseek.com/chat/completions') return json({choices:[{finish_reason:'stop',message:{content:'{"duration":90,"bpm":93}'}}]});
    if (url.endsWith('/ai-app/run')) return json({code:0,data:{taskId:'hub-'+(++stats.hub)}});
    if (url.endsWith('/openapi/v2/query')) return json({status:'RUNNING'});
    throw Error('unexpected remote API');
  };
  const local=async (target,init)=>{
    assert.equal(target.origin,'http://127.0.0.1:8788');
    assert.equal(init.redirect,'manual');
    assert.equal(new Headers(init.headers).get('Authorization'),'Bearer '+gatewayKey);
    assert.equal(new Headers(init.headers).has('Cookie'),false);
    switch (target.pathname) {
      case '/v1/workflows':return json({data:[{slug:'ace-step-15-xl',runnable:true},{slug:'yue2-text2music',runnable:true}]});
      case '/v1/runner/status':return json({state:stats.state,has_live_gpu:stats.state==='READY',busy:false});
      case '/v1/runner/wake':stats.wakes++;return json({state:'ALLOCATING'});
      case '/v1/workflows/ace-step-15-xl/run':
        stats.runs++;
        stats.last=JSON.parse(init.body);
        if (stats.timeout) throw Error('test network timeout');
        return json({id:'job-demo'});
      case '/v1/jobs/job-demo':return json({id:'job-demo',state:stats.song,outputs:[{id:'gal-audio',kind:'audio',mime:'audio/mpeg',url:'https://ignored.invalid/audio'}]});
      case '/v1/files/gal-audio':return new Response(audio);
      default:throw Error('unexpected local path');
    }
  };
  const transport=async (target,init)=>{
    if (target.hostname==='127.0.0.1') return local(target,init);
    assert.equal(target.origin,'https://sanzomusic.com');
    assert.ok(!JSON.stringify([...new Headers(init.headers)]).includes(gatewayKey));
    return serveApi(new Request(target,init),env,{}, {client:'127.0.0.1',fetchImpl:upstream});
  };
  async function login(role) {
    const invite=await createInvite(env.DB,role+'@example.test',{role});
    const result=await transport(new URL('https://sanzomusic.com/api/auth/accept'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:invite.token,password:'test-only-password'})});
    assert.ok(result.ok);
    return new Client({fetchImpl:transport,cookie:result.headers.get('set-cookie').split(';')[0]});
  }
  const client=await login('admin');
  const connect=()=>studioBridge({client,progress(){}},gatewayKey);
  const bridge=connect();
  await bridge.check();
  const submit=async (key,model='ace-step',api=client)=>(await api.request('/api/generations',{method:'POST',
    data:{model,requestKey:'sanzo-integration-'+key,title:'回声',styles:'jazz',lyrics:'雨落长街',language:'zh',requestedBpm:98}})).job;
  const get=async id=>(await client.request('/api/generations/'+id)).job;
  return {bridge,connect,env,client,submit,stats,get,login};
}

test('cold first song stays on RunningHub, then a single personal slot takes new songs and saves MP3 once', async t=>{
  const {bridge,connect,env,client,submit,stats,get}=await fixture(t);
  await bridge.tick();
  assert.equal(stats.wakes,0);
  const first=await submit('one');
  assert.equal(first.taskId,'hub-1');
  assert.equal((await submit('one')).id,first.id);
  await bridge.tick();
  await bridge.tick();
  assert.equal(stats.wakes,1);
  stats.state='READY';
  await bridge.tick();
  const [a,b]=await Promise.all([submit('two'),submit('three')]);
  const studio=a.taskId?b:a;
  assert.equal(studio.status,'queued');
  assert.equal(stats.hub,2);
  assert.equal((await get(first.id)).taskId,'hub-1');
  await Promise.all([bridge.tick(),bridge.tick()]);
  assert.equal(stats.runs,1);
  assert.equal(stats.last.idempotency_key,'sanzo-'+studio.id);
  assert.equal(stats.last.auto_wake,false);
  assert.equal(stats.last.overrides['94.duration'],90);
  assert.equal(stats.last.overrides['98.seconds'],90);
  assert.equal(stats.last.overrides['94.bpm'],98);
  const active=await get(studio.id);
  assert.equal(active.status,'running');
  assert.equal(active.taskId,null);
  assert.equal(active.input.routingAttempts,undefined);
  const resumed=connect();
  await resumed.check();
  stats.song='done';
  await resumed.tick();
  await resumed.tick();
  const result=await get(studio.id);
  assert.equal(result.status,'succeeded');
  assert.equal(result.assetId,'music-'+result.id);
  assert.equal(stats.runs,1);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) n FROM assets').first()).n,1);
  const r=await client.request(result.audioURL,{raw:true});
  assert.deepEqual(new Uint8Array(await r.arrayBuffer()),audio);
  await resumed.stop();
  assert.equal((await submit('four')).taskId,'hub-3');
});

test('ambiguous local submission is never repeated or billed to RunningHub',async t=>{
  const {bridge,submit,stats,get}=await fixture(t);
  stats.state='READY';stats.timeout=true;
  await bridge.tick();
  const job=await submit('timeout');
  await bridge.tick();
  await bridge.tick();
  assert.equal((await get(job.id)).status,'unknown');
  assert.equal((await submit('timeout')).id,job.id);
  assert.equal(stats.runs,1);
  assert.equal(stats.hub,0);
  assert.equal((await submit('later')).taskId,'hub-1');
});

test('other owners, expired sessions, missing workflows and stale offers stay isolated',async t=>{
  const {bridge,client,submit,stats,login,env}=await fixture(t);
  const other=await login('user');
  await assert.rejects(studioBridge({client:other,progress(){}},gatewayKey).tick(),e=>e.status===403);
  stats.state='READY';
  await bridge.tick();
  assert.equal((await submit('other','ace-step',other)).taskId,'hub-1');
  assert.equal((await submit('missing','minimax-music')).taskId,'hub-2');
  const job=await submit('offer');
  assert.equal(job.taskId,null);
  await env.DB.prepare("UPDATE generations SET updated_at='2020-01-01' WHERE id=?").bind(job.id).run();
  assert.equal((await client.request('/api/generations/'+job.id+'/sync',{method:'POST',data:{}})).job.status,'failed');
  await bridge.tick();
  assert.equal(stats.runs,0);
  await bridge.stop();
  assert.equal((await submit('after')).taskId,'hub-3');
});

test('local song overrides keep model-specific inputs, duration and MP3 format',()=>{
  const base={id:'a15678fb-4277-49c3-918b-33dd10ec270f',fields:{duration:'120',styles:'piano',lyrics:'海'}};
  const yue=studioOverrides({...base,model:'yue2'});
  assert.equal(yue['33:37.value'],'海');
  assert.equal(yue['10.format'],'mp3');
  assert.equal(yue['33:25.max_duration'],120);
  const mini=studioOverrides({...base,model:'minimax-music'});
  assert.equal(mini['37:13.caption'],'piano');
  assert.equal(mini['37:13.max_duration'],120);
  assert.throws(()=>studioOverrides({...base,model:'seedvc-song'}));
});

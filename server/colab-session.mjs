import {DataStore} from './data-store.mjs';
import {MAX_AUDIO, readAudio, saveAudio} from './generation-audio.mjs';

// Only a live, interactive CLI session may take work. Restarting the site loses
// readiness, never the provider assignment of a job that was already claimed.
const sessions = new WeakMap();
const supported = new Set(['ace-step','minimax-music','yue2']);
const freshness = 18000;
const json = (data,status=200) => Response.json(data,{status,headers:{'Cache-Control':'no-store'}});
const fail = (message,status=400) => json({error:{message}},status);
const validId = id => typeof id === 'string' && /^[0-9a-f-]{36}$/.test(id);
const remoteId = id => typeof id === 'string' && /^job-[a-zA-Z0-9_-]{1,90}$/.test(id);

export function studioSession(env, owner, model) {
  const session = sessions.get(env)?.get(owner);
  if (session && session.until > Date.now() && session.models.includes(model)) return session;
}

export async function offerStudio(sql, id, owner, planned, session) {
  // The conditional UPDATE serializes admission even when two songs finish
  // planning together. Only one active slot per personal GPU.
  const result = await sql(`UPDATE generations SET provider='colabstudio',input=?,task_id=?,status='queued',updated_at=?
    WHERE id=? AND owner=? AND status='planning' AND NOT EXISTS (
      SELECT 1 FROM generations WHERE owner=? AND provider='colabstudio' AND status IN ('queued','running')
    )`, JSON.stringify(planned), 'offer:'+session.bridge, new Date().toISOString(), id, owner, owner).run();
  return !!result.meta.changes;
}

export async function refreshStudio(row, sql) {
  const pending = row.status === 'queued';
  if (Date.now() - Date.parse(row.updated_at) < (pending ? 45000 : 55*60000)) return row;
  const error = pending ? '本机未领取任务，请重新连接 ColabStudio 后再试。'
    : 'ColabStudio 任务状态待核对，请检查本机任务记录。不会自动重发。';
  await sql(`UPDATE generations SET status=?,error=?,updated_at=? WHERE id=? AND owner=?
    AND status=? AND task_id=? AND updated_at=? AND lease_until<?`, pending?'failed':'unknown',
    error,new Date().toISOString(),row.id,row.owner,row.status,row.task_id,row.updated_at,Date.now()).run();
  return sql('SELECT * FROM generations WHERE id=? AND owner=?',row.id,row.owner).first();
}

async function poll(env,sql,owner,data,fields) {
  const {bridge,state,models} = data;
  if (!['cold','warming','ready','drain','stop'].includes(state) || !Array.isArray(models)
      || models.length>supported.size || !models.every(model=>supported.has(model))) return fail('本机会话参数无效。');
  if (!sessions.has(env)) sessions.set(env,new Map());
  const users = sessions.get(env);
  const last = users.get(owner);
  if (last && last.until>Date.now() && last.bridge!==bridge) return fail('当前账号已连接另一台设备。',409);
  if (state==='stop') {
    users.delete(owner);
    return json({stopped:true});
  }
  const wake = state==='cold' && last?.bridge===bridge && last.until>Date.now() && last.wake===true;
  users.set(owner,{bridge,models,state,ready:state==='ready',cold:state==='cold',until:Date.now()+freshness});
  const row = await sql(`SELECT * FROM generations WHERE owner=? AND provider='colabstudio'
    AND status IN ('queued','running') LIMIT 1`,owner).first();
  if (!row) return json({wake});
  if ((await refreshStudio(row,sql)).status!==row.status) return json({wake:false});
  if (row.task_id.startsWith('job:'+bridge+':')) {
    return json({active:{id:row.id,remote:row.task_id.split(':')[2]}});
  }
  if (row.task_id!=='offer:'+bridge || !['ready','drain'].includes(state)) return json({wake:false});
  const input = JSON.parse(row.input);
  if (!models.includes(input.model)) return json({wake:false});
  const claim = await sql(`UPDATE generations SET status='running',task_id=?,updated_at=?
    WHERE id=? AND owner=? AND status='queued' AND task_id=?`,
    'claim:'+bridge,new Date().toISOString(),row.id,owner,row.task_id).run();
  // A lost reply cannot authorize a second submission. The claim will expire
  // as unknown and the owner can check the local job ledger.
  return json(claim.meta.changes ? {job:{id:row.id,model:input.model,fields:fields(input)}} : {});
}

async function complete(request,env,sql,owner,id,bridge) {
  const row = await sql("SELECT * FROM generations WHERE owner=? AND id=? AND provider='colabstudio'",owner,id).first();
  if (!row || !row.task_id?.startsWith('job:'+bridge+':')) return fail('任务不存在。',404);
  if (row.status==='succeeded') return json({saved:true});
  if (request.headers.get('content-type')!=='audio/mpeg' || !request.body) return fail('仅接受 MP3 音频。');
  const now=Date.now();
  const lock=await sql(`UPDATE generations SET lease_until=? WHERE owner=? AND id=? AND task_id=?
    AND status='running' AND lease_until<?`,now+120000,owner,id,row.task_id,now).run();
  if (!lock.meta.changes) return fail('任务已结束或正在保存。',409);
  try {
    const input=JSON.parse(row.input);
    const asset=await saveAudio({env,sql,row,input,store:new DataStore(env.DB),format:'mp3',
      load:()=>readAudio(new Response(request.body,{headers:request.headers}))});
    await sql(`UPDATE generations SET status='succeeded',asset_id=?,error=NULL,updated_at=?
      WHERE id=? AND owner=?`,asset,new Date().toISOString(),id,owner).run();
    return json({saved:true});
  } catch {
    await sql('UPDATE generations SET error=? WHERE id=? AND owner=?','音频保存失败，请检查格式、空间或云盘连接。',id,owner).run();
    return fail('保存失败。请保留本机作品，勿重新生成。',503);
  } finally {
    await sql('UPDATE generations SET lease_until=0 WHERE owner=? AND id=?',owner,id).run();
  }
}

export async function handleStudio(request, env, user, fields) {
  if (user?.role!=='admin') return fail('仅管理员本人可连接个人算力。',403);
  if (request.method==='GET' && new URL(request.url).pathname==='/api/colab/status') {
    const live=sessions.get(env)?.get(user.id);
    const expires=live?.until-Date.now();
    if (!(expires>0)) return json({state:'offline'});
    const active=await env.DB.prepare("SELECT 1 FROM generations WHERE owner=? AND provider='colabstudio' AND status IN ('queued','running') LIMIT 1").bind(user.id).first();
    return json({state:active?'busy':live.state,models:live.models});
  }
  if (request.method!=='POST') return fail('请使用 POST。',405);
  const path=new URL(request.url).pathname;
  const sql=(query,...args)=>env.DB.prepare(query).bind(...args);
  const owner=user.id;
  const bridge=request.headers.get('x-sanzo-bridge');
  if (!bridge || !/^[a-f0-9]{32}$/.test(bridge)) return fail('会话标识无效。');
  const upload=/^\/api\/colab\/([a-f0-9-]{36})\/audio$/.exec(path);
  if (upload) {
    if (Number(request.headers.get('content-length'))>MAX_AUDIO) return fail('音频超过 32 MB。',413);
    return complete(request,env,sql,owner,upload[1],bridge);
  }
  if (!request.headers.get('content-type')?.startsWith('application/json')) return fail('请使用 JSON。');
  if (Number(request.headers.get('content-length'))>2048) return fail('请求过大。',413);
  let data;
  try {
    const reader=request.body.getReader(), decoder=new TextDecoder();
    let text='', size=0;
    while (true) {
      const {value,done}=await reader.read();
      if (done) break;
      if ((size+=value.length)>2048) {await reader.cancel();return fail('请求过大。',413);}
      text+=decoder.decode(value,{stream:true});
    }
    data=JSON.parse(text+decoder.decode());
  } catch { return fail('请求格式无效。'); }
  if (path==='/api/colab/poll') return poll(env,sql,owner,{...data,bridge},fields);
  if (path!=='/api/colab/report' || !validId(data?.id)) return fail('任务标识无效。');
  const {id,remote,state}=data;
  const stamp=new Date().toISOString();
  if (state==='accepted' && remoteId(remote)) {
    const task='job:'+bridge+':'+remote;
    const updated=await sql(`UPDATE generations SET task_id=?,updated_at=? WHERE id=? AND owner=?
      AND provider='colabstudio' AND status='running' AND task_id IN (?,?)`,task,stamp,id,owner,'claim:'+bridge,task).run();
    return updated.meta.changes ? json({ok:true}) : fail('任务已结束或归属不匹配。',409);
  }
  if (!['unknown','failed'].includes(state) || (remote!==undefined && !remoteId(remote))) return fail('任务状态无效。');
  const error = state==='unknown'?'提交状态未确认，请核对 ColabStudio 记录。不会自动重发。':'ColabStudio 未完成生成，请在本机查看详情。';
  const updated=await sql(`UPDATE generations SET status=?,error=?,updated_at=? WHERE owner=? AND id=?
    AND provider='colabstudio' AND status='running' AND task_id=? AND lease_until<?`,
    state,error,stamp,owner,id,remote?'job:'+bridge+':'+remote:'claim:'+bridge,Date.now()).run();
  if (updated.meta.changes) sessions.get(env)?.delete(owner);
  return updated.meta.changes ? json({ok:true}) : fail('任务状态不匹配。',409);
}

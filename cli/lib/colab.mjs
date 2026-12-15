import {createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {CliError, number} from './errors.mjs';
import {Client} from './client.mjs';
import {secret} from './io.mjs';

const workflows = {
  'ace-step':'ace-step-15-xl',
  'minimax-music':'minimax-music-3',
  yue2:'yue2-text2music'
};
const maxBytes=32*1024*1024;
const localOrigin='http://127.0.0.1:8788/v1/';
const checkJob = id => typeof id==='string' && /^job-[a-zA-Z0-9_-]{1,90}$/.test(id);

// Keep these node IDs local. The website can send song fields, never arbitrary
// ComfyUI graphs, file paths, GPU options or gateway addresses.
export function studioOverrides({id,model,fields:f}) {
  const seed=parseInt(id.slice(0,8),16);
  const duration=Number(f.duration);
  const lyrics=f.lyrics || '';
  if (!Number.isInteger(duration) || duration<30 || duration>240 || !f.styles) throw new CliError('歌曲参数无效。');
  switch(model) {
    case 'ace-step':
      return {'94.tags':f.styles,'94.lyrics':lyrics,'94.language':f.language,'94.keyscale':f.keyscale,
        '94.timesignature':f.timesignature,'94.bpm':Number(f.bpm),'94.duration':duration,'98.seconds':duration,'109.value':seed};
    case 'minimax-music':
      return {'37:13.caption':f.styles,'37:13.lyrics':lyrics,'37:13.max_duration':duration,'37:38.seed':seed};
    case 'yue2':
      return {'33:36.value':f.styles,'33:37.value':lyrics,'33:25.max_duration':duration,'33:34.seed':seed,
        '33:15.ckpt_name':'yue2_3b_int8_convrot.safetensors','10.format':'mp3','10.format.quality':'V0'};
    default: throw new CliError('不支持该工作流。');
  }
}

async function audioFile(response) {
  if (!response.body || Number(response.headers.get('content-length'))>maxBytes) throw new CliError('结果超过 32 MB。');
  const parts=[];
  let length=0;
  for await (const part of response.body) {
    length+=part.length;
    if (length>maxBytes) throw new CliError('结果超过 32 MB。');
    parts.push(part);
  }
  const bytes=Buffer.concat(parts);
  if (length<3 || (bytes.toString('ascii',0,3)!=='ID3' && !(bytes[0]===255 && (bytes[1]&224)===224))) throw new CliError('本机音频格式无效。');
  return bytes;
}

export function studioBridge(ctx,key) {
  const {signal,client,progress}=ctx;
  // A stable, domain-separated device ID allows an interrupted transfer to
  // resume after restart without sending the gateway key to SANZO.
  const headers={'x-sanzo-bridge':createHash('sha256').update('sanzo-studio-v1:'+key).digest('hex').slice(0,32)};
  const post=(name,data)=>client.request('/api/colab/'+name,{method:'POST',headers,data});
  let models=[], woke=false, pending, previous, disabled=new Set();
  async function local(path,data,raw=false) {
    const timeout=AbortSignal.timeout(raw?60000:data?20000:7000);
    let response;
    try {
      response=await client.fetchImpl(new URL(path,localOrigin),{
        method:data?'POST':'GET',redirect:'manual',signal:signal?AbortSignal.any([signal,timeout]):timeout,
        headers:{Authorization:'Bearer '+key,...(data?{'Content-Type':'application/json'}:{})},
        body:data?JSON.stringify(data):undefined
      });
    } catch { throw new CliError('本机 ColabStudio 网关未响应，请检查 8788 端口。',{code:'STUDIO_OFFLINE'}); }
    if (!response.ok) throw new CliError('ColabStudio 请求失败，HTTP '+response.status+'。',{code:'STUDIO',status:response.status});
    return raw?response:response.json();
  }
  async function check() {
    const list=await local('workflows');
    models=Object.keys(workflows).filter(m=>list.data?.some(w=>w.slug===workflows[m] && w.runnable===true));
    const runner=await local('runner/status');
    return {state:runner.state,models,missing:Object.keys(workflows).filter(m=>!models.includes(m))};
  }
  async function submit(job) {
    if (!Object.hasOwn(workflows,job.model) || !/^[0-9a-f-]{36}$/.test(job.id)) throw new CliError('任务无效。');
    const id=job.id;
    try {
      const result=await local('workflows/'+workflows[job.model]+'/run',{
        overrides:studioOverrides(job),auto_wake:false,wait:false,sign_urls:false,idempotency_key:'sanzo-'+id
      });
      if (!checkJob(result.id)) throw new CliError('未收到任务编号。');
      pending={id,state:'accepted',remote:result.id};
      progress('已提交至本机 '+workflows[job.model]+' · '+result.id);
    } catch (error) {
      disabled.add(job.model);
      pending={id,state:[400,401,403,404,422,429].includes(error.status)?'failed':'unknown'};
      progress('本机提交未确认，请核对 ColabStudio。此模型在本次会话中暂停分流。');
    }
  }
  async function collect({id,remote}) {
    if (!checkJob(remote) || !/^[0-9a-f-]{36}$/.test(id)) throw new CliError('任务编号无效。');
    const job=await local('jobs/'+remote+'?sign_urls=false');
    if (job.id!==remote) throw new CliError('任务编号不匹配。');
    if (['failed','stopped'].includes(job.state)) {
      pending={id,remote,state:'failed'};
      progress('本机任务失败。请在 ColabStudio 查看详情，后续请求恢复 RunningHub。');
      disabled=new Set(models);
    } else if (job.state==='done') {
      const item=job.outputs?.find(o=>o.kind==='audio' && (o.mime==='audio/mpeg' || /\.mp3$/i.test(o.filename)));
      if (!item || !/^[a-zA-Z0-9_-]{1,128}$/.test(item.id)) {
        pending={id,remote,state:'failed'};
        disabled=new Set(models);
        progress('该工作流未输出 MP3，请在本机检查音频。');
        return;
      }
      // Ignore URLs supplied by jobs. Fetch the authenticated file by ID only.
      const body=await audioFile(await local('files/'+item.id,undefined,true));
      await client.request('/api/colab/'+id+'/audio',{method:'POST',body,headers:{...headers,'Content-Type':'audio/mpeg'}});
      progress('音频已保存至 SANZO 素材库。');
    }
  }
  async function report() {
    if (!pending) return;
    await post('report',pending);
    pending=undefined;
  }
  async function tick(draining=false) {
    await report();
    const runner=await local('runner/status');
    const state=draining?'drain':runner.state==='READY' && !runner.busy && runner.has_live_gpu?'ready':
      runner.state==='COLD' && !runner.busy && !woke?'cold':'warming';
    const enabled=models.filter(m=>!disabled.has(m));
    if (state!==previous && enabled.length) {
      progress(state==='ready'?'GPU 已就绪。空闲时接收新歌曲。':state==='drain'?'停止接收新任务，等待当前结果。':
        '新歌暂由 RunningHub 处理。ColabStudio 状态 '+runner.state);
      previous=state;
    }
    const next=await post('poll',{models:enabled,state:enabled.length?state:'drain'});
    if (next.active) await collect(next.active);
    else if (next.job) await submit(next.job);
    else if (state==='cold' && next.wake && !woke && enabled.length) {
      woke=true;
      progress('首单已交给 RunningHub，正在唤醒 ColabStudio。');
      await local('runner/wake',{});
    }
    await report();
    return !!(next.active||next.job);
  }
  function stop() {
    // Even after Ctrl+C, withdraw the routing offer without cancelling the GPU job.
    const site=signal?.aborted ? new Client({cookie:client.cookie,fetchImpl:client.fetchImpl,timeout:4}) : client;
    return site.request('/api/colab/poll',{method:'POST',headers,data:{state:'stop',models:[]},timeoutMs:4000});
  }
  return {check,tick,stop};
}

export async function colabSession(ctx) {
  const start=ctx.command.path==='colab start';
  const minutes=number(ctx.options.minutes??30,'--minutes',{min:1,max:120});
  if (start) {
    const session=await ctx.client.request('/api/auth/session');
    if (session.user?.role!=='admin') throw new CliError('请先使用管理员账号登录 SANZO。');
  }
  const key=(ctx.studioKey || await secret(ctx,ctx.options['key-stdin'],'ColabStudio 网关密钥')).trim();
  if (!/^[!-~]{12,512}$/.test(key)) throw new CliError('网关密钥格式无效。');
  const bridge=studioBridge(ctx,key);
  const info=await bridge.check();
  if (!start) return info;
  if (!info.models.length) throw new CliError('未找到可执行的音乐工作流，请更新 ColabStudio。');
  ctx.progress('个人会话 '+minutes+' 分钟，最多唤醒一次。可用模型 '+info.models.join(', ')+'。按 Ctrl+C 断开。');
  const until=Date.now()+minutes*60000;
  let failures=0;
  try {
    while (!ctx.signal?.aborted && Date.now()<until+55*60000) {
      const draining=Date.now()>=until;
      try {
        const active=await bridge.tick(draining);
        if (draining && !active) break;
        failures=0;
      } catch (error) {
        if (ctx.signal?.aborted || [401,403,409].includes(error.status) || ++failures>=4) throw error;
        ctx.progress('连接中断，稍后重新检查。不会重新提交已领取的任务。');
      }
      await (ctx.sleepImpl || delay)(5000,undefined,{signal:ctx.signal});
    }
  } finally {
    await bridge.stop().catch(()=>{});
    ctx.progress('已断开。请在 ColabStudio 检查 GPU，按需释放实例。');
  }
  return {stopped:true};
}

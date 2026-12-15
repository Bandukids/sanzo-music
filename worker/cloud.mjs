import {preview} from './media.mjs';
import {Readable} from 'node:stream';
import {CloudDB} from './cloud-db.mjs';
import {DriveBucket} from '../server/drive-bucket.mjs';
import {sessionUser} from '../server/auth.mjs';
import {serveApi} from '../server/site-api.mjs';
import {createOperations} from '../server/operations.mjs';
import {syncPending} from '../server/task-sync.mjs';

const unavailable=()=>Response.json({ok:false,error:{message:'服务暂不可用，请稍后重试。'}},{status:503});
const redirect=path=>new Response(null,{status:302,headers:{Location:path}});
function secure(response,id) {
 const headers=new Headers(response.headers);
 headers.set('Cache-Control','private, no-store');
 headers.set('X-Request-ID',id);
 headers.set('X-Content-Type-Options','nosniff');
 headers.set('X-Frame-Options','DENY');
 headers.set('Referrer-Policy','no-referrer');
 headers.set('Cross-Origin-Resource-Policy','same-origin');
 headers.set('Strict-Transport-Security','max-age=31536000');
 return new Response(response.body,{status:response.status,headers});
}

// Workers derives Content-Length from a fixed-size stream, not from user headers.
async function driveFetch(url,init) {
 init={...init,redirect:'manual'};
 if(!(init.body instanceof Readable))return fetch(url,init);
 const {readable,writable}=new FixedLengthStream(Number(init.headers['Content-Length']));
 const pipe=Readable.toWeb(init.body).pipeTo(writable);
 const [response]=await Promise.all([fetch(url,{...init,body:readable}),pipe]);
 return response;
}

export class SanzoSite {
 constructor(ctx,bindings) {
  this.storage=ctx.storage;
  const DB=new CloudDB(ctx.storage);
  const BUCKET=new DriveBucket(JSON.parse(bindings.SANZO_DRIVE_AUTH),driveFetch);
  DB.initialize(bindings.SANZO_BOOTSTRAP);
  const env=this.env={
   DB,BUCKET,ASSETS:bindings.ASSETS,SELF_HOSTED:true,PUBLIC_REGISTRATION:bindings.PUBLIC_REGISTRATION,
   DEEPSEEK_API_KEY:bindings.DEEPSEEK_API_KEY,DEEPSEEK_MODEL:bindings.DEEPSEEK_MODEL,
   RUNNINGHUB_CN_API_KEY:bindings.RUNNINGHUB_CN_API_KEY,RUNNINGHUB_AI_API_KEY:bindings.RUNNINGHUB_AI_API_KEY
  };
  env.OPS=createOperations(env);
  env.OPS.runtime.sync.enabled=true;
 }
 async schedule() {
  const pending=await this.env.DB.prepare("SELECT 1 FROM generations WHERE status IN ('queued','running') AND task_id IS NOT NULL UNION ALL SELECT 1 FROM covers WHERE status IN ('queued','running') AND task_id IS NOT NULL LIMIT 1").first();
  if(pending&&!await this.storage.getAlarm())await this.storage.setAlarm(Date.now()+30000);
 }
 async alarm() {
  const sync=this.env.OPS.runtime.sync;
  Object.assign(sync,{running:true,lastStartedAt:new Date().toISOString()});
  try{
   sync.processed=await syncPending(this.env);
   sync.lastError=null;
   await this.schedule();
  }catch{
   sync.lastError='后台同步失败，将自动重试。';
   await this.storage.setAlarm(Date.now()+300000);
  }finally{Object.assign(sync,{running:false,lastFinishedAt:new Date().toISOString()});}
 }
 async fetch(request) {
  const url=new URL(request.url),path=url.pathname,method=request.method;
  const context={requestId:crypto.randomUUID(),method,path,actorId:null,started:performance.now()};
  const env=this.env;
  try{
   let result;
   if(path==='/healthz'){
    await env.DB.prepare('SELECT 1 FROM sanzo_version').first();
    await env.BUCKET.check();
    await this.schedule();
    result=Response.json({ok:true,host:'cloudflare'});
   }else if(path.startsWith('/api/')){
    result=await serveApi(request,env,context,{client:request.headers.get('cf-connecting-ip')||'unknown'});
    if(method==='POST'&&/^\/api\/(generations|covers)(\/|$)/.test(path))await this.schedule();
   }else if(!['GET','HEAD'].includes(method)){
    result=new Response(null,{status:405});
   }else if(path==='/signin-with-chatgpt'||path==='/signout-with-chatgpt'){
    result=redirect(path==='/signin-with-chatgpt'?'/login/':'/');
   }else if(/^\/(account|admin)(\/|$)/.test(path)){
    const user=await sessionUser(request,env.DB);
    if(!user)result=redirect('/login/?next='+encodeURIComponent(path+url.search));
    else if(path.startsWith('/admin')&&user.role!=='admin')result=new Response(null,{status:403});
    else result=await env.ASSETS.fetch(request);
   }else result=new Response(null,{status:404});
   await env.OPS.recordHttp(context,result);
   return secure(result,context.requestId);
  }catch{
   await env.OPS.record({level:'error',category:'system',action:'request_exception',requestId:context.requestId,message:'云端请求发生异常。',coalesce:true}).catch(()=>{});
   return secure(unavailable(),context.requestId);
  }
 }
}

export default {
 async fetch(request,env) {
  const url=new URL(request.url);
  if(url.origin!==env.PUBLIC_ORIGIN)return new Response(null,{status:421});
  if(!/^\/(api\/|healthz$|(?:account|admin)(?:\/|$)|(?:signin|signout)-with-chatgpt$)/.test(url.pathname)){
   if(url.pathname.startsWith('/voices/')||url.pathname==='/assets/hero-film.mp4')return preview(request,env.ASSETS);
   return env.ASSETS.fetch(request);
  }
  try{return await env.SITE.get(env.SITE.idFromName('sanzo-site-v1')).fetch(request);}
  catch{return secure(unavailable(),crypto.randomUUID());}
 }
};

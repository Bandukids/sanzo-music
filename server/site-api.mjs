import {handleAssistant} from './assistant.mjs';
import {handleLibrary} from './library.mjs';
import {handleStudio} from './colab-session.mjs';
import {handleGenerations,musicFields} from './generations.mjs';
import {handleReleases} from './releases.mjs';
import {handleCovers} from './covers.mjs';
import {handleAuth,sessionUser} from './auth.mjs';
import {DataStore} from './data-store.mjs';
import {handleOperations} from './operations.mjs';
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}});

export async function serveApi(request,env,context,{client,fetchImpl=fetch}) {
 const url=new URL(request.url),headers=new Headers(request.headers);
 for(const name of [...headers.keys()])if(name.startsWith('oai-')||name==='cf-connecting-ip'||name.startsWith('x-forwarded-'))headers.delete(name);
 const user=await sessionUser(request,env.DB);
 context.actorId=user?.id||null;
 const limit=url.pathname.startsWith('/api/auth/')||url.pathname.startsWith('/api/admin/')?8192:url.pathname==='/api/assistant'?42000:url.pathname.startsWith('/api/state/')?1500000:url.pathname.startsWith('/api/generations')?210000:104857600;
 if(Number(headers.get('content-length'))>limit)return json({error:{message:'请求内容过大。'}},413);
 if(url.pathname==='/api/admin/operations'||url.pathname.startsWith('/api/admin/operations/'))return await handleOperations(request,env,user);
 if(url.pathname.startsWith('/api/auth/')||url.pathname.startsWith('/api/admin/'))return await handleAuth(request,env,user,{client});
 const publishedRead=(request.method==='GET'&&url.pathname==='/api/releases')||(['GET','HEAD'].includes(request.method)&&/^\/api\/releases\/[a-f0-9-]{36}\/(audio|cover)$/.test(url.pathname));
 if(!user&&!publishedRead)return json({error:{code:'SIGN_IN',message:'请先登录。'}},401);
 if(!['GET','HEAD'].includes(request.method)){
  if(headers.get('origin')&&headers.get('origin')!==url.origin||headers.get('sec-fetch-site')==='cross-site')return json({error:{message:'请从本站发起操作。'}},403);
  if(/^\/api\/(generations|covers|assets)(\/|$)/.test(url.pathname))await env.BUCKET.check();
  if(url.pathname==='/api/generations'&&request.method==='POST'){
   const profile=await new DataStore(env.DB).profile(user);
   if(profile.quota-profile.bytes<8388608)return json({error:{message:'剩余空间不足 8 MB，请清理素材后再生成。'}},413);
  }
 }
 if(url.pathname.startsWith('/api/colab/'))return handleStudio(request,env,user,musicFields);
 const internalHeaders=new Headers(headers);if(user){internalHeaders.set('oai-authenticated-user-id',user.id);internalHeaders.set('oai-authenticated-user-email',user.email);internalHeaders.set('cf-connecting-ip',user.id);}
 const internal=new Request(request,{headers:internalHeaders});
 const handler=url.pathname==='/api/assistant'?handleAssistant:url.pathname.startsWith('/api/generations')?handleGenerations:url.pathname.startsWith('/api/releases')?handleReleases:url.pathname.startsWith('/api/covers')?handleCovers:handleLibrary;
 const watched=env.OPS&&['POST','PUT','DELETE'].includes(request.method)&&/^\/api\/(generations|covers)(?:\/|$)/.test(url.pathname),before=watched?await env.OPS.taskSnapshot(user.id).catch(()=>[]):null;
 const fetcher=env.OPS?.instrumentFetch(context,fetchImpl)||fetchImpl;
 const response=handler===handleAssistant?await handler(internal,env,{fetchImpl:fetcher}):await handler(internal,env,fetcher);
 if(watched)await env.OPS.observeTasks(before,user.id,context).catch(()=>{});
 return response;
}

import {createServer} from 'node:http';
import {once} from 'node:events';
import {spawn,execFileSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {existsSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {randomBytes,createHash} from 'node:crypto';
import {loadConfig} from '../server/config.mjs';
import {DriveBucket,exchangeToken} from '../server/drive-bucket.mjs';
import {readSetting,writeSetting,migrationPlan,migrateMedia} from '../server/drive-storage.mjs';
import {FileBucket} from '../server/file-bucket.mjs';

const scope='https://www.googleapis.com/auth/drive.file';
function openBrowser(url){
 console.log('请在这台电脑的浏览器完成 Google 授权。如果没有自动打开，请访问以下地址。\n'+url);
 const [cmd,...args]=process.platform==='win32'?['rundll32.exe','url.dll,FileProtocolHandler']:
  process.platform==='darwin'?['open']:['xdg-open'];
 const child=spawn(cmd,[url],{windowsHide:true,stdio:'ignore',detached:true});
 child.on('error',()=>{});
 child.unref();
}

export async function authorize({client_id,client_secret},open=openBrowser,fetchImpl=fetch){
 if(!client_id?.endsWith('.apps.googleusercontent.com')||!client_secret)throw Error('需要 Google OAuth 桌面应用客户端 JSON。');
 const verifier=randomBytes(48).toString('base64url'),state=randomBytes(32).toString('base64url');
 const challenge=createHash('sha256').update(verifier).digest('base64url');
 const server=createServer();
 server.listen(0,'127.0.0.1');
 await once(server,'listening');
 const host='127.0.0.1:'+server.address().port;
 const redirect_uri='http://'+host+'/callback';
 const params=new URLSearchParams({client_id,redirect_uri,response_type:'code',scope,state,
  code_challenge:challenge,code_challenge_method:'S256',access_type:'offline',prompt:'consent'});
 let timer;
 try{
  const code=await new Promise((accept,reject)=>{
   timer=setTimeout(()=>reject(Error('授权超时，请重试。')),300000);
   server.on('request',(req,res)=>{
    res.setHeader('Content-Type','text/plain; charset=utf-8');
    res.setHeader('Cache-Control','no-store');
    const url=URL.parse(req.url,redirect_uri);
    if(req.headers.host!==host||req.method!=='GET'||!url||url.pathname!=='/callback'||url.searchParams.get('state')!==state){
     res.writeHead(400);res.end('无效回调。');return;
    }
    const code=url.searchParams.get('code');
    if(!code||url.searchParams.has('error')){res.end('授权未完成。');reject(Error('授权已取消。'));return;}
    res.end('已收到 Google 授权，请回到 SANZO 终端查看连接结果。');
    accept(code);
   });
   open('https://accounts.google.com/o/oauth2/v2/auth?'+params);
  });
  const token=await exchangeToken({code,client_id,client_secret,code_verifier:verifier,grant_type:'authorization_code',redirect_uri},fetchImpl);
  if(!token.refresh_token||!token.scope?.split(' ').includes(scope))throw Error('未取得 Drive 离线访问权限。');
  return {client_id,client_secret,refresh_token:token.refresh_token};
 }finally{clearTimeout(timer);server.close();server.closeAllConnections();}
}

async function main([action,...args]){
 const config=loadConfig(),directory=resolve(config.DATA_DIR||'.sanzo-data');
 const auth=await readSetting(directory,'drive-auth.json'),active=await readSetting(directory,'drive-active.json');
 if(action==='connect'){
  let path=args[0];
  if(path==='--pick'){
   const picker="Add-Type -AssemblyName System.Windows.Forms; $form = New-Object System.Windows.Forms.OpenFileDialog; $form.Filter = 'Google OAuth client (*.json)|*.json'; if ($form.ShowDialog() -eq 'OK') { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false); [Console]::Write($form.FileName) }";
   path=execFileSync('powershell.exe',['-NoProfile','-STA','-Command',picker],{encoding:'utf8',windowsHide:true}).trim();
   if(!path)throw Error('已取消选择。');
  }
  const client=JSON.parse((await readFile(resolve(path||resolve(directory,'google-client.json')),'utf8')).replace(/^\uFEFF/,''));
  const credentials=await authorize(client.installed||{});
  const folderId=active?.folderId||auth?.folderId||await DriveBucket.create(credentials);
  const next={...credentials,folderId};
  await new DriveBucket(next).check(true);
  await writeSetting(directory,'drive-auth.json',next);
  console.log('已连接私有媒体库 https://drive.google.com/drive/folders/'+folderId);
  if(!active)console.log('运行 npm run drive:migrate 预览待迁移素材。');
  return;
 }
 if(action==='status'){
  if(!auth){if(active)throw Error('缺少原媒体库授权，请重新连接。');console.log('尚未连接 Google Drive。');return;}
  if(active&&active.folderId!==auth.folderId)throw Error('授权目录与当前媒体库不一致。');
  await new DriveBucket(auth).check(true);
  console.log(active?'Google Drive 已启用。':'已连接，尚未切换存储。');
  return;
 }
 if(action!=='migrate'||args.length>1||(args.length===1&&args[0]!=='--apply'))throw Error('请使用 drive:connect、drive:status 或 drive:migrate [--apply]。');
 if(active){console.log('此数据库已启用 Google Drive。');return;}
 const filename=resolve(directory,'sanzo.sqlite');
 if(!existsSync(filename)){
  const message='未找到站点数据库 '+filename+'。请核对 DATA_DIR 和数据库卷。新站可先连接 Drive，再使用 setup:selfhost -- --drive --email 管理员邮箱。';
  if(args.length)throw Error(message);
  console.log(message);return;
 }
 if(!args.length){
  const raw=new DatabaseSync(filename,{readOnly:true});
  try{
   const rows=migrationPlan({raw});
   console.log('数据库 '+filename+'\n待迁移 '+rows.length+' 个文件，共 '+rows.reduce((n,r)=>n+r.bytes,0)+' 字节。');
   console.log('尚未复制或切换。请核对数据库位置，停止站点后运行 npm run drive:migrate -- --apply。');
  }finally{raw.close();}
  return;
 }
 if(!auth)throw Error('请先运行 npm run drive:connect。');
 // Moving media must never create a fresh schema in an empty or unrelated volume.
 const raw=new DatabaseSync(filename);
 try{
  const source=new FileBucket(config.MEDIA_ROOT||resolve(directory,'media'),config.MEDIA_STORAGE_ID);
  const result=await migrateMedia({directory,db:{raw},source,target:new DriveBucket(auth),progress:(n,total)=>console.log('已校验 '+n+'/'+total)});
  console.log('已复制 '+result.copied+' 个文件，校验 '+result.verified+' 个。重启站点后使用 Google Drive。原文件已保留。');
 }finally{raw.close();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 main(process.argv.slice(2)).catch(error=>{
  console.error(error.code==='ENOENT'?'找不到配置文件。请提供桌面客户端 JSON 的路径。':
   error instanceof SyntaxError?'配置文件格式不正确。':error.message);
  process.exitCode=1;
 });
}

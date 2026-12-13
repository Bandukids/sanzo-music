import {readFile,writeFile,mkdir,rename,unlink,readdir} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import {resolve} from 'node:path';
import {DriveBucket} from './drive-bucket.mjs';
import {FileBucket} from './file-bucket.mjs';
import {SQLiteDB,migrate} from './sqlite.mjs';

export async function readSetting(directory,name){
 try{
  const data=JSON.parse(await readFile(resolve(directory,name),'utf8'));
  if(!data||typeof data!=='object'||Array.isArray(data))throw Error('Google Drive 配置格式错误。');
  return data;
 }
 catch(error){if(error.code==='ENOENT')return null;throw error;}
}

export async function writeSetting(directory,name,data){
 await mkdir(directory,{recursive:true,mode:0o700});
 const temp=resolve(directory,'.tmp-'+randomUUID());
 await writeFile(temp,JSON.stringify(data)+'\n',{flag:'wx',mode:0o600});
 try{await rename(temp,resolve(directory,name));}
 finally{await unlink(temp).catch(()=>{});}
}

export async function mediaBucket(directory,config,fetchImpl=fetch){
 const active=await readSetting(directory,'drive-active.json');
 if(active!==null){
  const credentials=await readSetting(directory,'drive-auth.json');
  if(!active.folderId||credentials?.folderId!==active.folderId)throw Error('Google Drive 配置缺失或媒体库不一致，请重新连接原账号。');
  return new DriveBucket(credentials,fetchImpl);
 }
 if(config.MEDIA_BACKEND==='google-drive')throw Error('尚未完成 Google Drive 迁移，拒绝回退到本地媒体盘。');
 return new FileBucket(config.MEDIA_ROOT||resolve(directory,'media'),config.MEDIA_STORAGE_ID);
}

export function migrationPlan(db){
 const rows=db.raw.prepare('SELECT object_key,bytes,status,name,mime FROM assets ORDER BY object_key').all();
 if(rows.some(row=>row.status!=='ready'))throw Error('存在未完成的素材，请先完成或修复上传。');
 return rows;
}

// First install has no source disk. Never use this entry point for an existing site.
export async function initializeDriveSite(directory,fetchImpl=fetch){
 const auth=await readSetting(directory,'drive-auth.json');
 if(!auth)throw Error('请先运行 npm run drive:connect。');
 const entries=await readdir(directory);
 if(entries.some(name=>name!=='drive-auth.json'&&name!=='google-client.json')){
  throw Error('数据目录已有其他文件，拒绝初始化新站。已有站点请使用 drive:migrate。');
 }
 const target=new DriveBucket(auth,fetchImpl);
 await target.check(true);
 const filename=resolve(directory,'sanzo.sqlite');
 await writeFile(filename,'',{flag:'wx',mode:0o600});
 const db=new SQLiteDB(filename);
 try{
  await migrate(db);
  if(migrationPlan(db).length)throw Error('新站数据库已有素材，拒绝切换。');
  await activate(directory,target,0);
 }finally{db.close();}
}

async function activate(directory,target,verified){
 const auth=await readSetting(directory,'drive-auth.json');
 if(!target.marker||auth?.folderId!==target.marker)throw Error('迁移期间 Google Drive 账号或目录发生变化。');
 await writeSetting(directory,'drive-active.json',{folderId:target.marker,verified,activatedAt:new Date().toISOString()});
}

async function verify(bucket,key,size,expected){
 const object=await bucket.get(key);
 if(!object||object.size!==size||object.etag!==expected)throw Error('云端素材信息不匹配，已停止切换。');
 const hash=createHash('sha256');
 let total=0;
 for await(const chunk of object.body){hash.update(chunk);total+=chunk.length;}
 if(total!==size||hash.digest('hex')!==expected)throw Error('云端回读校验失败，已停止切换。');
}

// Run offline. Never delete the originals. Retrying verifies already copied objects.
export async function migrateMedia({db,directory,source,target,progress=()=>{}}){
 const active=await readSetting(directory,'drive-active.json');
 if(active!==null)throw Error('此数据库已启用 Google Drive。');
 const plan=migrationPlan(db);
 await source.check();
 await target.check(true);
 let copied=0,verified=0;
 for(const row of plan){
  const key=row.object_key;
  const original=await source.head(key);
  if(!original||original.size!==row.bytes)throw Error('原素材缺失或大小不符，请检查媒体盘。');
  const remote=await target.head(key);
  if(!remote){
   const local=await source.get(key);
   if(!local||local.etag!==original.etag)throw Error('读取期间原文件已变更。');
   await target.put(key,local.body,{size:row.bytes,name:row.name,httpMetadata:{contentType:row.mime}});
   copied++;
  }
  await verify(target,key,row.bytes,original.etag);
  progress(++verified,plan.length);
 }
 await target.check(true);
 db.raw.exec('BEGIN IMMEDIATE');
 try{
  if(JSON.stringify(migrationPlan(db))!==JSON.stringify(plan))throw Error('迁移期间素材列表已变化，请停止服务后重试。');
  await activate(directory,target,verified);
 }finally{db.raw.exec('ROLLBACK');}
 return {verified,copied};
}

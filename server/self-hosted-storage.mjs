import {resolve} from 'node:path';
import {existsSync} from 'node:fs';
import {SQLiteDB,migrate} from './sqlite.mjs';
import {mediaBucket} from './drive-storage.mjs';

export async function selfHostedStorage(config=process.env){
 const dataDir=resolve(config.DATA_DIR||'.sanzo-data');
 const filename=resolve(dataDir,'sanzo.sqlite');
 if(!existsSync(filename)&&(config.MEDIA_BACKEND==='google-drive'||existsSync(resolve(dataDir,'drive-active.json')))){
  throw Error('未找到 Google Drive 站点数据库，拒绝自动创建空库。请检查 DATA_DIR 或先初始化新站。');
 }
 const DB=new SQLiteDB(filename);
 try{await migrate(DB);const BUCKET=await mediaBucket(dataDir,config);await BUCKET.check();
  return {DB,BUCKET,LOCAL_PREVIEW:false,SELF_HOSTED:true,DATA_DIR:dataDir,runtime:{dispose:async()=>DB.close()}};
 }catch(error){DB.close();throw error;}
}

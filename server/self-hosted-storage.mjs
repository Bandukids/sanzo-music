import {resolve} from 'node:path';
import {SQLiteDB,migrate} from './sqlite.mjs';
import {mediaBucket} from './drive-storage.mjs';

export async function selfHostedStorage(config=process.env){
 const dataDir=resolve(config.DATA_DIR||'.sanzo-data');
 const DB=new SQLiteDB(resolve(dataDir,'sanzo.sqlite'));
 try{await migrate(DB);const BUCKET=await mediaBucket(dataDir,config);await BUCKET.check();
  return {DB,BUCKET,LOCAL_PREVIEW:false,SELF_HOSTED:true,DATA_DIR:dataDir,runtime:{dispose:async()=>DB.close()}};
 }catch(error){DB.close();throw error;}
}

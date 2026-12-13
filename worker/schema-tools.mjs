// Node-only. Generate the cloud schema from the application's canonical migrations.
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {SQLiteDB,migrate} from '../server/sqlite.mjs';

export function schemaOf(db) {
 return db.prepare("SELECT sql FROM sqlite_schema WHERE type IN ('table','index') AND sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name!='_local_migrations' ORDER BY type DESC,name").all().map(row=>row.sql.replaceAll("\r\n","\n"));
}
export async function currentSchema() {
 const dir=await mkdtemp(join(tmpdir(),'sanzo-schema-'));
 const DB=new SQLiteDB(join(dir,'test.sqlite'));
 try{await migrate(DB);return schemaOf(DB.raw);}
 finally{DB.close();await rm(dir,{recursive:true,force:true});}
}

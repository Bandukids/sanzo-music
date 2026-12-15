import {gunzipSync} from 'node:zlib';
import {Buffer} from 'node:buffer';
import schema from './schema.json' with {type:'json'};

// Keep the same synchronous transaction boundaries as the Node SQLite adapter.
export class CloudDB {
 constructor(storage) {
  this.storage=storage;
  this.selfHosted=true;
  this.cloud=true;
  this.raw={prepare:sql=>({run:(...args)=>this.run(sql,args)})};
 }
 get databaseSize(){return this.storage.sql.databaseSize;}
 transactionSync(callback){return this.storage.transactionSync(callback);}
 run(sql,values) {
  const cursor=this.storage.sql.exec(sql,...values);
  cursor.toArray();
  // rowsWritten includes indexes, so it isn't a row count for conditional updates.
  return {changes:this.storage.sql.exec('SELECT changes() AS n').one().n};
 }
 prepare(sql) {
  const statement=(values=[])=>({
   sql,values,
   bind:(...args)=>statement(args),
   first:async column=>{
    const [row]=this.storage.sql.exec(sql,...values).toArray();
    return row?(column?row[column]:row):null;
   },
   all:async()=>({results:this.storage.sql.exec(sql,...values).toArray(),success:true}),
   run:async()=>({success:true,meta:this.run(sql,values)})
  });
  return statement();
 }
 async batch(statements){
  return this.transactionSync(()=>statements.map(s=>({success:true,meta:this.run(s.sql,s.values)})));
 }
 async quota(id) {
  return Number((await this.prepare('SELECT quota_bytes FROM auth_accounts WHERE user_id=?').bind(id).first('quota_bytes'))??1073741824);
 }
 initialize(secret) {
  const sql=this.storage.sql;
  if(sql.exec("SELECT 1 FROM sqlite_master WHERE name='sanzo_version'").toArray().length){
   if(sql.exec('SELECT version FROM sanzo_version').one().version!==1)throw Error('Unknown database version');
   return;
  }
  if(!secret)throw Error('Missing first deployment data');
  const snapshot=JSON.parse(gunzipSync(Buffer.from(secret,'base64'),{maxOutputLength:2**20}).toString());
  if(snapshot.version!==1)throw Error('Invalid snapshot');
  this.transactionSync(()=>{
   for(const statement of schema)sql.exec(statement);
   for(const table of importTables){
    const rows=snapshot.rows[table];
    if(!Array.isArray(rows))throw Error('Incomplete snapshot');
    for(const row of rows){
     const placeholders=row.map(()=>'?').join(',');
     sql.exec('INSERT INTO '+table+' VALUES ('+placeholders+')',...row);
    }
    if(sql.exec('SELECT count(*) AS n FROM '+table).one().n!==rows.length)throw Error('Incomplete import');
   }
   if(!sql.exec("SELECT 1 FROM auth_accounts WHERE enabled=1 AND role='admin' AND password_hash IS NOT NULL LIMIT 1").toArray().length)throw Error('No active administrator');
   sql.exec('CREATE TABLE sanzo_version (version INTEGER PRIMARY KEY)');
   sql.exec('INSERT INTO sanzo_version VALUES (1)');
  });
 }
}

// Parent tables precede dependents. Sessions, reset links and audit logs stay on the old host.
export const importTables=['users','auth_accounts','documents','assets','generations','covers','releases'];

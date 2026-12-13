import {gzipSync} from 'node:zlib';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import schema from '../worker/schema.json' with {type:'json'};
import {schemaOf} from '../worker/schema-tools.mjs';
import {importTables} from '../worker/cloud-db.mjs';

// For small sites only. Return the deployment secrets to the caller, never log them.
export function snapshot(db) {
 db.exec('BEGIN');
 try{
  if(JSON.stringify(schemaOf(db))!==JSON.stringify(schema))throw Error('Unexpected SQLite schema');
  if(!db.prepare("SELECT 1 FROM auth_accounts WHERE enabled=1 AND role='admin' AND password_hash IS NOT NULL").get())throw Error('Set an administrator password before migrating');
  if(db.prepare("SELECT 1 FROM assets WHERE status!='ready'").get())throw Error('Resolve pending uploads first');
  if(db.prepare('PRAGMA foreign_key_check').get())throw Error('Source has missing references');
  const rows={};
  for(const table of importTables){
   const query=db.prepare('SELECT * FROM '+table);
   query.setReturnArrays(true);
   rows[table]=query.all();
  }
  const json=JSON.stringify({version:1,rows});
  const secret=gzipSync(json).toString('base64');
  if(secret.length>4800||Buffer.byteLength(json)>2**20)throw Error('Snapshot exceeds the small-site import limit');
  return secret;
 }finally{db.exec('ROLLBACK');}
}
export function deploymentSecrets(dir) {
 const db=new DatabaseSync(join(dir,'sanzo.sqlite'),{readOnly:true});
 try{
  const {client_id,client_secret,refresh_token,folderId}=JSON.parse(readFileSync(join(dir,'drive-auth.json'),'utf8'));
  const active=JSON.parse(readFileSync(join(dir,'drive-active.json'),'utf8'));
  if(active.folderId!==folderId)throw Error('Drive folder mismatch');
  if(!client_id||!client_secret||!refresh_token||!folderId)throw Error('Drive authorization incomplete');
  return {SANZO_DRIVE_AUTH:JSON.stringify({client_id,client_secret,refresh_token,folderId}),SANZO_BOOTSTRAP:snapshot(db)};
 }finally{db.close();}
}

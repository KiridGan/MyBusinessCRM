// Local drill only. No Supabase URL or inherited libpq connection parameters.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const schemas=['public','crm_equipment_private','crm_meter_private','crm_payments_private'];
function binaries(){
  const candidates=[process.env.CRM_PG_BIN];
  for(const major of [18,17,16]){
    candidates.push('/Applications/Postgres.app/Contents/Versions/'+major+'/bin','/usr/lib/postgresql/'+major+'/bin');
  }
  const bin=candidates.find(dir=>dir&&path.isAbsolute(dir)&&
    ['initdb','pg_ctl','psql','pg_dump','pg_restore'].every(name=>fs.existsSync(path.join(dir,name))));
  if(!bin)throw Error('Set CRM_PG_BIN to PostgreSQL 16–18 bin');
  return bin;
}
function pg(program,args){
  try{
    return execFileSync(path.join(binaries(),program),args,{
      encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:180000,
      env:{PATH:'/usr/bin:/bin',LC_ALL:'C',LANG:'C',PGCONNECT_TIMEOUT:'5',PGPASSFILE:'/dev/null/unused'}
    }).trim();
  }catch{throw Error(program+' failed. Verify the isolated cluster, client version and archive.');}
}
function digest(file){
  const fd=fs.openSync(file,'r'),buf=Buffer.alloc(1024*1024),hash=crypto.createHash('sha256');
  try{for(let n;(n=fs.readSync(fd,buf,0,buf.length,null));)hash.update(buf.subarray(0,n));}
  finally{fs.closeSync(fd);}
  return hash.digest('hex');
}
function archive(action,socket,db,directory){
  if(!['backup','restore'].includes(action)||!path.isAbsolute(socket)||socket.includes(',')||
      !/^crm_[a-z0-9_]+$/.test(db)||!path.isAbsolute(directory))throw Error('Expected local socket, crm_* database and absolute directory');
  const stat=fs.lstatSync(socket);
  if(!stat.isDirectory()||stat.uid!==process.getuid()||(stat.mode&0o077))throw Error('Expected private socket directory');
  const connect=['-h',socket,'-p','5432','-U','postgres','-w','-d',db];
  const query=sql=>pg('psql',[...connect,'-XAt','-v','ON_ERROR_STOP=1','-c',sql]);
  const file=path.join(directory,'crm.dump'),meta=path.join(directory,'manifest.json');
  const version=query('show server_version_num');
  if(action==='backup'){
    fs.mkdirSync(directory,{mode:0o700});
    pg('pg_dump',[...connect,'-Fc','--strict-names',...schemas.flatMap(s=>['-n',s]),'-f',file]);
    fs.chmodSync(file,0o600);
    const manifest={createdAt:new Date().toISOString(),version,schemas,sha256:digest(file)};
    fs.writeFileSync(meta,JSON.stringify(manifest,null,2)+'\n',{flag:'wx',mode:0o600});
    return manifest;
  }
  const saved=JSON.parse(fs.readFileSync(meta,'utf8'));
  if(saved.sha256!==digest(file)||JSON.stringify(saved.schemas)!==JSON.stringify(schemas)||
    Math.floor(Number(saved.version)/10000)!==Math.floor(Number(version)/10000))throw Error('Archive integrity or version mismatch');
  if(!db.startsWith('crm_restore_')||query(`
    select exists(select from pg_namespace where nspname in ('crm_meter_private','crm_payments_private','crm_equipment_private'))
      or exists(select from pg_class where relnamespace='public'::regnamespace)
      or exists(select from pg_proc where pronamespace='public'::regnamespace)
      or exists(select from pg_type where typnamespace='public'::regnamespace)`)!=='f')
    throw Error('Restore requires an empty crm_restore_* target');
  // The target already has the empty public schema. Retain its ACL entries in the archive.
  const list=pg('pg_restore',['--list',file]).split('\n')
    .filter(line=>!/^\d+; \d+ \d+ SCHEMA - public /.test(line)).join('\n');
  const toc=path.join(socket,'toc-'+crypto.randomUUID());
  fs.writeFileSync(toc,list+'\n',{flag:'wx',mode:0o600});
  try{pg('pg_restore',[...connect,'--single-transaction','--exit-on-error','--no-owner','-L',toc,file]);}
  finally{fs.unlinkSync(toc);}
}
module.exports={archive,pg};
if(require.main===module){
  try{archive(...process.argv.slice(2));console.log('CRM archive operation completed');}
  catch(e){console.error(e.message);process.exitCode=1;}
}

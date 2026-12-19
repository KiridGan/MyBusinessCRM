// Compile reviewed SQL only. No database URL, SDK, subprocess or network.
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const root=path.join(__dirname,'..','supabase');
const baseline='bootstrap/20261214080000_orders.sql';
const history=[
 '20261028_equipment.sql','20261031_fleet_participation.sql','20261102_equipment_usage.sql',
 '20261203_order_payments.sql','20261203_payment_voids.sql','20261204_equipment_agenda.sql'
];
const upgrade=[
 '20261210090000_edit_revisions.sql','20261210120000_crm_data_integrity.sql',
 '20261214090000_order_contract.sql','20261214100000_finance_snapshot.sql','20261214110000_crm_access.sql'
];
const hardening=['hardening/20261218220000_revision_api.sql','hardening/20261218221000_home_balance.sql'];
const files=[...history,...upgrade];
const read=file=>fs.readFileSync(path.join(root,file),'utf8');
const sha=str=>createHash('sha256').update(str).digest('hex');
function body(sql){
  if((sql.match(/^begin;$/gim)||[]).length!==1||(sql.match(/^commit;$/gim)||[]).length!==1||
      !/commit;\s*$/i.test(sql)||/^rollback;/im.test(sql))throw Error('Unexpected transaction boundary');
  return sql.replace(/^begin;$/im,'').replace(/commit;\s*$/i,'');
}
function compile(mode){
  if(!['fresh','upgrade','hardening','fresh-secure','upgrade-secure'].includes(mode))throw Error('Unknown schema plan');
  const list=mode==='hardening'?[]:mode.startsWith('fresh')?[baseline,...files.map(x=>'migrations/'+x)]:
    ['bootstrap/check-existing.sql',...upgrade.map(x=>'migrations/'+x)];
  if(mode==='hardening'||mode.endsWith('-secure'))list.push(...hardening);
  const checks=JSON.parse(read('checksums.json'));
  const sql=list.map(file=>{
    const source=read(file);
    if(checks[file]!==sha(source))throw Error('Review SQL checksum: '+file);
    return '-- '+file+' SHA256 '+checks[file]+'\n'+body(source);
  });
  return ["begin;","set local lock_timeout='5s';","set local statement_timeout='120s';",...sql,'commit;',''].join('\n');
}
module.exports={compile,files,hardening,history,upgrade,baseline,read};
if(require.main===module)process.stdout.write(compile(process.argv[2]));

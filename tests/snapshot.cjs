const assert = require('node:assert/strict');
const test = require('node:test');
require('../schedule-core.js');
require('../finance-core.js');
require('../payments-core.js');
require('../home-core.js');

const order = {id:'o',user_id:'A',amount:'100.01',expenses:'1.01',order_date:'2026-01-01',status:'Выполнен'};
const paid = {id:'p',user_id:'A',order_id:'o',kind:'receipt',paid_on:'2026-01-02',amount:'30.01',correction:null};
function fixture() {
  const snapshot = {version:1,user_id:'A',orders:[{...order}],equipment:[],expenses:[],links:[],contractors:[],
    payments:[{...paid},{...paid,id:'x',correction:{reason:'Дубль'}}]};
  const store = {client:{rpc:async (name,args,options)=>{
    if(name==='crm_home_balance')return missing();
    assert.equal(name,'crm_finance_snapshot');
    assert.deepEqual(args,{});
    assert.equal(options.get,true);
    return {data:structuredClone(snapshot)};
  }}};
  return {snapshot,store};
}
const never = () => assert.fail('separate read');
const missing = async () => ({error:{code:'PGRST202'}});

test('Долг главной совпадает с финансовым снимком после одновременного изменения цены и оплаты',async()=>{
  const {store,snapshot}=fixture();
  const before=await CRMHomeCore.balance(store,'A',never);
  assert.equal(before.report.completedDue,7000n);
  snapshot.orders[0].amount='110.02';
  snapshot.payments[0].amount='40.02';
  const after=await CRMHomeCore.balance(store,'A',never);
  assert.equal(after.report.period.net,4002n);
  assert.equal(after.report.completedDue,7000n);
  assert.equal(after.legacy,false);
  assert.equal(before.report.period.net,3001n);
  const report=await CRMFinanceCore.readSnapshot(store,'A');
  assert.equal(CRMFinanceCore.summarize(report).totals.profit,10901n);
  assert.equal(CRMPaymentsCore.summarize(report.orders,report.payments).completedDue,after.report.completedDue);
});

test('Старая схема доступна только до обнаружения RPC на этом подключении',async()=>{
  const {store}=fixture();
  const available=store.client.rpc;
  store.client.rpc=missing;
  const legacy=await CRMHomeCore.balance(store,'A',async()=>[[order],[paid]]);
  assert.equal(legacy.legacy,true);
  assert.equal(legacy.report.completedDue,7000n);
  await assert.rejects(CRMHomeCore.balance(store,'A',async()=>[[order],[{...paid,correction:undefined}]]),/incomplete/);
  store.client.rpc=available;
  await CRMFinanceCore.readSnapshot(store,'A');
  store.client.rpc=missing;
  await assert.rejects(CRMHomeCore.balance(store,'A',never),{code:'PGRST202'});
});

test('Отказ в доступе и ошибка сети не разрешают раздельное чтение',async()=>{
  for(const code of ['42501','PGRST301','503']) {
    const {store}=fixture();
    store.client.rpc=async()=>({error:{code}});
    await assert.rejects(CRMHomeCore.balance(store,'A',never),{code});
  }
});

for(const [label,change] of Object.entries({
  'смена владельца':s=>s.user_id='B',
  'чужая строка':s=>s.payments[0].user_id='B',
  'нет стоимости':s=>delete s.orders[0].amount,
  'нет расходов':s=>s.orders[0].expenses=null,
  'нет статуса':s=>delete s.orders[0].status,
  'невозможная дата':s=>s.orders[0].order_date='2026-02-29',
  'нет пометки':s=>delete s.payments[0].correction,
  'пустая причина исправления':s=>s.payments[1].correction.reason='  ',
  'отсутствует список':s=>delete s.links
}))test('Снимок отклонён — '+label,async()=>{
  const {store,snapshot}=fixture();
  change(snapshot);
  await assert.rejects(CRMHomeCore.balance(store,'A',never),/invalid-snapshot/);
});

test('Краткая сводка не запрашивает полный снимок и сохраняет большие суммы',async()=>{
  const {store}=fixture();
  const data={version:1,user_id:'A',due_cents:'9007199254740993',open_orders:4,unrecorded_cents:'1',unchecked:1};
  store.client.rpc=async(name,args,options)=>{
    assert.equal(name,'crm_home_balance');
    assert.equal(options.get,true);
    return {data};
  };
  assert.equal((await CRMHomeCore.balance(store,'A',never)).report.completedDue,9007199254740993n);
  await assert.rejects(CRMHomeCore.balance(store,'B',never),/invalid-balance/);
  data.due_cents='100.01';
  await assert.rejects(CRMHomeCore.balance(store,'A',never),/invalid-balance/);
  store.client.rpc=missing;
  await assert.rejects(CRMHomeCore.balance(store,'A',never),{code:'PGRST202'});
});

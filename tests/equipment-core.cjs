const vm=require('node:vm'),fs=require('node:fs'),assert=require('node:assert/strict'),test=require('node:test');
const path=require('node:path'),context=vm.createContext({});
for(const file of ['schedule-core.js','finance-core.js','equipment-core.js'])vm.runInContext(fs.readFileSync(path.join(__dirname,'..',file),'utf8'),context);
const c=context.CRMEquipmentCore;
vm.runInContext(fs.readFileSync(path.join(__dirname,'..','home-core.js'),'utf8'),context);
test('ТО на точной границе предупреждения и при неполном снимке',()=>{
  const today='2026-12-25';
  for(const meter_kind of ['hours','km']){
    const m={id:'a',name:'A',meter_kind,meter_value:100.1,next_service_meter:'100.20',service_warning_threshold:0.1};
    assert.equal(c.reminder(m,today).remaining,0.1);
    assert.equal(c.reminder(m,today).level,'soon');
    assert.equal(c.reminder({...m,meter_value:'100.09'},today).level,'ok');
    assert.equal(c.reminder({...m,meter_value:'100.21'},today).remaining,-0.01);
    const service=values=>context.CRMHomeCore.service([m],values,today);
    assert.throws(()=>service([]),/invalid-meter/);
    assert.throws(()=>service([{equipment_id:'a',current_value:null}]),/invalid-meter/);
    assert.equal(service([{equipment_id:'a',current_value:100.2}]).flagged[0].level,'due');
  }
});
const orders=[{id:'a',date:'2026-10-01',status:'Выполнен',cost:1000.1,expenses:100.05},{id:'b',date:'2026-10-02',status:'Согласован',cost:500,expenses:200},{id:'c',date:'2026-10-03',status:'Отменён',cost:300,expenses:50},{id:'old',date:'2026-09-01',status:'Выполнен',cost:9999,expenses:9999}];const links=orders.map(o=>({order_id:o.id,equipment_id:'m'}));const expenses=[{equipment_id:'m',expense_date:'2026-10-04',accounting_mode:'additional',amount:60.05},{equipment_id:'m',expense_date:'2026-10-04',accounting_mode:'in_order',amount:80},{equipment_id:'n',expense_date:'2026-10-04',accounting_mode:'additional',amount:9999}];const s=c.statistics('m',expenses,orders,links,'2026-10-01','2026-10-31');assert.equal(s.revenue,1000.1);assert.equal(s.expenses,410.1);assert.equal(s.profit,590);assert.equal(s.included,80);assert.equal(c.statistics('m',expenses,orders,links,'2026-11-01','2026-11-30').revenue,0);
assert.equal(c.reminder({meter_value:100,next_service_meter:100,meter_kind:'hours'},'2026-10-28').level,'due');assert.equal(c.reminder({meter_value:100,next_service_meter:108,meter_kind:'hours'},'2026-10-28').level,'soon');assert.equal(c.reminder({meter_value:100,next_service_meter:null,next_service_date:'2026-10-27'},'2026-10-28').level,'due');assert.equal(c.reminder({meter_value:100,next_service_meter:500,meter_kind:'km',next_service_date:'2026-11-03'},'2026-10-28').level,'soon');console.log('PASS finance/reminders: completed revenue, all actual order costs incl cancelled, no double counting, cents, periods, isolation by machine, date/hours/km reminders.');

const twoLinks=[{order_id:'one',equipment_id:'a'},{order_id:'one',equipment_id:'b'}],oneOrder=[{id:'one',date:'2026-10-01',status:'Выполнен',cost:100.01,expenses:10.01}];const a=c.statistics('a',[],oneOrder,twoLinks),b=c.statistics('b',[],oneOrder,twoLinks);assert.equal(a.revenue,50.01);assert.equal(b.revenue,50);assert.equal(a.expenses,5.01);assert.equal(b.expenses,5);assert.equal(Math.round((a.revenue+b.revenue)*100),10001);assert.equal(Math.round((a.expenses+b.expenses)*100),1001);const thirds=[...twoLinks,{order_id:'one',equipment_id:'c'}];const results=['a','b','c'].map(id=>c.statistics(id,[],oneOrder,thirds));assert.equal(results.reduce((sum,r)=>sum+Math.round(r.revenue*100),0),10001);assert.equal(results.reduce((sum,r)=>sum+Math.round(r.expenses*100),0),1001);console.log('PASS many-machine allocation: exact 2/3-way revenue and cost shares, deterministic remainder, totals conserved.');

test('карточка техники совпадает с финансовой сводкой по копейкам на каждой машине',()=>{
  const order={id:'one',date:'2026-12-10',status:'Выполнен',cost:1.005,expenses:0.01};
  const contractors=[{id:'c',order_id:'one',amount:0.01,accounting_mode:'additional'}];
  const summary=context.CRMFinanceCore.summarize({
    orders:[{id:order.id,order_date:order.date,status:order.status,amount:order.cost,expenses:order.expenses}],
    equipment:[{id:'a',name:'A'},{id:'b',name:'B'}], links:twoLinks, contractors, expenses:[]
  });
  for(const finance of summary.machineRows){
    const equipment=c.statistics(finance.id,[],[order],twoLinks,'','',contractors);
    assert.equal(equipment.revenue,Number(finance.revenue)/100);
    assert.equal(equipment.expenses,Number(finance.costs)/100);
    assert.equal(equipment.profit,Number(finance.profit)/100);
  }
  assert.deepEqual(Array.from(summary.machineRows,r=>[r.revenue,r.costs]),[[51n,2n],[50n,0n]]);
});

assert.equal(c.reminder({meter_value:284,next_service_meter:300,meter_kind:'hours',service_warning_threshold:20},'2026-11-02').level,'soon');assert.equal(c.reminder({meter_value:284,next_service_meter:300,meter_kind:'hours',service_warning_threshold:10},'2026-11-02').remaining,16);assert.equal(c.reminder({meter_value:301,next_service_meter:300,meter_kind:'hours'},'2026-11-02').text,'ТО просрочено');

test('граница ТО в семь календарных дней совпадает в разных часовых поясах',()=>{
  const original=process.env.TZ;
  try{
    const machine={meter_value:100,next_service_meter:null};
    for(const tz of ['Asia/Novosibirsk','Pacific/Auckland','America/Los_Angeles']){
      process.env.TZ=tz;
      assert.equal(c.reminder({...machine,next_service_date:'2027-01-03'},'2026-12-27').level,'soon',tz);
      assert.equal(c.reminder({...machine,next_service_date:'2027-01-04'},'2026-12-27').level,'ok',tz);
      assert.equal(c.reminder({...machine,next_service_date:'2026-10-04'},'2026-09-27').level,'soon',tz);
      assert.equal(c.reminder({...machine,next_service_date:'2026-10-05'},'2026-09-27').level,'ok',tz);
    }
  }finally{
    if(original===undefined)delete process.env.TZ;else process.env.TZ=original;
  }
});

test('связи техники читаются полностью, даже если API ограничивает ответ ста строками',async()=>{
  const rows=Array.from({length:203},(_,i)=>({user_id:'owner',order_id:'order',equipment_id:String(i)}));
  const offsets=[];
  const client={from(table){
    const order=[];
    return {
      select(){return this;},
      eq(column,owner){assert.equal(column,'user_id');assert.equal(owner,'owner');return this;},
      order(column){order.push(column);return this;},
      async range(from,to){
        assert.equal(table,'equipment_order_links');
        assert.deepEqual(order,['order_id','equipment_id']);
        assert.equal(to,from+499);
        offsets.push(from);
        return {data:rows.slice(from,from+100)};
      }
    };
  }};
  const actual=await c.create({client}).all('equipment_order_links','owner');
  assert.deepEqual(Array.from(actual),rows);
  assert.deepEqual(offsets,[0,100,200,203]);
  rows[100]={...rows[99]};
  await assert.rejects(c.create({client}).all('equipment_order_links','owner'),/page-changed/);
});
test('повтор расхода между страницами останавливает расчёт',async()=>{
  const entry={id:'expense',user_id:'owner',amount:'1.01'};
  const query={
    select(){return this;},eq(){return this;},order(){return this;},
    async range(offset){return {data:offset<2?[entry]:[]}}
  };
  await assert.rejects(c.create({client:{from:()=>query}}).all('equipment_expenses','owner'),/page-changed/);
});

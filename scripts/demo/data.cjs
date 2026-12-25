// Strictly local fixtures. There is deliberately no database URL or Supabase client.
const {randomUUID}=require('node:crypto');
const {compile}=require('../schema-plan.cjs');
const owners={A:'00000000-0000-4000-8000-000000000001',B:'00000000-0000-4000-8000-000000000002'};
async function actor(tx,account){
  if(!Object.hasOwn(owners,account))throw Error('Unknown demo');
  await tx.exec('set local role authenticated');
  await tx.query("select set_config('request.jwt.claim.sub',$1,true)",[owners[account]]);
}
async function initialize(db){
  const exists=await db.query("select to_regclass('public.orders') is not null as ready");
  if(exists.rows[0].ready){
    await db.query('select 1 from demo_state where version=1');
    return;
  }
  await db.exec(`create role anon; create role authenticated;
    create schema auth;create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    grant usage on schema auth to anon,authenticated;`);
  await db.exec(compile('fresh-secure'));
  await db.transaction(async tx=>{
    await tx.exec('create table demo_state(version integer primary key);insert into demo_state values(1)');
    await tx.query('insert into auth.users values($1),($2)',Object.values(owners));
    await actor(tx,'A');
    const now=new Date();
    const day=offset=>new Date(Date.UTC(now.getFullYear(),now.getMonth(),now.getDate()+offset)).toISOString().slice(0,10);
    const fleet=[
      ['Мини-экскаватор','Kubota','U35-4','ЭК-01','hours',1238,1250,3,3800,2950000,'В работе'],
      ['Мини-погрузчик','Bobcat','S530','ПГ-02','hours',816,850,14,3200,2400000,'Свободна'],
      ['Грузовой автомобиль','Isuzu','NPR 75','ГР-03','km',48120,48500,5,2800,3150000,'Свободна']
    ];
    const ids=[];
    for(const [type,brand,model,no,kind,reading,next,service,rate,price,status] of fleet){
      const id=randomUUID();ids.push(id);
      await tx.query(`insert into equipment(id,name,equipment_type,brand,model,inventory_number,meter_kind,meter_value,
        next_service_meter,next_service_date,hourly_rate,purchase_cost,status,manufacture_year,notes)
        values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,2022,$14)`,
        [id,brand+' '+model,type,brand,model,no,kind,reading,next,day(service),rate,price,status,
         ['Ковши 30 и 60 см. Проверить смазку перед сменой.','Ковш 0,45 м³ и палетные вилы.','Борт 5 м, грузоподъёмность 4 т.'][ids.length-1]]);
      await tx.query("select crm_meter_confirm($1,'activation',$2,0,'Показания перед началом смены',$3)",[id,reading,randomUUID()]);
    }
    const jobs=[
      [-7,1,'Выполнен','ИП Северный двор','Вывоз снега с парковки','Тихий проезд, 14',19200,3200,19200,6,0,'08:00','14:00'],
      [-5,0,'Выполнен','Артель «Сосны»','Котлован под септик','Сосновый тупик, 8',30400,4800,18000,8,0,'09:00','17:00'],
      [-4,2,'Выполнен','Мастерская «Три кедра»','Доставка пиломатериалов','Складской проезд, 27',14500,3500,14500,4,126,'10:00','14:00'],
      [-3,1,'Выполнен','ЖК «Ледяной ручей»','Планировка площадки','Озёрный переулок, 2',16000,2900,0,5,0,'09:00','14:00'],
      [-1,0,'Выполнен','ООО «Маяк Севера»','Траншея для водопровода','Берёзовая аллея, 17',24700,3700,10000,6.5,0,'08:30','15:00'],
      [2,0,'Согласован','Студия «Полярный сад»','Подготовка площадки','Садовый проезд, 11',22800,0,0,0,0,'09:00','15:00'],
      [3,2,'Новая заявка','Кафе «Брусника»','Перевозка оборудования','Бульвар Мечты, 9',16800,0,0,0,0,null,null],
      [1,2,'Согласован','Артель «Сосны»','Доставка щебня','Сосновый тупик, 8',18500,0,5000,0,0,'10:00','13:00'],
      [0,1,'Согласован','ЖК «Ледяной ручей»','Расчистка въезда','Озёрный переулок, 2',12800,0,0,0,0,'14:00','18:00'],
      [0,0,'В работе','ИП Северный двор','Земляные работы у гаража','Тихий проезд, 14',19000,1400,6000,2.5,0,'08:00','13:00']
    ];
    const orders=[];
    for(const [i,[offset,m,status,client,work,address,amount,cost,paid,hours,km,start,end]] of jobs.entries()){
      const id=randomUUID();orders.push(id);
      await tx.query(`insert into orders(id,client_name,phone,order_date,address,work_type,equipment,amount,expenses,status,
        planned_start,planned_end,comment,created_at)
        values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,now()-$14::int * interval '1 minute')`,
        [id,client,'+7 (000) 000-00-'+String(10+i),day(offset),address,work,fleet[m][0],amount,cost,status,start,end,
         status==='Выполнен'?'Работы приняты.':'Перед выездом уточнить доступ на участок.',jobs.length-i]);
      await tx.query('insert into equipment_order_links(order_id,equipment_id,work_hours,hourly_rate,work_distance) values($1,$2,$3,$4,$5)',
        [id,ids[m],hours,fleet[m][8],km]);
      if(paid)await tx.query("select crm_record_order_payment($1,$2,'receipt',$3,$4,'transfer',$5)",
        [id,randomUUID(),day(Math.min(0,offset)),paid,paid===amount?'Расчёт по акту':offset<0?'Частичная оплата':'Аванс']);
    }
    await tx.query(`insert into order_contractors(order_id,equipment_name,contractor_name,pricing_mode,fixed_amount,comment)
      values($1,'Самосвал 10 т','ИП Каменный берег','fixed',4500,'Вывоз грунта')`,[orders[1]]);
    for(const [m,offset,category,amount,note,order] of [
      [0,-5,'Заправка',2700,'Дизель, входит в расходы по заказу',1],
      [0,-2,'Ремонт',6400,'Замена гидравлического рукава'],
      [1,-6,'ТО',4800,'Замена фильтров и масла'],
      [2,-4,'Заправка',3200,'Заправка перед рейсом'],
      [1,-1,'Заправка',1800,'Дизель для погрузчика']]){
      await tx.query(`insert into equipment_expenses(equipment_id,expense_date,category,amount,description,accounting_mode,order_id)
        values($1,$2,$3,$4,$5,$6,$7)`,[ids[m],day(offset),category,amount,note,order==null?'additional':'in_order',orders[order]??null]);
    }
    await tx.exec('reset role');
    await actor(tx,'B');
    await tx.query("insert into orders(client_name,order_date,work_type,amount) values('Парк «Лесной»',$1,'Перевозка бытовки',12500)",[day(1)]);
  });
}
module.exports={owners,actor,initialize};

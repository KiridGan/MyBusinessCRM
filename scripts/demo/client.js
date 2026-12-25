// Loaded only by the loopback server. A and B are public choices within the demo.
(()=>{
  'use strict';
  const launch=JSON.parse(document.getElementById('crm-launch-profile').textContent);
  const scope='/MehDelo-demo/';
  if(location.origin!==launch.origin||location.hostname!=='127.0.0.1'||
      ![scope,scope+'index.html'].includes(location.pathname)||launch.mode!=='demo'||
      document.documentElement.dataset.crmEnvironment!=='demo')throw Error('Неверный адрес демоверсии');
  // A demonstration must not open a real dialler or send addresses to an external map.
  document.addEventListener('click',event=>{
    const link=event.target.closest('a[href]');
    if(link&&link.origin!==location.origin){
      event.preventDefault();
      alert('Звонки и внешние карты отключены в демоверсии.');
    }
  },true);
  const key='mehdelo.demo.owner';
  const profiles=launch.profiles;
  const panel=document.getElementById('demo-options');
  const button=document.getElementById('demo-open');
  const current=()=>sessionStorage.getItem(key)??'A';
  function session(){
    const user=profiles[current()];
    button.textContent='Демо · '+(user?.name||'Вход');
    button.title=launch.temporary?'Учебная смена до остановки сервера':'Сохранённые учебные парки';
    return user?{user}:null;
  }
  button.addEventListener('click',()=>panel.showModal());
  for(const node of panel.querySelectorAll('[data-owner]')){
    node.addEventListener('click',()=>{
      if(node.dataset.owner!==current()){
        sessionStorage.setItem(key,node.dataset.owner);
        location.reload();
      }else panel.close();
    });
  }
  document.getElementById('demo-close').onclick=()=>panel.close();
  async function send(query){
    const account=current();
    if(!profiles[account])return {error:{code:'42501'}};
    const response=await fetch(scope+'query',{method:'POST',cache:'no-store',redirect:'error',
      headers:{'Content-Type':'application/json','X-Mehdelo-Demo':'1'},body:JSON.stringify({...query,account})});
    if(!response.ok||account!==current())throw Error('Локальное подключение недоступно');
    return response.json();
  }
  function from(table){
    const query={table,filters:[],sort:[]};
    return {
      select(){return this;},
      eq(key,x){query.filters.push([key,'eq',x]);return this;},
      lt(key,x){query.filters.push([key,'lt',x]);return this;},
      order(key,{ascending=true}={}){query.sort.push([key,ascending]);return this;},
      range(a,b){query.offset=a;query.limit=b-a+1;return this;},
      limit(n){query.limit=n;return this;},
      insert(row){query.insert=row;return this;},
      single(){query.one='single';return this;},
      maybeSingle(){query.one='optional';return this;},
      then(ok,fail){return send(query).then(ok,fail);}
    };
  }
  const auth={
    onAuthStateChange(){}, // The real UI updates its session from these explicit operations.
    async getSession(){return {data:{session:session()}};},
    async signInWithPassword(){
      sessionStorage.setItem(key,document.getElementById('login-email').value);
      return this.getSession();
    },
    async signOut(){sessionStorage.setItem(key,'out');session();return {};}
  };
  globalThis.CRM_CONFIG=Object.freeze({environment:'demo'});
  globalThis.CRMEnvironment={resolve:async()=>({mode:'cloud',origin:location.origin,
    ordersKey:'mehdelo.demo.orders',importAllowed:false,test:false})};
  globalThis.supabase={createClient:()=>({auth,from,rpc:(rpc,args)=>send({rpc,args})})};
})();

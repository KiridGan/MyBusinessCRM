// Static assets and a narrow local data adapter. Never read a Supabase config or real user session.
const {createServer}=require('node:http');
const {createHash}=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const {owners,initialize}=require('./data.cjs');
const {dispatch}=require('./api.cjs');
const root=path.resolve(__dirname,'../..');
const scope='/MehDelo-demo/';
const read=name=>fs.readFileSync(path.join(root,name),'utf8');
const readDemo=name=>fs.readFileSync(path.join(__dirname,name),'utf8');
const profiles={A:{id:owners.A,name:'Север',email:'Парк «Север»'},B:{id:owners.B,name:'Лесной',email:'Парк «Лесной»'}};
const options='<dialog id="demo-options" aria-labelledby="demo-title"><h2 id="demo-title">Настройки демоверсии</h2>'+
  '<p>Только на этом Mac. Оба парка учебные, без доступа к Supabase. Данные доступны другим пользователям этого компьютера. Не вводите реальные контакты и пароли.</p>'+
  '<button class="secondary" data-owner="A"><strong>Парк «Север»</strong><small>Три машины, заказы, оплаты и ТО</small></button>'+
  '<button class="secondary" data-owner="B"><strong>Парк «Лесной»</strong><small>Отдельный владелец с одной заявкой</small></button>'+
  '<p>При смене парка страница перезагрузится. Сохраните открытые формы.</p>'+
  '<button class="primary" id="demo-close">Закрыть</button></dialog>';
function assets(origin){
  const files=new Map();
  const add=(name,body,type)=>files.set(name,{body,type});
  const script='text/javascript; charset=utf-8';
  const css=readDemo('demo.css');
  const brand=Object.fromEntries([...css.matchAll(/--brand-([a-z]+):\s*(#[\da-f]{6});/gi)]
    .map(([,name,color])=>[name,color]));
  if(!['graphite','amber','white','grey'].every(name=>brand[name]))throw Error('Missing demo palette');
  const artwork='./assets/brand/mehdelo/';
  const home='<button data-view="home"><svg aria-hidden="true" viewBox="0 0 24 24">'+
    '<path d="M3 10 12 3l9 7v11h-6v-7H9v7H3z"/></svg>Главная</button>';
  const page=read('index.html').replace(/\r\n?/g,'\n')
    .replace('data-crm-environment="production"','data-crm-environment="demo"')
    .replace(/(<script type="application\/json" id="crm-launch-profile">).*?<\/script>/,'$1'+JSON.stringify({mode:'demo',origin,profiles})+'</script>')
    .replaceAll('Моя спецтехника','МехДело')
    .replace(/<a class="brand home-brand".*?<\/a>/,
      '<a class="brand home-brand" href="#" aria-label="МехДело, главная">'+
      '<img src="'+artwork+'logo.png" width="576" height="192" alt="МехДело"></a>')
    .replace(/<link rel="apple-touch-icon".*?>/,'<link rel="apple-touch-icon" sizes="180x180" href="'+artwork+'touch-180.png">')
    .replace(/<link rel="icon".*?>/,[16,32].map(n=>
      '<link rel="icon" type="image/png" sizes="'+n+'x'+n+'" href="'+artwork+'favicon-'+n+'.png">').join('\n'))
    .replace('<nav aria-label="Основные разделы">',tag=>tag+home)
    .replaceAll('b.dataset.view===key',"b.dataset.view===(data?key:'home')")
    .replace(/<meta name="theme-color" content="[^"]+">/,'<meta name="theme-color" content="'+brand.graphite+'">')
    .replace('</head>','<link rel="stylesheet" href="./demo.css"></head>')
    .replace(/<div class="user">.*?<\/div><\/div><\/header>/,
      '<button type="button" aria-haspopup="dialog" id="demo-open">Демо</button></header>'+options)
    .replace(/<h2 id="auth-title">[\s\S]*?<\/form>/,
      '<h2 id="auth-title">Вход в демоверсию</h2><form id="login-form"><label>Учебный парк<select id="login-email"><option value="A">Север</option><option value="B">Лесной</option></select></label>'+
      '<input type="hidden" id="login-password"><p id="auth-error" role="alert"></p><button class="primary" type="submit">Войти</button></form>')
    .replace(/<script src="\.\/config.js">[\s\S]*?<script src="\.\/vendor\/supabase.js"><\/script>/,'<script src="./demo.js"></script>');
  if(/supabase\.co|config\.js|vendor\/supabase|type="password"|environment\.js/i.test(page)||
    page.includes('assets/pwa/')||!page.includes(artwork+'logo.png')||!page.includes(home)||!page.includes('id="demo-open"')||!page.includes('id="demo-options"'))throw Error('Demo entry mismatch');
  const hashes=[...page.matchAll(/<script>([\s\S]*?)<\/script>/g)]
    .map(([,s])=>" 'sha256-"+createHash('sha256').update(s).digest('base64')+"'").join('');
  const policy="default-src 'self'; connect-src 'self'; script-src 'self'"+hashes+
    "; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; form-action 'none'; object-src 'none'; base-uri 'none'";
  const manifest={...JSON.parse(read('manifest.webmanifest')),name:'МехДело · Демо',short_name:'МехДело демо',
    id:scope+'app',start_url:scope,scope,theme_color:brand.graphite,background_color:brand.grey,
    icons:[{src:artwork+'app-192.png',sizes:'192x192',type:'image/png',purpose:'any'},
      {src:artwork+'app-512.png',sizes:'512x512',type:'image/png',purpose:'any'},
      {src:artwork+'maskable-512.png',sizes:'512x512',type:'image/png',purpose:'maskable'}]};
  add('index.html',page,'text/html; charset=utf-8');
  add('manifest.webmanifest',JSON.stringify(manifest),'application/manifest+json');
  add('demo.js',readDemo('client.js'),script);
  add('demo.css',css,'text/css; charset=utf-8');
  add('service-worker.js',read('service-worker.js').replaceAll('Моя спецтехника','МехДело · Демо')
    .replace('background:#f3f5f7;color:#23313f','background:'+brand.grey+';color:'+brand.graphite)
    .replace('background:white','background:'+brand.white)
    .replace('background:#0b625d;color:white','background:'+brand.amber+';color:'+brand.graphite)
    .replace('Для работы CRM нужен интернет. Проверьте подключение и попробуйте снова.',
     'Проверьте, запущена ли демоверсия на этом Mac, и попробуйте снова.'),script);
  for(const [,name] of page.matchAll(/(?:src|href)="\.\/([\w-]+\.(?:js|css))"/g)){
    if(files.has(name))continue;
    let body=read(name);
    if(name==='orders.js')body=body.replace(/После входа заказы сохраняются в Supabase[^']+/,
      'Учебные данные хранятся на этом Mac.');
    if(name.endsWith('.js'))body=body.replaceAll('сохранены в Supabase','сохранены в демоверсии')
      .replaceAll('сохранён в Supabase','сохранён в демоверсии')
      .replaceAll('удалён из Supabase','удалён из демоверсии')
      .replaceAll('Данные техники хранятся в Supabase.','Учебные данные хранятся на этом Mac.')
      .replaceAll('после входа в Supabase','после входа в демоверсию')
      .replaceAll('настройте Supabase и войдите в аккаунт','выберите учебный парк');
    add(name,body,name.endsWith('.js')?script:'text/css; charset=utf-8');
  }
  // Keep the source artwork and any other local files outside the demo's public asset map.
  for(const file of ['logo.png','favicon-16.png','favicon-32.png','touch-180.png','app-192.png','app-512.png','maskable-512.png']){
    const name=artwork.slice(2)+file;
    add(name,fs.readFileSync(path.join(root,name)),'image/png');
  }
  return {files,policy};
}

async function start({port=4180,memory=false}={}){
  let db,origin,resources;
  const server=createServer(async(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    const send=(status,body='',type='text/plain')=>res.writeHead(status,{'Content-Type':type}).end(body);
    if(!resources)return send(503,'Starting');
    if(req.headers.host!==new URL(origin).host)return send(421);
    res.setHeader('Content-Security-Policy',resources.policy);
    const target=req.url.split('?')[0];
    if(target==='/'&&req.method==='GET')return res.writeHead(302,{Location:scope}).end();
    if(!target.startsWith(scope))return send(404);
    const name=target.slice(scope.length)||'index.html';
    if(name==='query'&&req.method==='POST'){
      if(req.headers.origin!==origin||req.headers['x-mehdelo-demo']!=='1'||
        req.headers['content-type']!=='application/json')return send(403);
      try{
        let body='';
        req.setEncoding('utf8');
        for await(const part of req){body+=part;if(body.length>65536)return send(413);}
        const result=await dispatch(db,JSON.parse(body));
        return send(200,JSON.stringify(result),'application/json');
      }catch(e){
        const code=/^[A-Z0-9]{5}$/.test(e.code||'')?e.code:'22023';
        const message=['Order version changed or unavailable','Machine unavailable'].includes(e.message)?e.message:'Действие отклонено';
        return send(200,JSON.stringify({error:{code,message}}),'application/json');
      }
    }
    if(!['GET','HEAD'].includes(req.method))return send(405);
    const file=resources.files.get(name);
    return file?send(200,file.body,file.type):send(404);
  });
  await new Promise((ok,fail)=>server.once('error',fail).listen(port,'127.0.0.1',ok));
  origin='http://127.0.0.1:'+server.address().port;
  const close=async()=>{await new Promise(ok=>server.close(ok));if(db)await db.close();};
  try{
    let directory;
    if(!memory){
      if(port!==4180)throw Error('One demo instance only');
      directory=path.join(root,'test-results','mehdelo-demo-v1');
      fs.mkdirSync(directory,{recursive:true,mode:0o700});
      const st=fs.lstatSync(directory);
      if(!st.isDirectory()||fs.realpathSync(directory)!==directory||st.uid!==process.getuid()||(st.mode&0o077))throw Error('Private directory required');
    }
    db=new PGlite(directory);
    try{await db.waitReady;}
    finally{
      // PGlite initialises its data directory with group traversal on macOS.
      if(directory)fs.chmodSync(directory,0o700);
    }
    await initialize(db);
    resources=assets(origin);
    return {url:origin+scope,close};
  }catch(error){await close();throw error;}
}
module.exports={start};
if(require.main===module){
  process.umask(0o077);
  start().then(({url,close})=>{
    console.log('МехДело · Локальная демоверсия '+url);
    for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>close().then(()=>process.exit(0)));
  }).catch(e=>{console.error('Не удалось запустить демоверсию.',e.code||e.name);process.exitCode=1;});
}

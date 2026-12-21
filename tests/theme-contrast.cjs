const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const src=fs.readFileSync(path.resolve(__dirname,'../theme.css'),'utf8');
const demo=fs.readFileSync(path.resolve(__dirname,'../scripts/demo/demo.css'),'utf8');
function palette(css){
 const raw=Object.fromEntries([...css.matchAll(/--([\w-]+):\s*(#[\da-f]{3,8}|var\(--[\w-]+\));/gi)].map(([,name,value])=>[name,value]));
 const resolve=(name,depth=0)=>{
  assert.ok(depth<10&&raw[name],'Unknown or circular colour: '+name);
  return raw[name].startsWith('#')?raw[name].slice(1):resolve(raw[name].slice(6,-1),depth+1);
 };
 return Object.fromEntries(Object.keys(raw).map(name=>[name,resolve(name)]));
}
let colors;
function l(name){
 let hex=colors[name];assert.ok(hex,'Unknown color: '+name);
 if(hex.length===3)hex=[...hex].map(x=>x+x).join('');
 assert.equal(hex.length,6,'Contrast test requires an opaque color.');
 const rgb=hex.match(/../g).map(x=>parseInt(x,16)/255).map(x=>x<=0.04045?x/12.92:((x+.055)/1.055)**2.4);
 return .2126*rgb[0]+.7152*rgb[1]+.0722*rgb[2];
}
function ratio(a,b){const x=l(a),y=l(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05)}
const text=[
 ['ink','bg'],['ink','surface'],['ink','surface-muted'],['ink','accent-soft'],
 ['muted','bg'],['muted','surface'],['muted','surface-muted'],
 ['nav-on','nav'],['nav-muted','nav'],['nav-on','nav-current'],
 ['on-accent','accent'],['on-accent','accent-hover'],['accent','bg'],
 ['accent','surface'],['accent','accent-soft'],['accent','accent-soft-hover'],
 ['info','info-soft'],['success','success-soft'],['success','bg'],['success','surface'],
 ['warning','warning-soft'],['warning','surface'],['warning','bg'],
 ['danger','danger-soft'],['danger','surface'],['danger','bg'],['danger','accent-soft']
];
const ui=[['control','surface'],['control','bg'],['focus','bg'],['focus','surface'],
 ['focus-inverse','nav'],['focus-inverse','nav-current'],['accent','surface-muted']];
for(const [name,css] of [['site',src],['demo',src+demo]]){
 colors=palette(css);
 const extra=name==='demo'?[['ink','brand-amber'],['muted','accent-soft'],['ink','amber-hover'],['brand-amber','nav']]:[];
 for(const [pairs,min] of [[[...text,...extra],4.5],[ui,3]]){
  for(const [a,b] of pairs)assert.ok(ratio(a,b)>=min,`${a}/${b}=${ratio(a,b).toFixed(2)} < ${min}`);
  console.log('PASS '+name+' '+pairs.length+' '+(min===4.5?'text':'control/focus')+' color pairs; minimum '+Math.min(...pairs.map(([a,b])=>ratio(a,b))).toFixed(2)+':1');
 }
}

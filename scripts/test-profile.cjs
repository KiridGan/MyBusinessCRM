// Private test profile. The production key is used only for a local equality check.
const fs=require('node:fs');
const path=require('node:path');
const project='ojwczpkaubyiiafrfzwb';
const origin='https://'+project+'.supabase.co';
const profilePath=path.join(__dirname,'../.test-environment.local.json');
const config=fs.readFileSync(path.join(__dirname,'../config.js'),'utf8');
const productionKey=config.match(/^\s*supabasePublishableKey:\s*['"]([^'"]*)['"]/m)?.[1];
function validProfile(profile,expected=project){
  return typeof productionKey==='string' && profile?.projectRef===expected &&
    typeof expected==='string' && /^[a-z0-9]+$/.test(expected) && Object.keys(profile).length===2 &&
    typeof profile.publishableKey==='string' && /^sb_publishable_[a-zA-Z0-9_-]+$/.test(profile.publishableKey) &&
    profile.publishableKey!==productionKey;
}
async function configure(key,send,file=profilePath){
  const profile={projectRef:project,publishableKey:key};
  if(!validProfile(profile)||fs.existsSync(file))throw Error('profile');
  const response=await send(origin+'/auth/v1/settings',{method:'GET',headers:{apikey:key},
    redirect:'error',cache:'no-store',signal:AbortSignal.timeout(12000)});
  if(!response.ok)throw Error('settings');
  const settings=await response.json();
  if(settings?.external?.email!==true)throw Error('email');
  fs.writeFileSync(file,JSON.stringify(profile)+'\n',{flag:'wx',mode:0o600});
  return {signupDisabled:settings.disable_signup===true,anonymousDisabled:(settings.external.anonymous_users??settings.external.anonymous)===false};
}
function promptMac(label){
  if(process.platform!=='darwin')throw Error('macOS');
  const result=require('node:child_process').spawnSync('/usr/bin/osascript',[
    '-e','on run argv','-e','set answer to display dialog (item 1 of argv) with title "МехДело · MyBusinessCRM-test" default answer "" with hidden answer buttons {"Отмена", "Далее"} default button 2 cancel button 1',
    '-e','return text returned of answer','-e','end run','--',label
  ],{encoding:'utf8',stdio:['ignore','pipe','ignore'],maxBuffer:8192});
  if(result.status!==0)throw Error('cancelled');
  return result.stdout.replace(/\r?\n$/,'');
}
module.exports={project,origin,profilePath,validProfile,configure,promptMac};
if(require.main===module){
  Promise.resolve().then(()=>{
    if(fs.existsSync(profilePath))throw Error('profile exists');
    return configure(promptMac('Вставьте Publishable key только проекта MyBusinessCRM-test ('+project+'). Будет проверен доступ к настройкам Auth.').trim(),fetch);
  }).then(flags=>{
    console.log('Профиль сохранён. Вход по email доступен.');
    if(!flags.signupDisabled||!flags.anonymousDisabled)console.log('Проверьте запрет самостоятельной регистрации и анонимных входов в Dashboard.');
  }).catch(()=>{
    console.error('Настройка остановлена. Проверьте существующий профиль, доступ к Auth, адрес проекта и тип ключа.');
    process.exitCode=1;
  });
}

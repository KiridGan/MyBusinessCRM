/* Explicit contact actions only; the raw customer fields are never used as URL schemes. */
(() => {
 'use strict';
 function dial(raw){
   const value=String(raw??'').trim();
   if(!/^\+?[0-9\s().\-–—]+$/.test(value))return '';
   const digits=value.replace(/\D/g,'');
   if(value.startsWith('+'))return /^[1-9]\d{6,14}$/.test(digits)?'tel:+'+digits:'';
   if(/^[78]\d{10}$/.test(digits))return 'tel:+7'+digits.slice(1);
   if(/^\d{10}$/.test(digits))return 'tel:+7'+digits;
   return '';
 }
 function map(raw){
   const value=String(raw??'').trim();
   if(!value)return '';
   const url=new URL('https://yandex.ru/maps/');
   url.searchParams.set('text',value);
   return url.href;
 }
 globalThis.CRMOrderCard={dial,map};
})();

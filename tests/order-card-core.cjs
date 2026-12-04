const assert=require('node:assert/strict');
require('../order-card-core.js');
const {dial,map}=CRMOrderCard;
for(const phone of ['+7 (999) 000-00-01','8(999)000 00 01','7 999 000–00–01','9990000001'])
  assert.equal(dial(phone),'tel:+79990000001');
assert.equal(dial('+31 612 345 678'),'tel:+31612345678');
for(const raw of ['','   ','123','+','javascript:void(0)','+7 999 000-00-01 доб. 2','89990000001 / 89990000002','7999#0000001'])
  assert.equal(dial(raw),'');
assert.equal(map('  '),'');
const address='  г. Пример, улица Тест, 9 & строение #2  ';
const url=new URL(map(address));
assert.equal(url.origin,'https://yandex.ru');
assert.equal(url.pathname,'/maps/');
assert.equal(url.searchParams.get('text'),address.trim());
assert.equal(url.searchParams.size,1);
assert.equal(url.hash,'');
assert.equal(new URL(map('javascript:void(0)')).protocol,'https:');
console.log('PASS order actions: safe tel links, empty/ambiguous values omitted, map address encoded only.');

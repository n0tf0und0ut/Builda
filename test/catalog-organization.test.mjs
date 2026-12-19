import test from 'node:test';
import assert from 'node:assert/strict';
import { replay, financialMonth } from '../builda-engine.mjs';

const date='2026-12-18';
const category=(id,name)=>({kind:'categoryCreate',categoryId:id,name});
const base=[category('cat-a','Accessories'),category('cat-b','Gifts'),
  {kind:'product',productId:'prod-a',name:'Phone case',categoryId:'cat-a',attributes:{}},
  {kind:'product',productId:'prod-b',name:'Book cover',categoryId:'cat-a',attributes:{}},
  {kind:'openingStock',product:'Phone case',amount:'24',quantity:'4',unit:'g'}];
const org=(id,kind,parentId,fields={},action='upsert')=>({kind:'catalogOrganization',action,
  record:{id,kind,parentId,...fields}});
const run=(...events)=>replay(events.map((event,i)=>({id:'event-'+(i+1),seq:i+1,event:{date,...event}})),date);
const tier=org('tier-a','tier','cat-b',{name:'Featured',descriptor:'Limited',position:2});
const collection=org('set-a','collection','tier-a',{name:'Seasonal',emoji:'🎁'});
const placement=org('prod-a','product','set-a',{status:'Available',visible:false});
const remove=(id,kind,parentId)=>org(id,kind,parentId,{},'delete');

test('presentation-only hierarchy preserves original classification, inventory, finances and unconfigured legacy records',()=>{
  const before=run(...base);
  assert.deepEqual(before.catalogOrganization,[]);
  const events=[org('catalog','catalog',null,{name:'Shop',separator:'•'}),org('cat-b','category',null,{name:'Featured gifts'}),tier,collection,placement];
  const after=run(...base,...events);
  assert.deepEqual(after.catalogOrganization,events.map(e=>e.record));
  const {catalogOrganization,...other}=after;
  const {catalogOrganization:ignored,...legacy}=before;
  assert.deepEqual(other,legacy);
  assert.equal(after.products.find(x=>x.id==='prod-a').categoryId,'cat-a');
  assert.ok(!catalogOrganization.some(x=>x.id==='prod-b'));
  assert.equal(financialMonth({...placement,date}),'');
  const restored=run(...base,...events,org('prod-a','product','set-a',{visible:true}));
  assert.equal(restored.catalogOrganization.find(x=>x.id==='prod-a').visible,true);
});

test('invalid parents, identities, cross-ledger references and cycles fail closed',()=>{
  for (const bad of [
    org('bogus','product','cat-a'), org('bogus','category',null),
    org('other','catalog',null), org('cat-a','category','catalog'),
    org('tier-a','tier','tier-a',{name:'Loop'}), org('child','collection','missing',{name:'Detached'}),
    org('tier-a','collection','cat-a',{name:'Reuse'}), org('prod-a','product','prod-b'),
    org('prod-a','product','cat-a',{position:-1}), org('prod-a','product','cat-a',{visible:'false'}),
  ]) assert.throws(()=>run(...base,tier,bad),/catalog|parent|root|kind/i);
  assert.throws(()=>run(category('borrowed','Another owner'),placement),/existing catalog product/);
});

test('groups with visible or hidden children cannot be deleted; empty group tombstones are reversible and block orphan attachments',()=>{
  assert.throws(()=>run(...base,tier,collection,remove('tier-a','tier','cat-b')),/Move all records/);
  assert.throws(()=>run(...base,tier,collection,placement,remove('set-a','collection','tier-a')),/Move all records/);
  assert.throws(()=>run(...base,remove('cat-a','category',null)),/Hide this base record/);
  const deletion=remove('set-a','collection','tier-a');
  const tombstoned=run(...base,tier,collection,deletion);
  assert.deepEqual(tombstoned.catalogOrganization.find(x=>x.id==='set-a'),{...collection.record,deleted:true});
  assert.throws(()=>run(...base,tier,collection,deletion,placement),/existing parent/);
  assert.deepEqual(run(...base,tier,collection,deletion,collection).catalogOrganization.find(x=>x.id==='set-a'),collection.record);
});

test('organization history cannot be overwritten by ledger corrections and does not leak across replays',()=>{
  assert.throws(()=>run(...base,tier,{kind:'correct',target:'event-6',reason:'History edit',replacement:null}),/dedicated workflow/);
  assert.deepEqual(run().catalogOrganization,[]);
});

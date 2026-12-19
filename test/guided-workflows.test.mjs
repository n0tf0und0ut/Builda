import test from 'node:test';
import assert from 'node:assert/strict';
import {createGuidedWorkflows} from '../src/guided-workflows.mjs';
import {handleUpdate} from '../src/app.mjs';
import {createPool, PostgresStore} from '../src/store/postgres.mjs';

function session(run,owner='71'){
  let image, posts=0, seq=0;
  const actor={id:owner}, chat={id:owner,type:'private'}, id=74;
  const api={
    async answerCallback(){},
    async sendMessage(who,text,keyboard){assert.equal(who,owner);posts++; image={text,keyboard};return {message_id:id};},
    async editMessage(who,mid,text,keyboard){assert.equal(who,owner);assert.equal(mid,id);image={text,keyboard};},
  };
  const render=(text,keyboard)=>{image={text,keyboard};};
  const dispatch=update=>run({update_id:++seq,...update},{api,render});
  const callback=(data,who=owner,where=chat)=>dispatch({callback_query:{id:'c'+seq,data,from:{id:who},message:{chat:where,message_id:id}}});
  const txt=text=>dispatch({message:{chat,from:actor,text}});
  const click=async q=>{
    const b=image?.keyboard?.inline_keyboard?.flat()?.find(b=>q instanceof RegExp?q.test(b.text):b.text===q);
    assert.ok(b,'Missing '+q+' in '+image?.text);await callback(b.callback_data);
  };
  return {callback,txt,click,api,get image(){return image;},get posts(){return posts;}};
}
function fakeForms(){
  const rows=new Map();let serial=0;
  const wrap=data=>({token:'00000000-0000-0000-0000-'+String(++serial).padStart(12,'0'),data:structuredClone(data)});
  return {
    async read(k){return structuredClone(rows.get(k)??null);},
    async start(k,data){if(!rows.has(k))rows.set(k,wrap(data));return this.read(k);},
    async update(k,token,data){if(rows.get(k)?.token!==token)return null;if(data===null)return rows.delete(k);rows.set(k,wrap(data));return this.read(k);},
    async drafts(){return [...rows.keys()].filter(k=>k.startsWith('guided:')).map(k=>k.slice(7));},
  };
}

test('independent forms survive restart; unarmed text and stale buttons cannot post',async()=>{
  const d=fakeForms(), writes=new Map();let handler;
  const definitions=[
    {id:'create-item',title:'Create item',section:'products',fields:[{key:'name',label:'Item name',kind:'text'},{key:'cost',label:'Cost',kind:'money'}],async submit(ctx,v){writes.set(ctx.requestKey,v);return 'Item saved.';}},
    {id:'open-item',title:'Open item',section:'setup',fields:[{key:'qty',label:'Quantity',kind:'integer'}],async submit(ctx,v){writes.set(ctx.requestKey,v);return 'Opened.';}},
  ];
  const start=()=>createGuidedWorkflows(definitions,{formsFor:()=>d,clock:()=>Date.parse('2026-12-10T17:00Z')});
  handler=start();const s=session((u,c)=>handler(u,{...c,ownerId:'71',store:{}}));
  await s.callback('gw:o:create-item');
  assert.equal(await s.txt('Unrelated conversation'),false);
  await s.click('Type Item name');
  await s.txt('Synthetic product');
  await s.click('Save draft');
  await s.callback('gw:o:open-item');
  await s.click('2');await s.click('Use amount');await s.click('Save draft');
  handler=start();await s.callback('gw:drafts');
  assert.equal(s.image.keyboard.inline_keyboard.flat().filter(x=>x.callback_data.startsWith('gw:o:')).length,2);
  await s.click('Create item');
  for(const v of ['1','2','.','5','0'])await s.click(v);
  await s.click('Use amount');
  assert.equal(writes.size,0);
  const confirm=s.image.keyboard.inline_keyboard.flat().find(x=>x.text==='Confirm').callback_data;
  await Promise.all([s.callback(confirm),s.callback(confirm)]);
  assert.equal(writes.size,1);
  assert.deepEqual([...writes.values()][0],{name:'Synthetic product',cost:'12.50'});
  assert.equal(await s.callback('gw:o:open-item','72',{id:'72',type:'private'}),false);
});

test('first-time catalog setup uses mobile controls and returns to the waiting product form', {skip:!process.env.TEST_DATABASE_URL}, async()=>{
  const pool=await createPool(process.env.TEST_DATABASE_URL), store=new PostgresStore(pool,'e'.repeat(64)), owner='guided-catalog-'+crypto.randomUUID();
  const s=session((u,{api})=>handleUpdate(u,{api,store,orders:{},ownerId:owner}),owner);
  try{
    await store.migrate();
    await s.callback('owner:open');
    await s.click('Products'); await s.click('Create product');await s.click('Type Product name');await s.txt('Synthetic item');
    assert.match(s.image.text,/No eligible records/);
    await s.click('Create a record');await s.click('Type Category name');await s.txt('Synthetic category');await s.click('Confirm');
    assert.match(s.image.text,/Continue your previous form/);
    await s.click('Synthetic category');await s.click('Countable units');
    await s.click('Type Description');await s.txt('Synthetic description');
    assert.equal((await store.state(owner)).state.products.length,0);
    await s.click('Confirm');
    const item=(await store.state(owner)).state.products.find(x=>x.name==='Synthetic item');
    assert.equal(item.inventoryUnit,'unit');assert.equal(item.published,false);
    assert.equal(item.description,'Synthetic description');
    async function type(label,value){await s.click('Type '+label);await s.txt(value);}
    async function number(value){for(const digit of value)await s.click(digit);await s.click('Use amount');}
    await s.click('Home');await s.click('Inventory');await s.click('Record opening stock');
    await s.click('Synthetic item');await s.click('countable unit');await number('3');await number('15');await s.click('Skip');await s.click('Confirm');
    await s.click('Home');await s.click('Customers');await s.click('Create customer');
    await type('Name','Synthetic customer');await s.click('Skip');await s.click('Skip');await s.click('Confirm');
    await s.click('Customers');await s.click('Edit customer contact or note');await s.click('Synthetic customer');await s.click('Update note');await type('New value','Synthetic note');await s.click('Confirm');
    await s.click('Home');await s.click('Record activity');await s.click('Record settled cash sale');
    await s.click('Synthetic item');await s.click('countable unit');await number('1');await number('25');await s.click('pickup');
    assert.match(s.image.text,/No eligible records/);
    await s.click('Create a record');await type('Account name','Synthetic checking');
    await s.click('business');await number('0');await s.click('Confirm');
    assert.match(s.image.text,/Continue your previous form/);await s.click(/Synthetic checking/);
    await s.click('Synthetic customer');await s.click('Skip');await s.click('Confirm');
    const result=(await store.state(owner)).state;
    assert.equal(result.summary.businessCash,2500);
    assert.equal(result.products[0].weight,2_000_000_000);
    assert.equal(result.customers[0].note,'Synthetic note');
    assert.equal(result.customers[0].sales,1);
    await s.click('Home');await s.click('Inventory');await s.click('Reconcile physical stock');await s.click('Synthetic item');
    await number('1');await type('Reason for the adjustment','Synthetic physical count');
    await s.click('Confirm');
    assert.equal((await store.state(owner)).state.products[0].weight,1_000_000_000);
    assert.equal(s.posts,1);
  }finally{
    for(const table of ['builda_owner_forms','builda_owner_dashboard','builda_ledger_heads'])await pool.query('DELETE FROM '+table+' WHERE owner_id=$1',[owner]);
    await pool.end();
  }
});

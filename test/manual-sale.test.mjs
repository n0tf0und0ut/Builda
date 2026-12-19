import assert from 'node:assert/strict';
import test from 'node:test';
import { dayAt, replay } from '../builda-engine.mjs';
import { createGuidedWorkflows } from '../src/guided-workflows.mjs';
import { routineWorkflows } from '../src/routine-workflows.mjs';
import { financeWorkflows } from '../src/finance-workflows.mjs';
import { createPool, PostgresStore } from '../src/store/postgres.mjs';

const today='2026-12-10', owner='77';
const seed=date=>[
  {kind:'account',domain:'business',name:'Till',amount:'0'},
  {kind:'categoryCreate',categoryId:'cat',name:'Food',fields:[]},
  {kind:'product',productId:'apples',name:'Apple',categoryId:'cat',attributes:{},inventoryUnit:'unit'},
  {kind:'product',productId:'pears',name:'Pear',categoryId:'cat',attributes:{},inventoryUnit:'unit'},
  {kind:'openingStock',product:'Apple',productId:'apples',productSnapshot:{productId:'apples',name:'Apple',categoryId:'cat',categoryName:'Food',attributes:{}},quantity:'3',unit:'unit',amount:'3'},
  {kind:'openingStock',product:'Pear',productId:'pears',productSnapshot:{productId:'pears',name:'Pear',categoryId:'cat',categoryName:'Food',attributes:{}},quantity:'3',unit:'unit',amount:'3'},
  {kind:'customer',customerId:'alex',name:'Named customer'},
  {kind:'creditIssue',customer:'Named customer',customerId:'alex',creditType:'goodwill',amount:'8.05',reason:'Documented adjustment'},
].map(e=>({...e,date}));
const guid=()=>crypto.randomUUID();
function fakeForms(){
  const rows=new Map();
  const wrap=data=>({token:guid(),data:structuredClone(data)});
  return {
    async read(k){return structuredClone(rows.get(k)??null);},
    async start(k,data){if(!rows.has(k))rows.set(k,wrap(data));return this.read(k);},
    async update(k,token,data){if(rows.get(k)?.token!==token)return null;if(data===null)return rows.delete(k);rows.set(k,wrap(data));return this.read(k);},
    async drafts(){return [...rows.keys()].filter(k=>k.startsWith('guided:')).map(k=>k.slice(7));},
  };
}
test('simulated Telegram owner records two lines as exactly one settled sale and one loyalty stamp',async()=>{
  const rows=seed(today).map((event,i)=>({event,id:guid(),seq:i+1})), writes=[];
  const store={state:async()=>({rows,version:rows.length,state:replay(rows,today)}),async appendManualSale(_o,events,opts){
    assert.equal(opts.expectedRevision,rows.length);
    writes.push(opts.requestKey);
    rows.push(...events.map((event,i)=>({event,id:guid(),seq:rows.length+i+1})));
    return {};
  }};
  const forms=fakeForms(), handle=createGuidedWorkflows(routineWorkflows,{formsFor:()=>forms,clock:()=>Date.parse(today+'T17:00Z')});
  let view, seq=0;
  const ctx={store,ownerId:owner,api:{async answerCallback(){}},render:(text,keyboard)=>view={text,keyboard}};
  const callback=data=>handle({update_id:++seq,callback_query:{id:'c'+seq,data,from:{id:owner},message:{message_id:3,chat:{id:owner,type:'private'}}}},ctx);
  const button=label=>view.keyboard.inline_keyboard.flat().find(b=>label instanceof RegExp?label.test(b.text):label===b.text);
  const click=async label=>{assert.ok(button(label),'Missing '+label+' in '+view?.text);await callback(button(label).callback_data);};
  const amount=async value=>{for(const ch of value)await click(ch);await click('Use amount');};
  await callback('gw:o:new-manual-order');
  await click('2');
  await click('Apple');await click('countable unit');await amount('2');await amount('7.50');
  await click('Pear');await click('countable unit');await amount('1');await amount('92.50');
  await click('Named customer');await click(/goodwill/);await amount('8.05');await amount('91.95');
  await click('pickup');await click(/Till/);await click('Skip');
  assert.match(view.text,/Cash received: \$91\.95/);
  assert.equal(writes.length,0);
  const confirm=button('Confirm').callback_data;
  await callback(confirm);await callback(confirm);
  assert.equal(writes.length,1);
  const s=replay(rows,today);
  assert.equal(s.summary.businessCash,9195);
  assert.equal(s.sales.length,2);
  assert.equal(s.loyaltyStamps.length,1);
  assert.equal(s.customerCredits[0].remaining,0);
  assert.deepEqual(s.products.map(p=>p.weight),[1_000_000_000,2_000_000_000]);
});

test('PostgreSQL multi-line append rolls back every line on oversell and persists one idempotent settlement', {skip:!process.env.TEST_DATABASE_URL},async()=>{
  const pool=await createPool(process.env.TEST_DATABASE_URL), store=new PostgresStore(pool,'f'.repeat(64)), id='manual-'+guid(), date=dayAt(Date.now());
  try{
    await store.migrate();
    // The existing isolated database accepts non-UUID owner IDs, but ledger record identity is UUID.
    const [cat,apples,pears,customer]=Array.from({length:4},guid);
    const ids={cat,apples,pears,alex:customer};
    for(const event of seed(date)){
      for(const key of ['categoryId','productId','customerId'])if(event[key])event[key]=ids[event[key]];
      if(event.productSnapshot)event.productSnapshot={...event.productSnapshot,productId:event.productId,categoryId:cat};
      await store.append(id,event);
    }
    const before=await store.state(id,date);
    const lines=before.state.products.map((p,i)=>({kind:'sale',date,orderId:'manual-test',closeOrder:i===1,
      settled:true,product:p.name,productId:p.id,productSnapshot:{productId:p.id,name:p.name,categoryId:cat,categoryName:'Food',attributes:{}},
      quantity:i?'99':'1',unit:'unit',amount:'50',received:'50',method:'pickup',account:'Till',customer:'Named customer',customerId:customer}));
    await assert.rejects(()=>store.appendManualSale(id,lines,{requestKey:'confirmation',expectedRevision:before.version}),/exceeds recorded inventory/);
    assert.equal((await store.state(id,date)).version,before.version);
    lines[1].quantity='1';
    const raced=await Promise.all([store.appendManualSale(id,lines,{requestKey:'confirmation',expectedRevision:before.version}),store.appendManualSale(id,lines,{requestKey:'confirmation',expectedRevision:before.version})]);
    assert.equal(raced.filter(r=>r.duplicate).length,1);
    const after=await store.state(id,date);
    assert.equal(after.version,before.version+2);
    assert.equal(after.state.summary.businessCash,10000);
    assert.equal(after.state.loyaltyStamps.length,1);
  }finally{await pool.end();}
});

test('simulated Telegram correction previews cash and principal, then appends one audit event',async()=>{
  const rows=[
    {kind:'account',domain:'business',name:'Till',amount:'100'},
    {kind:'borrow',account:'Till',name:'Loan',amount:'80'},
    {kind:'repay',account:'Till',name:'Loan',amount:'20'},
  ].map((event,i)=>({event:{...event,date:today},id:guid(),seq:i+1}));
  const store={state:async()=>({rows,version:rows.length,state:replay(rows,today)}),async append(_o,event,opts){
    assert.equal(opts.expectedRevision,3);rows.push({event,id:guid(),seq:4});return {};
  }};
  const forms=fakeForms(), handle=createGuidedWorkflows(financeWorkflows,{formsFor:()=>forms,clock:()=>Date.parse(today+'T17:00Z')});
  let view,seq=0;
  const ctx={store,ownerId:owner,api:{async answerCallback(){}},render:(text,keyboard)=>view={text,keyboard}};
  const chat={id:owner,type:'private'};
  const callback=data=>handle({update_id:++seq,callback_query:{id:'c'+seq,data,from:{id:owner},message:{message_id:3,chat}}},ctx);
  const click=async label=>{
    const b=view.keyboard.inline_keyboard.flat().find(b=>label instanceof RegExp?label.test(b.text):label===b.text);
    assert.ok(b,'Missing '+label+' in '+view?.text);await callback(b.callback_data);
  };
  await callback('gw:o:finance-correction');
  await click(/Debt principal repaid/);await click('replace amount');
  await click('2');await click('5');await click('Use amount');await click('Type Reason');
  await handle({update_id:++seq,message:{from:{id:owner},chat,text:'Bank statement'}},ctx);
  assert.match(view.text,/Till: \$160\.00 → \$155\.00/);
  assert.match(view.text,/Business debt: \$60\.00 → \$55\.00/);
  assert.equal(rows.length,3);
  await click('Confirm');
  assert.equal(rows.length,4);
  assert.equal(rows[2].event.amount,'20');
  assert.equal(rows[3].event.kind,'correct');
  assert.equal(rows[3].event.target,rows[2].id);
  assert.equal(replay(rows,today).summary.debt,5500);
});

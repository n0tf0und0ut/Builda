import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createPool, PostgresStore } from '../src/store/postgres.mjs';
import { OrderService, checkoutCredits } from '../src/order-service.mjs';
import { dayAt } from '../builda-engine.mjs';
import { handleUpdate } from '../src/app.mjs';
import { createCustomerIdentityRequest, consentCustomerIdentity, resolveLedgerCustomer, reviewCustomerIdentity } from '../src/customer-identity.mjs';

test('Telegram consent and owner verification link only future orders, preserving original ownership', {skip:!process.env.TEST_DATABASE_URL}, async()=>{
  const pool=await createPool(process.env.TEST_DATABASE_URL);
  const store=new PostgresStore(pool,'d'.repeat(64)),orders=new OrderService(store);
  const owner='identity-'+randomUUID(),customer=randomUUID(),other=randomUUID(),actor='910011',wrong='910012',date=dayAt(Date.now());
  const add=(event,key)=>store.append(owner,{...event,date},{requestKey:key});
  let update_id=0,latest;
  const api={
    answerCallback:async()=>{},
    call:async method=>{assert.equal(method,'getMe');return {username:'BuildaFixtureBot'};},
    sendMessage:async (to,text,keyboard)=>{latest={to,text,keyboard};return {message_id:6};},
    editMessage:async (to,_id,text,keyboard)=>{latest={to,text,keyboard};},
  };
  const msg=(id,text,type='private')=>handleUpdate({update_id:++update_id,message:{from:{id},chat:{id,type},text}},{api,store,orders,ownerId:owner});
  const tap=(id,data,message_id=6)=>handleUpdate({update_id:++update_id,callback_query:{id:String(update_id),data,from:{id},message:{message_id,chat:{id,type:'private'}}}},{api,store,orders,ownerId:owner});
  const click=(id,label)=>{
    const button=latest.keyboard?.inline_keyboard.flat().find(b=>typeof label==='string'?b.text===label:label.test(b.text));
    assert.ok(button,'Missing '+String(label)+': '+latest.text);
    return tap(id,button.callback_data);
  };
  try{
    await store.migrate(); await orders.migrate();
    await add({kind:'customer',customerId:customer,name:'Manual Client'},'manual');
    await add({kind:'customer',customerId:other,name:'Other Client'},'other');
    const credit=await add({kind:'creditIssue',customerId:customer,customer:'Manual Client',creditType:'goodwill',amount:'30.00',reason:'Synthetic credit'},'credit');
    await msg(owner,'/start');
    await click(owner,'Manage'); await click(owner,'Customers'); await click(owner,'Customer links');
    await click(owner,'Create link invitation'); await click(owner,'Manual Client'); await click(owner,'Confirm');
    const token=/\?start=link_([-_\w]{32})/.exec(latest.text)?.[1];
    assert.ok(token,latest.text);
    await msg(actor,'/start link_'+token,'group');
    assert.equal(latest.to,owner);
    await msg(actor,'/start link_'+token);
    assert.equal(latest.to,actor); assert.doesNotMatch(latest.text,/Manual Client|30\.00/);
    assert.equal(await resolveLedgerCustomer(pool,owner,actor),'telegram:'+actor);
    const consent=latest.keyboard.inline_keyboard[0][0].callback_data;
    await tap(actor,consent);
    const code=/[0-9A-F]{10}/.exec(latest.text)?.[0];assert.ok(code);
    await tap(wrong,consent);
    assert.match(latest.text,/no longer available/);
    assert.equal(await resolveLedgerCustomer(pool,owner,actor),'telegram:'+actor);
    await tap(owner,'il:list:0');
    assert.match(latest.text,new RegExp(code));
    const approval=latest.keyboard.inline_keyboard.flat().find(b=>b.text.includes('Approve')).callback_data;
    await tap(wrong,approval);
    assert.equal(await resolveLedgerCustomer(pool,owner,actor),'telegram:'+actor);
    await tap(owner,approval,5);
    assert.equal(await resolveLedgerCustomer(pool,owner,actor),'telegram:'+actor);
    await tap(owner,approval);
    assert.match(latest.text,/linked/);
    await tap(owner,approval);
    assert.match(latest.text,/already linked/);
    assert.equal(await resolveLedgerCustomer(pool,owner,actor),customer);
    assert.equal((await store.state(owner)).state.customerCredits.find(x=>x.id===credit.id).remaining,3000);

    const group=randomUUID(), p=randomUUID();
    await add({kind:'account',name:'Cash',domain:'business',amount:'0.00'},'cash');
    await add({kind:'categoryCreate',categoryId:group,name:'Pantry',fields:[]},'category');
    await add({kind:'product',productId:p,categoryId:group,name:'Sample',attributes:{}},'sample');
    await add({kind:'openingStock',product:'Sample',productId:p,productSnapshot:{productId:p,name:'Sample',categoryId:group,categoryName:'Pantry',attributes:{}},quantity:'20',unit:'g',amount:'10.00'},'stock');
    await add({kind:'productPricing',product:'Sample',pricing:{unitPrices:{g:'12.00'},quantityDiscounts:[]}},'pricing');
    await orders.add(owner,actor,p,'10','g','add');
    const order=await orders.submit(owner,actor,'Platform display only','submit');
    await assert.rejects(orders.customerDetail(owner,order.id,wrong));
    for(const status of ['accepted','processing','ready'])await orders.transition(owner,order.id,status,'to:'+status);
    const draft=await orders.openSettlement(owner,order.id);
    assert.equal(draft.selection.customerId,customer);
    assert.deepEqual(draft.selection.credits.map(c=>c.id),[credit.id]);
    await store.fulfillOrder(owner,order.id,{account:'Cash',method:'pickup',cashReceived:'100.00',creditId:credit.id,creditApplied:'20.00'});
    const state=(await store.state(owner)).state;
    assert.equal(state.sales.at(-1).customerId,customer);
    assert.equal(state.customerCredits.find(x=>x.id===credit.id).remaining,1000);
    assert.equal(state.accounts.find(x=>x.name==='Cash').balance,10000);
    assert.equal((await orders.customerDetail(owner,order.id,actor)).order.customer_id,actor);
    await orders.add(owner,actor,p,'1','g','before-unlink-add');
    const beforeUnlink=await orders.submit(owner,actor,'Linked customer','before-unlink-submit');
    await tap(owner,'il:list:0');await click(owner,'Active links');await click(owner,'Manual Client');
    await click(owner,'Confirm unlink');
    assert.match(latest.text,/open orders/);
    await orders.cancelCustomer(owner,beforeUnlink.id,actor,'cancel-before-unlink');
    await tap(owner,'il:active:0');await click(owner,'Manual Client');await click(owner,'Confirm unlink');
    assert.match(latest.text,/Verified link removed/);
    assert.equal(await resolveLedgerCustomer(pool,owner,actor),'telegram:'+actor);
    assert.equal((await store.state(owner)).state.sales.at(-1).customerId,customer);


    const blocked=await createCustomerIdentityRequest(store,owner,other,'blocked');
    await consentCustomerIdentity(store,owner,'910013',blocked);
    await orders.add(owner,'910013',p,'1','g','open-add');
    const open=await orders.submit(owner,'910013','Another platform identity','open-submit');
    let r=(await pool.query("SELECT id FROM builda_customer_identity_requests WHERE owner_id=$1 AND request_key='blocked'",[owner])).rows[0];
    await assert.rejects(reviewCustomerIdentity(store,owner,r.id,'approve'),/open orders/);
    await orders.cancelCustomer(owner,open.id,'910013','close-open');
    await add({kind:'customer',customerId:'telegram:910013',name:'Distinct prior customer'},'prior');
    await assert.rejects(reviewCustomerIdentity(store,owner,r.id,'approve'),/separate financial history/);
    await pool.query("UPDATE builda_customer_identity_requests SET expires_at=clock_timestamp()-INTERVAL '1 second' WHERE id=$1",[r.id]);
    await assert.rejects(reviewCustomerIdentity(store,owner,r.id,'approve'),/no longer available/);
  }finally{
    for(const table of ['builda_owner_forms','builda_order_actions','builda_cart_actions','builda_orders','builda_carts','builda_owner_dashboard','builda_customer_identity_requests','builda_ledger_heads'])
      await pool.query('DELETE FROM '+table+' WHERE owner_id=$1',[owner]).catch(()=>{});
    await pool.end();
  }
});

test('checkout does not offer partial or multi-line reward redemption',()=>{
  const owner='verified-customer';
  const state={customerCredits:[
    {id:'reward',customerId:owner,type:'reward',original:900,remaining:900},
    {id:'not-full',customerId:owner,type:'reward',original:900,remaining:100},
    {id:'separate',customerId:'unverified',type:'reward',original:100,remaining:100},
    {id:'goodwill',customerId:owner,type:'goodwill',original:600,remaining:600},
  ]};
  assert.deepEqual(checkoutCredits(state,owner,800,1),[{id:'goodwill',type:'goodwill',amount:600}]);
  assert.deepEqual(checkoutCredits(state,owner,900,2),[{id:'goodwill',type:'goodwill',amount:600}]);
  assert.deepEqual(checkoutCredits(state,owner,900,1),[{id:'reward',type:'reward',amount:900},{id:'goodwill',type:'goodwill',amount:600}]);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { handleUpdate } from '../src/app.mjs';
import { createPool, PostgresStore } from '../src/store/postgres.mjs';

const enabled=Boolean(process.env.TEST_DATABASE_URL);
test('Telegram statements, close and reopened correction reconcile original and amended balances', {skip:!enabled}, async t=>{
  let now='2026-11-01T23:00:00Z';
  t.mock.method(Date,'now',()=>Date.parse(now));
  const pool=await createPool(process.env.TEST_DATABASE_URL), secret='4'.repeat(64);
  const owner='tg-month-test-'+randomUUID();
  let store=new PostgresStore(pool,secret), sequence=0, messageCount=0;
  const chat={id:owner,type:'private'}, from={id:owner}, id=711;
  let last={};
  const api={
    async answerCallback(){},
    async editMessage(to,mid,text,keyboard){ assert.equal(to,owner);assert.equal(mid,id);last={text,keyboard}; },
    async sendMessage(to,text,keyboard){ assert.equal(to,owner);messageCount++;last={text,keyboard};return {message_id:id}; },
  };
  const run=u=>handleUpdate({update_id:++sequence,...u},{api,store,ownerId:owner,orders:{}});
  const button=(pattern)=>{
    const found=last.keyboard.inline_keyboard.flat().find(x=>pattern instanceof RegExp?pattern.test(x.text):x.text===pattern);
    assert.ok(found,'Missing '+pattern+' on '+last.text);
    return found.callback_data;
  };
  const tap=data=>run({callback_query:{id:'test-'+sequence,data,from,message:{chat,message_id:id}}});
  const click=label=>tap(button(label));
  const reply=text=>run({message:{from,chat,text,reply_to_message:{message_id:id,text:last.text}}});
  const verify=async (label,digits,note)=>{
    await click(label);
    for(const digit of digits)await click(digit);
    await reply(note);
    await click('Verify matching balance');
  };
  try{
    await store.migrate();
    await run({message:{from,chat,text:'/menu'}});
    const value=async digits=>{for(const digit of digits)await click(digit);await click('Use this value');};
    await click('Record activity');await click('Other entries');await click('Quick accounting');
    await click('Cash and accounts');await click('Open account');await reply('Business cash');await click('business');await value('100');await click('Confirm and record');
    await click('Accounting home');
    await click('Cash and accounts');await click('Open account');await reply('Personal cash');await click('personal');await value('50');await click('Confirm and record');
    await click('Accounting home');
    now='2026-11-10T23:00:00Z';
    await click('Cash and accounts');await click('Record expense');await click('Change date');await click('9');await click('Business cash');await reply('Supplies');await value('25');await click('Confirm and record');
    await click('Accounting home');
    await click('Cash and accounts');await click('Transfer between accounts');await click('Business cash');await click('Personal cash');await value('10');await click('Confirm and record');
    now='2026-12-02T23:00:00Z';
    await click('Accounting home');await click('Cash and accounts');await click('Record cash inflow');await click('Business cash');await value('40');await click('Confirm and record');
    now='2026-12-18T23:00:00Z';
    await click('Main menu');
    await click('Manage');await click('Finances');await click('Monthly close');
    assert.match(last.text,/2026-11/);
    assert.match(button(/Business cash.*\$65\.00/),/^mp:v:/);
    // Simulate a transport failure before the post; ordinary text and the
    // pending receipt must still be recoverable without a Reply gesture.
    store.reconcileMonthAccount=async()=>{throw new Error('transient fixture');};
    assert.match(button(/Personal cash.*\$60\.00/),/^mp:v:/);
    await click(/Business cash/);
    for(const digit of '6499')await click(digit);
    assert.ok(!last.keyboard.inline_keyboard.flat().some(x=>x.text==='Verify matching balance'));
    await click('Cancel');
    await click(/Business cash/);
    for(const digit of '6500')await click(digit);
    await click('Type reference');
    await run({message:{from,chat,text:'Synthetic November business statement'}});
    await click('Verify matching balance');
    assert.match(last.text,/couldn’t be saved/);
    store=new PostgresStore(pool,secret);
    assert.equal((await store.monthStatus(owner,'2026-11')).accounts.find(x=>x.name==='Business cash').reconciled,false);
    await click('Monthly close');await click('Verify confirmation');
    await verify(/Personal cash/,'6000','Synthetic November personal statement');
    await click('Review month close');
    const confirm=button('Confirm monthly close');
    store=new PostgresStore(pool,secret);
    await Promise.all([tap(confirm),tap(confirm)]);
    let status=await store.monthStatus(owner,'2026-11');
    assert.equal(status.closed,true);
    assert.equal(status.audit.filter(e=>e.action==='close').length,1);
    await assert.rejects(store.append(owner,{kind:'expense',date:'2026-11-12',account:'Business cash',category:'Supplies',amount:'1.00'}),/closed books/);
    await click('Main menu');
    await click('Manage');await click('Finances');await click('Monthly close');
    await click('Reopen month');
    await reply('Synthetic statement correction');
    await click('Confirm reopen');
    await click('Main menu');
    await click('Record activity');await click('Other entries');await click('Quick accounting');await click('Fix ledger entries');await click('Correct a recorded amount');await click(/expense/);
    await value('24');await reply('Corrected receipt');await click('Confirm and record');
    await click('Main menu');
    await click('Manage');await click('Finances');await click('Monthly close');
    assert.match(button(/Business cash.*\$66\.00/),/^mp:v:/);
    await verify(/Business cash/,'6600','Amended synthetic business statement');
    status=await store.monthStatus(owner,'2026-11');
    if(!status.accounts.find(a=>a.name==='Personal cash').reconciled)
      await verify(/Personal cash/,'6000','Confirmed synthetic personal statement');
    await click('Review month close');
    await click('Confirm monthly close');
    status=await store.monthStatus(owner,'2026-11');
    assert.equal(status.closed,true);
    assert.deepEqual(status.audit.map(x=>x.action),['close','reopen','close']);
    assert.deepEqual(status.accounts.map(a=>[a.name,a.ledgerCents]).sort(),[['Business cash',6600],['Personal cash',6000]]);
    await click('Main menu');await click('Record activity');await click('Other entries');await click('Quick accounting');
    await click('Debt and assets');await click('Record new borrowing');await reply('Synthetic loan');await click('Business cash');await value('50');await click('Confirm and record');
    await click('Accounting home');await click('Debt and assets');await click('Repay debt principal');await click(/Synthetic loan/);await click('Business cash');await value('10');await click('Confirm and record');
    await click('Accounting home');await click('Bills and receivables');await click('Record supplier bill');await reply('Synthetic vendor');await click('business');await reply('Supplies');await value('12');await click('Confirm and record');
    await click('Accounting home');await click('Bills and receivables');await click('Pay supplier bill');await click(/Synthetic vendor/);await click('Business cash');await value('4');await click('Confirm and record');
    const active=(await store.state(owner)).state;
    assert.equal(active.debts.find(d=>d.name==='Synthetic loan').balance,4000);
    assert.equal(active.payables.find(d=>d.name==='Synthetic vendor').balance,800);
    assert.equal(active.accounts.find(a=>a.name==='Business cash').balance,14200);
    assert.equal(messageCount,1);
  } finally {
    for(const table of ['builda_owner_forms','builda_accounting_drafts','builda_owner_dashboard','builda_ledger_heads'])
      await pool.query('DELETE FROM '+table+' WHERE owner_id=$1',[owner]).catch(()=>{});
    await pool.end();
  }
});

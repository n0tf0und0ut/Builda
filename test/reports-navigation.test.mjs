import test from 'node:test';
import assert from 'node:assert/strict';
import { handleMonthUpdate } from '../src/month-telegram.mjs';
import { takeHomeDashboard } from '../src/take-home-dashboard.mjs';

async function monthly(overrides={}, action='monthly'){
  let result;
  const ownerId='3', user={id:3}, chat={id:3,type:'private'};
  const accounts=Array.from({length:12},(_,i)=>({
    name:'Cash '+i,domain:'business',ledgerCents:2500,reconciled:i!==11,
  }));
  const store={pool:{query:async()=>({rows:[]})},monthStatus:async()=>({month:'2026-11',accounts,closed:false,...overrides})};
  assert.equal(await handleMonthUpdate({callback_query:{id:'check',data:action,from:user,message:{chat}}},{
    api:{answerCallback:async()=>{}},store,ownerId,today:'2026-12-19',
    render:(text,keyboard)=>{result={text,keyboard};},
  }),true);
  return result;
}

test('monthly review surfaces the next unchecked account even if it is on a later page',async()=>{
  const open=await monthly();
  const rows=open.keyboard.inline_keyboard;
  assert.match(open.text,/Open\. 11 of 12 accounts verified/);
  assert.deepEqual(rows[0][0],{text:'Verify Cash 11 · $25.00',callback_data:'mp:v:2026-11:11'});
  assert.equal(rows.flat().filter(b=>b.callback_data==='mp:v:2026-11:11').length,1);
  assert.ok(!rows.flat().some(b=>b.text==='Later month'));
  const next=await monthly({},'mp:p:2026-11:1');
  assert.ok(next.keyboard.inline_keyboard.flat().some(b=>b.callback_data==='mp:v:2026-11:10'));
  assert.equal(next.keyboard.inline_keyboard.flat().filter(b=>b.callback_data==='mp:v:2026-11:11').length,1);
});

test('locked and closed reviews do not advertise unavailable verification actions',async()=>{
  const locked=await monthly({lockedBy:'2026-12'});
  assert.match(locked.text,/Reopen 2026-12 before changing/);
  assert.ok(!locked.keyboard.inline_keyboard.flat().some(b=>b.callback_data.startsWith('mp:v:')));
  assert.match(locked.text,/Cash 0/);
  const closed=await monthly({closed:true});
  assert.equal(closed.keyboard.inline_keyboard[0][0].callback_data,'mp:r:2026-11');
  assert.ok(!closed.keyboard.inline_keyboard.flat().some(b=>b.callback_data.startsWith('mp:v:')));
});

test('take-home puts missing closes first without hiding action planning or amounts verification labels',()=>{
  const result=takeHomeDashboard({summary:{sustainable:200000},verifiedMonths:[],journal:[],decisions:[]},[],'2026-12-18');
  assert.equal(result.keyboard.inline_keyboard[0][0].callback_data,'monthly');
  assert.ok(result.keyboard.inline_keyboard.flat().some(b=>b.callback_data==='gw:o:take-home-action'));
  assert.match(result.text,/Next: Verify the missing monthly closes/);
  assert.match(result.text,/Gap to \$2,400: Not established/);
  assert.match(result.text,/recorded owner cash · not verified/);
});

test('monthly review omits the earlier-month button at the minimum supported date',async()=>{
  const earliest=await monthly({month:'1900-01',accounts:[]},'mp:o:1900-01');
  const controls=earliest.keyboard.inline_keyboard.flat();
  assert.match(earliest.text,/No eligible accounts/);
  assert.ok(!controls.some(b=>b.text==='Earlier month'));
  assert.ok(controls.some(b=>b.text==='Later month'&&b.callback_data==='mp:o:1900-02'));
  const following=await monthly({month:'1900-02',accounts:[]},'mp:o:1900-02');
  assert.ok(following.keyboard.inline_keyboard.flat().some(b=>b.text==='Earlier month'&&b.callback_data==='mp:o:1900-01'));
});

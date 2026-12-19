import assert from 'node:assert/strict';
import test from 'node:test';
import { executeCallback } from '../src/commands.mjs';
import { financeWorkflows } from '../src/finance-workflows.mjs';
import { ownerMoneyPage } from '../src/owner-money.mjs';
import { ownerSectionScreen } from '../src/owner-navigation.mjs';
import { takeHomeDashboard } from '../src/take-home-dashboard.mjs';

const by=id=>financeWorkflows.find(w=>w.id===id);
test('take-home directs the owner to Cash protections with six verified closes but no established amount',()=>{
  const state={summary:{sustainable:null},verifiedMonths:['2026-06','2026-07','2026-08','2026-09','2026-10','2026-11'],journal:[],decisions:[]};
  const view=takeHomeDashboard(state,[],'2026-12-18');
  assert.match(view.text,/Next: Check current cash protections/);
  const button=view.keyboard.inline_keyboard[0][0];
  assert.equal(button.text,'Cash protections');
  assert.match(ownerMoneyPage(button.callback_data,state).text,/^Cash protections/);
  assert.ok(view.keyboard.inline_keyboard.flat().some(b=>b.text==='Business insights'));
});

test('finance Help points to the guided read-only scenario',async()=>{
  const help=await executeCallback('helpfinance',{ownerId:'owner',today:'2026-12-18',store:{}});
  const scenario=by('finance-scenario');
  assert.equal(help.keyboard.inline_keyboard.flat().find(b=>b.text==='Cash scenarios').callback_data,'gw:o:'+scenario.id);
  assert.equal(scenario.readOnly,true);
  assert.equal(scenario.resultLabel,'Run scenario');
});

test('finance action labels accurately describe writes',()=>{
  const debt=by('debt-payment-review'),loyalty=by('finance-reward-audit');
  assert.equal(debt.title,'Record debt payment coverage');
  assert.equal(loyalty.title,'Acknowledge loyalty exception');
  assert.ok(ownerSectionScreen('finances').rows.flat().some(b=>b.text===debt.title&&b.callback_data==='gw:o:'+debt.id));
  assert.ok(ownerMoneyPage('owner:money:cash',{}).keyboard.inline_keyboard.flat().some(b=>b.text===debt.title));
  assert.ok(ownerSectionScreen('credit-loyalty').rows.flat().some(b=>b.text===loyalty.title&&b.callback_data==='gw:o:'+loyalty.id));
});

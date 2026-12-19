import test from 'node:test';
import assert from 'node:assert/strict';
import { handleAccountingUpdate } from '../src/accounting-telegram.mjs';

function fixture() {
  let current = null;
  let screen;
  let preparations = 0;
  let writes = 0;
  const tap = (data, actor = 2) => handleAccountingUpdate({
    callback_query: { id: 'test', data, from: { id: actor }, message: { chat: { type: 'private', id: 2 } } },
  }, {
    ownerId: '2',
    api: { async answerCallback() {} },
    store: {
      async state() { preparations++; return { state: {} }; },
      async append() { writes++; throw new Error('Navigation must not write'); },
    },
    drafts: () => ({
      async read() { return structuredClone(current); },
      async put(old, token, data) {
        assert.equal(old, current?.token ?? null);
        current = { token, data: structuredClone(data) };
        return true;
      },
      async remove(token) {
        assert.equal(token, current?.token);
        current = null;
        return true;
      },
    }),
    render: (text, markup) => { screen = { text, buttons: markup.inline_keyboard.flat() }; },
  });
  return { tap, screen: () => screen, counts: () => ({ preparations, writes }) };
}

test('Telegram accounting groups every existing action once without opening a draft', async () => {
  const f = fixture();
  const groups = {
    'ac:cash': ['ac:expense','ac:inflow','ac:transfer','ac:account'],
    'ac:stock': ['ac:sale','ac:purchase','ac:opening'],
    'ac:lending': ['ac:repay','ac:borrow','ac:debt','ac:asset'],
    'ac:balances': ['ac:bill','ac:pay','ac:receivable','ac:collect'],
    'ac:fixes': ['ac:correction','ac:void'],
  };
  const nav = ['acct', 'menu'];
  const buttons = () => f.screen().buttons.map(b => b.callback_data);
  assert.equal(await f.tap('ac:cash', 3), false);
  assert.equal(f.screen(), undefined);
  await f.tap('acct');
  assert.deepEqual(buttons(), [...Object.keys(groups), 'menu']);
  for (const [group, actions] of Object.entries(groups)) {
    await f.tap(group);
    assert.deepEqual(buttons(), [...actions, ...nav]);
  }
  assert.deepEqual(f.counts(), { preparations: 0, writes: 0 });
});

test('Telegram group navigation preserves an active draft and its original form callback', async () => {
  const f = fixture();
  await f.tap('ac:cash');
  const form = f.screen().buttons.find(b => b.text === 'Open account');
  assert.equal(form.callback_data, 'ac:account');
  await f.tap(form.callback_data);
  assert.match(f.screen().text, /Step 1 of 3/);
  await f.tap('ac:balances'); // Old group callback while a draft exists.
  assert.match(f.screen().text, /saved draft/);
  const resume = f.screen().buttons.find(b => b.text === 'Resume saved draft');
  await f.tap(resume.callback_data);
  assert.match(f.screen().text, /^OPEN ACCOUNT\n/);
  const cancel = f.screen().buttons.find(b => b.text === 'Cancel draft');
  await f.tap(cancel.callback_data);
  assert.match(f.screen().text, /No ledger entry changed/);
  assert.deepEqual(f.counts(), { preparations: 0, writes: 0 });
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { createPool, PostgresStore } from '../src/store/postgres.mjs';
import { OrderService } from '../src/order-service.mjs';
import { handleUpdate } from '../src/app.mjs';
import {
  consentCustomerIdentity, createCustomerIdentityRequest, customerIdentityReviews,
  resolveLedgerCustomer, reviewCustomerIdentity
} from '../src/customer-identity.mjs';
import { createDatabaseBackup, restoreDatabaseBackup } from '../scripts/database-backup.mjs';

const enabled=Boolean(process.env.TEST_DATABASE_URL);
const baseline='1c64d0cbe915fc420fdaa44c30e729579694e216';
const ledgerKey='7'.repeat(64);
const backupKey=Buffer.alloc(32,0x57);
const repoRoot=fileURLToPath(new URL('../',import.meta.url));

async function fixture(t) {
  const directory=await mkdtemp(join(tmpdir(),'builda-longitudinal-'));
  const admin=await createPool(process.env.TEST_DATABASE_URL);
  const databases=[];
  const pools=[];
  t.after(async()=>{
    try {
      for(const pool of pools)await pool.end();
      // A pool has sent Terminate, but the server may still be closing its
      // last backend. Retry normal cleanup without forcibly killing a client.
      for(const name of databases)for(let attempt=0;;attempt++){
        try{await admin.query('DROP DATABASE '+name);break;}
        catch(error){if(error.code!=='55006'||attempt===5)throw error;await delay(25*(attempt+1));}
      }
    } finally {
      await admin.end();
      await rm(directory,{recursive:true,force:true});
    }
  });
  const createDatabase=async()=>{
    const name='builda_acceptance_'+randomUUID().replaceAll('-','');
    await admin.query('CREATE DATABASE '+name);
    databases.push(name);
    const url=new URL(process.env.TEST_DATABASE_URL);
    url.pathname='/'+name;
    return url.toString();
  };
  const poolFor=async(url)=>{
    const pool=await createPool(url);
    pools.push(pool);
    return pool;
  };
  return {directory,createDatabase,poolFor};
}

test('upgrade exact pre-PR Builda with encrypted records, a pending order and historical keys', {skip:!enabled}, async t=>{
  const f=await fixture(t);
  // Running the actual old implementation, not reproducing the new schema with SQL.
  assert.equal(execFileSync('git',['rev-parse',baseline+'^{commit}'],{cwd:repoRoot,encoding:'utf8'}).trim(),baseline);
  const archive=join(f.directory,'baseline.tar');
  await writeFile(archive,execFileSync('git',['archive',baseline],{cwd:repoRoot,maxBuffer:64*1024*1024}));
  execFileSync('tar',['-xf',archive,'-C',f.directory]);
  const require=createRequire(import.meta.url);
  await symlink(dirname(dirname(require.resolve('pg/package.json'))),join(f.directory,'node_modules'),'dir');
  const {PostgresStore: BaselineStore}=await import(pathToFileURL(join(f.directory,'src/store/postgres.mjs')).href);
  const {OrderService: BaselineOrders}=await import(pathToFileURL(join(f.directory,'src/order-service.mjs')).href);
  const sourceUrl=await f.createDatabase();
  const pool=await f.poolFor(sourceUrl);
  const previous=new BaselineStore(pool,ledgerKey);
  const previousOrders=new BaselineOrders(previous);
  const owner='upgrade-owner', buyer='490001', date='2025-01-01';
  const categoryId='ef5936f2-6e5f-4fb6-8a8f-2a155c7ef142';
  const productId='0963a1a1-0450-4130-af77-4998bcb02726';
  const productSnapshot={productId,name:'Canvas',categoryId,categoryName:'Supplies',attributes:{}};
  const opening={kind:'account',date,name:'Original cash',domain:'business',amount:'213.17'};
  await previous.migrate();await previousOrders.migrate();
  await previous.append(owner,opening,{requestKey:'original-account'});
  await previous.append(owner,{kind:'settings',date,businessReserve:'10.00',monthlyTax:'5.00',monthlyWorkingCapital:'12.00',
    monthlyBusinessExpenses:'0',monthlyPersonalExpenses:'0',personalReserve:'0'});
  await previous.append(owner,{kind:'debt',date,domain:'business',name:'Migrated debt',amount:'5.00'});
  await previous.append(owner,{kind:'categoryCreate',date,categoryId,name:'Supplies',fields:[]});
  await previous.append(owner,{kind:'product',date,productId,categoryId,name:'Canvas',attributes:{}});
  await previous.append(owner,{kind:'openingStock',date,product:'Canvas',productId,productSnapshot,
    quantity:'10',unit:'g',enteredQuantity:'10',enteredUnit:'g',amount:'20.00'});
  await previous.append(owner,{kind:'productPricing',date,product:'Canvas',pricing:{unitPrices:{g:'7.50'},quantityDiscounts:[]}});
  await previous.append(owner,{kind:'customer',date,customerId:'telegram:'+buyer,name:'Canvas buyer',contact:'',note:''});
  await previousOrders.add(owner,buyer,productId,'2','g','original-cart');
  const order=await previousOrders.submit(owner,buyer,'Canvas buyer','original-order');
  const listEvents=async()=>(await pool.query(
    'SELECT seq,id,request_key,event FROM builda_events WHERE owner_id=$1 ORDER BY seq',[owner])).rows;
  const originalEvents=await listEvents();
  assert.equal(originalEvents.length,8);
  const {createDatabaseBackup:createLegacyBackup}=await import(pathToFileURL(join(f.directory,'scripts/database-backup.mjs')).href);
  const oldArchive=join(f.directory,'legacy-finance.dump.enc');
  await createLegacyBackup({databaseUrl:sourceUrl,outputPath:oldArchive,backupKey,ledgerKey});
  const legacyTarget=await f.createDatabase();
  const legacyRestore=await restoreDatabaseBackup({databaseUrl:legacyTarget,backupPath:oldArchive,backupKey,ledgerKey});
  assert.equal(legacyRestore.restored,true,'Restore authenticates the original archive summary version');
  const oldRestored=new PostgresStore(await f.poolFor(legacyTarget),ledgerKey);
  assert.equal((await oldRestored.state(owner,date)).state.summary.deployable,null,'Do not keep legacy capital guidance after recovery');
  const upgraded=new PostgresStore(pool,ledgerKey);
  const orders=new OrderService(upgraded);
  await upgraded.migrate();await orders.migrate();
  await upgraded.migrate();await orders.migrate();
  assert.deepEqual(await listEvents(),originalEvents,'Repeated migrations did not rewrite encrypted history');
  const state=(await upgraded.state(owner,date)).state;
  assert.equal(state.summary.businessCash,21317);
  assert.equal(state.products.find(p=>p.id===productId||p.productId===productId||p.name==='Canvas').weight,10_000_000_000);
  assert.equal(state.customers.find(c=>c.name==='Canvas buyer').purchaseCount??0,0);
  const orderState=(await pool.query('SELECT status FROM builda_orders WHERE owner_id=$1 AND id=$2',[owner,order.id])).rows[0];
  assert.deepEqual(orderState,{status:'pending'});
  const reservations=(await pool.query(
    'SELECT status,quantity_nanograms::text AS quantity FROM builda_inventory_reservations WHERE owner_id=$1 AND order_id=$2',
    [owner,order.id])).rows;
  assert.deepEqual(reservations,[{status:'active',quantity:'2000000000'}]);
  await upgraded.append(owner,opening,{requestKey:'original-account'});
  assert.deepEqual(await listEvents(),originalEvents,'Previously persisted operation keys stay effective across upgrade');
});

function telegram(initialStore,owner){
  let store=initialStore, last={}, sent=0, sequence=0;
  const message_id=47019;
  const chat={id:owner,type:'private'}, from={id:owner};
  const api={
    async answerCallback(){},
    async sendMessage(to,text,keyboard){
      assert.equal(to,owner);sent++;last={text,keyboard};return {message_id};
    },
    async editMessage(to,id,text,keyboard){
      assert.equal(to,owner);assert.equal(id,message_id);last={text,keyboard};
    },
  };
  const run=event=>handleUpdate({update_id:++sequence,...event},{api,store,ownerId:owner,orders:{}});
  const callback=data=>run({callback_query:{id:'recovery-'+sequence,data,from,message:{chat,message_id}}});
  const click=async label=>{
    const found=last.keyboard?.inline_keyboard?.flat().find(b=>label instanceof RegExp?label.test(b.text):b.text===label);
    assert.ok(found,'Missing '+label+' on '+last.text);
    await callback(found.callback_data);
  };
  const say=text=>run({message:{from,chat,text}});
  const digits=async value=>{for(const digit of String(value))await click(digit);};
  const amount=async value=>{await digits(value);await click('Use this value');};
  return {callback,click,say,digits,amount,changeStore:next=>{store=next;},last:()=>last,sent:()=>sent};
}

test('Telegram records, reconciles and closes twelve months; offline recovery preserves every close and resumes the dashboard', {skip:!enabled}, async t=>{
  const f=await fixture(t);
  const sourceUrl=await f.createDatabase(), targetUrl=await f.createDatabase();
  const sourcePool=await f.poolFor(sourceUrl);
  const store=new PostgresStore(sourcePool,ledgerKey);
  await store.migrate();await new OrderService(store).migrate();
  const owner='full-year-owner';
  let now='2025-01-01T17:00:00Z';
  t.mock.method(Date,'now',()=>Date.parse(now));
  const bot=telegram(store,owner);
  const {callback,click,say,digits,amount}=bot;
  await callback('owner:open'); // read-only Open Builda action; no command syntax.
  await click('Record activity');await click('Other entries');await click('Quick accounting');
  await click('Cash and accounts');await click('Open account');await click('Type account name');await say('Operating funds');await click('business');
  await amount('900');await click('Confirm and record');
  await click('Main menu');
  const expectedByMonth=[];
  for(let i=1;i<=12;i++){
    const month='2025-'+String(i).padStart(2,'0');
    now=month+'-15T17:00:00Z';
    await click('Record activity');await click('Other entries');await click('Quick accounting');
    await click('Cash and accounts');await click('Record cash inflow');await click('Operating funds');await amount('75');await click('Confirm and record');
    await click('Accounting home');await click('Cash and accounts');await click('Record expense');await click('Operating funds');
    await click('Type expense category');await say('Synthetic supplies');
    await amount('20');await click('Confirm and record');
    const firstOfNextMonth=new Date(Date.UTC(2025,i,2,17)).toISOString();
    now=firstOfNextMonth;
    await click('Main menu');await click('Manage');await click('Finances');await click('Monthly close');
    assert.match(bot.last().text,new RegExp('MONTHLY CLOSE · '+month));
    const expected=90000+i*(7500-2000);
    await click(/Operating funds/);await digits(expected);await click('Type reference');await say('Statement '+month);
    await click('Verify matching balance');await click('Review month close');await click('Confirm monthly close');
    assert.match(bot.last().text,/Closed/);
    const status=await store.monthStatus(owner,month);
    assert.equal(status.closed,true);
    assert.deepEqual(status.accounts.map(a=>[a.name,a.ledgerCents,a.reconciled]),[['Operating funds',expected,true]]);
    assert.deepEqual(status.audit.map(a=>a.action),['close']);
    expectedByMonth.push([month,expected]);
    await click('Main menu');
  }
  const version=(await store.state(owner,'2026-01-02')).version;
  assert.equal(version,49,'One opening record and two financial plus two closing records per month');
  const final=expectedByMonth.at(-1)[1];
  assert.equal((await store.state(owner,'2026-01-02')).state.summary.businessCash,final);
  const date='2026-01-02', buyer='7580043';
  const customerId='efcc73da-abb5-41b1-9fda-fef4cf321a55', pendingId='ea4c06d1-0254-43c1-9406-352bb2912bba';
  const categoryId='fd887e56-41cd-4f10-81d8-d8325dc7c0cd', productId='4193baaf-4c10-459c-9da9-41e4ca50fc0b';
  await store.append(owner,{kind:'customer',date,customerId,name:'Taylor',contact:'',note:''});
  await store.append(owner,{kind:'customer',date,customerId:pendingId,name:'Jordan',contact:'',note:''});
  await store.append(owner,{kind:'creditIssue',date,customer:'Taylor',customerId,creditType:'goodwill',amount:'8.41',reason:'Archive fixture'});
  const approvedInvite=await createCustomerIdentityRequest(store,owner,customerId,'approved-invite-fixture');
  const consentCode=await consentCustomerIdentity(store,owner,buyer,approvedInvite);
  const [review]=await customerIdentityReviews(store,owner,0);
  assert.equal(review.code,consentCode);
  await reviewCustomerIdentity(store,owner,review.id,'approve');
  const pendingInvite=await createCustomerIdentityRequest(store,owner,pendingId,'pending-invite-fixture');
  await store.append(owner,{kind:'categoryCreate',date,categoryId,name:'Paper goods',fields:[]});
  await store.append(owner,{kind:'product',date,productId,categoryId,name:'Cards',attributes:{}});
  await store.append(owner,{kind:'openingStock',date,product:'Cards',productId,
    productSnapshot:{productId,name:'Cards',categoryId,categoryName:'Paper goods',attributes:{}},
    quantity:'9',unit:'g',enteredQuantity:'9',enteredUnit:'g',amount:'18.00'});
  await store.append(owner,{kind:'productPricing',date,product:'Cards',pricing:{unitPrices:{g:'3.00'},quantityDiscounts:[]}});
  const orders=new OrderService(store);
  await orders.add(owner,buyer,productId,'3','g','archived-cart');
  const order=await orders.submit(owner,buyer,'Synthetic Telegram name','archived-order');
  const outputPath=join(f.directory,'full-year.dump.enc');
  const backup=await createDatabaseBackup({databaseUrl:sourceUrl,outputPath,backupKey,ledgerKey});
  assert.equal(backup.owners,1);
  assert.equal(backup.tableCounts.builda_events,56);
  assert.equal(backup.tableCounts.builda_customer_identity_requests,2);
  assert.equal(backup.tableCounts.builda_orders,1);
  assert.equal(backup.tableCounts.builda_inventory_reservations,1);
  const recovered=await restoreDatabaseBackup({databaseUrl:targetUrl,backupPath:outputPath,backupKey,ledgerKey});
  assert.equal(recovered.restored,true);
  const restoredPool=await f.poolFor(targetUrl);
  const restored=new PostgresStore(restoredPool,ledgerKey);
  for(const [month,expected] of expectedByMonth){
    const status=await restored.monthStatus(owner,month);
    assert.equal(status.closed,true);
    assert.deepEqual(status.accounts.map(a=>[a.name,a.ledgerCents,a.reconciled]),[['Operating funds',expected,true]]);
    assert.deepEqual(status.audit.map(a=>a.action),['close']);
  }
  const recoveredState=await restored.state(owner,date);
  assert.equal(recoveredState.version,56);
  assert.equal(recoveredState.state.summary.businessCash,final);
  assert.equal(recoveredState.state.summary.customerCreditLiability,841);
  assert.equal(await resolveLedgerCustomer(restoredPool,owner,buyer),customerId);
  assert.equal(await resolveLedgerCustomer(restoredPool,owner,'7580044'),'telegram:7580044',
    'A pending identity request does not confer access to the ledger profile');
  assert.deepEqual(await customerIdentityReviews(restored,owner,0),[]);
  const [cancelled]=(await restoredPool.query(
    'SELECT cancelled_at IS NOT NULL AS cancelled FROM builda_customer_identity_requests WHERE owner_id=$1 AND ledger_customer_id=$2',
    [owner,pendingId])).rows;
  assert.equal(cancelled.cancelled,true);
  const [reservation]=(await restoredPool.query(
    'SELECT o.status AS order_status,r.status AS reservation_status,r.quantity_nanograms::text AS quantity '+
    'FROM builda_orders o JOIN builda_inventory_reservations r ON r.order_id=o.id WHERE o.owner_id=$1 AND o.id=$2',
    [owner,order.id])).rows;
  assert.deepEqual(reservation,{order_status:'pending',reservation_status:'active',quantity:'3000000000'});
  await assert.rejects(consentCustomerIdentity(restored,owner,'7580044',pendingInvite),/no longer available/);
  assert.equal(bot.sent(),1);
  bot.changeStore(restored);
  await callback('owner:open');await click('Manage');await click('Finances');await click('Monthly close');
  assert.match(bot.last().text,/MONTHLY CLOSE · 2025-12[\s\S]*Closed/);
  assert.equal(bot.sent(),1,'The restored dashboard continued as the same message');
});

test('Telegram verifies a debt payment horizon without posting cash or principal', {skip:!enabled},async t=>{
  const f=await fixture(t), pool=await f.poolFor(await f.createDatabase());
  const store=new PostgresStore(pool,ledgerKey), owner='debt-review-telegram';
  await store.migrate();await new OrderService(store).migrate();
  t.mock.method(Date,'now',()=>Date.parse('2026-07-10T17:00:00Z'));
  for(const event of [
    {kind:'account',name:'Operating',amount:'3000',domain:'business'},
    {kind:'debt',name:'Loan',amount:'1500',domain:'business'},
    {kind:'account',name:'Personal cash',amount:'500',domain:'personal'},
    {kind:'debt',name:'Personal balance',amount:'2000',domain:'personal'},
    {kind:'settings',businessReserve:'500',monthlyTax:'120',monthlyWorkingCapital:'80',personalReserve:'0',
      monthlyBusinessExpenses:'0',monthlyPersonalExpenses:'0'},
  ])await store.append(owner,{...event,date:'2026-07-10'});
  const bot=telegram(store,owner);
  await bot.callback('owner:open');await bot.click('Manage');await bot.click('Finances');
  await bot.click('Review near-term debt payments');await bot.click(/Loan/);
  await bot.click('Today');assert.match(bot.last().text,/30 calendar days/);
  await bot.click('Choose date');await bot.click('Later');await bot.click('15');
  await bot.digits('420');await bot.click('Use amount');
  await bot.click('Type Statement or schedule reference');await bot.say('Fixture lender statement');await bot.click('Skip');
  await store.append(owner,{kind:'debtPaymentReview',date:'2026-07-10',name:'Loan',reviewedPrincipal:'1500',
    through:'2026-08-15',amount:'550',note:'A newer reviewed statement'});
  await bot.click('Confirm');
  assert.match(bot.last().text,/choice changed|payment review changed/);
  assert.equal((await store.state(owner)).state.summary.liquidity.protections.scheduledDebt,55000);
  await bot.click('More options');await bot.click('Cancel draft');await bot.callback('gw:o:debt-payment-review');await bot.click(/Loan/);
  await bot.click('Choose date');await bot.click('Later');await bot.click('15');
  await bot.digits('420');await bot.click('Use amount');
  await bot.click('Type Statement or schedule reference');await bot.say('Updated lender statement');await bot.click('Skip');
  await bot.click('Confirm');
  assert.match(bot.last().text,/No payment was sent/);
  const {state}=await store.state(owner);
  assert.equal(state.summary.businessCash,300000);
  assert.equal(state.summary.businessDebt,150000);
  assert.equal(state.summary.liquidity.protections.scheduledDebt,42000);
  assert.equal(state.summary.deployable,188000);
  await bot.callback('gw:o:debt-payment-review');await bot.click(/Personal balance/);
  await bot.click('Choose date');await bot.click('Later');await bot.click('15');
  await bot.digits('0');await bot.click('Use amount');
  await bot.click('Type Statement or schedule reference');await bot.say('No payment due in reviewed period');
  await bot.click('Choose date');await bot.click('Later');await bot.click('16');await bot.click('Confirm');
  assert.match(bot.last().text,/No payment was sent/);
  const before=await store.state(owner,'2026-07-10');
  assert.equal(before.state.debts.find(d=>d.name==='Personal balance').paymentReview.nextDue,'2026-08-16');
  assert.equal(before.state.summary.deployable,188000);
  await bot.callback('gw:o:debt-balance-preview');await bot.click(/Personal balance/);
  await bot.digits('100');await bot.click('Use amount');
  await bot.click('Show result');
  assert.match(bot.last().text,/Nothing due through 2026-08-15/);
  assert.match(bot.last().text,/Next recorded due date: 2026-08-16/);
  assert.match(bot.last().text,/Principal afterward: \$1,900.00/);
  assert.match(bot.last().text,/Recorded personal cash: \$500.00 → \$400.00/);
  const after=await store.state(owner,'2026-07-10');
  assert.equal(after.version,before.version);
  assert.equal(after.state.summary.personalDebt,200000);
  assert.equal(after.state.summary.personalCash,50000);
});

test('owner can plan, rank and review a take-home action in Telegram without moving money', {skip:!enabled},async t=>{
  const f=await fixture(t),pool=await f.poolFor(await f.createDatabase());
  const store=new PostgresStore(pool,ledgerKey),owner='take-home-telegram';
  await store.migrate();await new OrderService(store).migrate();
  let now='2026-01-15T17:00:00Z';
  t.mock.method(Date,'now',()=>Date.parse(now));
  await store.append(owner,{kind:'account',date:'2026-01-01',name:'Operating',domain:'business',amount:'3000'});
  await store.append(owner,{kind:'settings',date:'2026-01-01',businessReserve:'500',monthlyTax:'120',monthlyWorkingCapital:'80',
    personalReserve:'0',monthlyBusinessExpenses:'0',monthlyPersonalExpenses:'0'});
  const bot=telegram(store,owner);
  const input=async(label,text)=>{await bot.click('Type '+label);await bot.say(text);};
  await bot.callback('owner:open');await bot.click('Check business');await bot.click('Path to $2,400');
  assert.match(bot.last().text,/Gap to \$2,400: Not established/);
  await bot.click('Plan action');
  await input('Action or proposal','Reduce packaging costs');await bot.click('Recurring costs');
  await bot.digits('45');await bot.click('Use amount');
  await bot.digits('20');await bot.click('Use amount');
  await bot.click('Checked against records or a current quote');
  await input('Evidence or assumptions behind the estimate','Written recurring supplier quote');
  await input('Largest risk or trade-off','Price changes after trial');
  await input('Measure to check during review','Paid monthly packaging invoices');
  await bot.click('Choose date');await bot.click('Later');await bot.click('Later');await bot.click('31');
  assert.match(bot.last().text,/Estimate per month: \$45\.00/);
  await bot.click('Confirm');
  assert.match(bot.last().text,/No financial transaction was posted/);
  await bot.callback('take-home:path');
  assert.match(bot.last().text,/Reduce packaging costs · est\. \$45\.00\/month/);
  assert.match(bot.last().text,/Cash up front: \$20\.00/);

  now='2026-03-02T17:00:00Z';
  await store.reconcileMonthAccount(owner,'2026-02','Operating',300000,(await store.state(owner)).version,'Synthetic February bank statement');
  await store.closeMonth(owner,'2026-02',(await store.state(owner)).version);
  await bot.callback('take-home:path');await bot.click('Review result');await bot.click(/Reduce packaging costs/);
  await bot.click('2026-02');await bot.click('Observed monthly change');
  await bot.digits('35');await bot.click('Use amount');
  await input('Review evidence and other factors','Compared paid invoices with the prior month');
  assert.match(bot.last().text,/Expected: \$45\.00.*Observed: \$35\.00/s);
  await bot.click('Confirm');
  const {state}=await store.state(owner);
  assert.equal(state.summary.businessCash,300000);
  assert.equal(state.decisions[0].outcome.result,'partly met');
  await bot.callback('take-home:path');
  assert.doesNotMatch(bot.last().text,/Reduce packaging costs · est/);
  await bot.click('Action history');await bot.click('Show result');
  assert.match(bot.last().text,/Observed 2026-02: \$35\.00/);
});

import { BuildaError, replay } from '../builda-engine.mjs';
import { RETAIL_UNITS, RETAIL_UNIT_LABELS, quantityInNanograms, gramsStringFromNanograms } from '../builda-catalog.mjs';

const field=(key,label,kind,extra={})=>({key,label,kind,...extra});
const text=(key,label,optional=false)=>field(key,label,'text',{optional});
const money=(key,label,extra={})=>field(key,label,'money',extra);
const choose=(key,label,options,extra={})=>field(key,label,'choice',{options,...extra});
const day=field('date','Transaction date','date',{optional:true});
const state=async c=>(await c.store.state(c.ownerId,c.today)).state;
const pOpt=async c=>(await state(c)).products.filter(p=>p.active!==false).map(p=>({label:p.name,value:p.id}));
const product=choose('product','Product',pOpt,{create:'product-create'});
const accountOpts=(domain,key)=>async(c,v)=>(await state(c)).accounts.filter(x=>(!domain||x.domain===domain)&&x.name!==v[key]).map(x=>({label:x.name+' · '+x.domain,value:x.name}));
const ac=(key,label,domain,exclude)=>choose(key,label,accountOpts(domain,exclude),{create:'finance-account'});
const member=choose('customer','Customer',async c=>(await state(c)).customers.map(x=>({label:x.name,value:x.id})),{optional:true,create:'new-customer'});
const method=choose('method','Fulfillment',['pickup','delivery']);
const unit=choose('unit','Unit',async(c,v)=>{
  const p=await findProduct(c,v.product);
  return Object.keys(RETAIL_UNITS).filter(u=>(u==='unit')===((p.inventoryUnit??'g')==='unit')).map(u=>({label:RETAIL_UNIT_LABELS[u],value:u}));
});
const qty=field('quantity','Quantity','decimal',{min:0.000000001});
const add=(ctx,v,event)=>ctx.store.append(ctx.ownerId,{date:v.date??ctx.today,...event},{requestKey:ctx.requestKey});
const routine=(id,title,section,fields,event,preview)=>({id,title,section,fields,preview,async submit(c,v){
  const r=await add(c,v,await event(c,v));return r.duplicate?'Already recorded. No duplicate entry was posted.':title+' saved.';
}});
async function findProduct(c,id){
  const p=(await state(c)).products.find(x=>x.id===id);
  if(!p||p.active===false)throw new BuildaError('Choose an active product.');
  return p;
}
async function stock(c,v){
  const s=await state(c),p=s.products.find(x=>x.id===v.product&&x.active!==false);
  if(!p)throw new BuildaError('Choose an active product again.');
  const category=s.categories.find(x=>x.id===p.categoryId);
  if(!category)throw new BuildaError('Assign this product to a category before posting stock.');
  if(((p.inventoryUnit??'g')==='unit')!==(v.unit==='unit'))throw new BuildaError('Use the measurement configured for this product.');
  const raw=quantityInNanograms(v.quantity,v.unit);
  if(BigInt(raw)<=0n)throw new BuildaError('Enter a quantity greater than zero.');
  return {product:p.name,productId:p.id,productSnapshot:{productId:p.id,name:p.name,categoryId:category.id,categoryName:category.name,attributes:p.attributes??{}},
    quantity:gramsStringFromNanograms(raw),unit:v.unit==='unit'?'unit':'g',enteredQuantity:v.quantity,enteredUnit:v.unit};
}
const cents=v=>{const [a,b='']=String(v).split('.');return BigInt(a)*100n+BigInt(b.padEnd(2,'0'));};

const currency=n=>'$'+(n/100n)+'.'+String(n%100n).padStart(2,'0');
const availableCredits=(s,v)=>v.customer?s.customerCredits.filter(x=>x.customerId===v.customer&&x.remaining>0&&
  (x.type!=='reward'||(x.remaining===x.original&&BigInt(x.original)<=cents(v.amount)))):[];
const creditField=choose('credit','Customer credit to use',async(c,v)=>availableCredits(await state(c),v).map(x=>({
  label:x.issuedDate+' · '+x.type+' · '+currency(BigInt(x.remaining))+' available',
  value:{id:x.id,type:x.type,original:x.original}
})),{when:v=>!!v.customer,optional:true});
const creditAmount=money('creditAmount','Credit applied',{when:v=>!!v.credit&&v.credit.type!=='reward',min:'0.01',
  async validate(amount,c,v){
    const x=availableCredits(await state(c),v).find(x=>x.id===v.credit.id);
    return (!!x&&cents(amount)<=BigInt(x.remaining)&&cents(amount)<=cents(v.amount))||
      'Enter an amount within both the available credit and the sale total.';
  }});
const creditTotal=v=>v.credit?.type==='reward'?BigInt(v.credit.original):v.credit&&v.creditAmount?cents(v.creditAmount):0n;
const settlementError='Cash received plus customer credit must equal the sale total.';
const cashReceived=money('received','Cash already received',{min:'0',
  preset(v){
    const expected=cents(v.amount)-creditTotal(v);
    if(expected>=0n)return {label:'Received '+currency(expected),value:currency(expected).slice(1)};
  },
  validate:(value,_c,v)=>cents(value)+creditTotal(v)===cents(v.amount)||settlementError});
async function sale(c,v){
  const s=await state(c), customer=v.customer?s.customers.find(x=>x.id===v.customer):null;
  if(v.customer&&!customer)throw new BuildaError('Choose an existing customer again.');
  const applied=creditTotal(v),received=cents(v.received);
  if(received+applied!==cents(v.amount))throw new BuildaError(settlementError);
  if(v.credit){
    const x=availableCredits(s,v).find(x=>x.id===v.credit.id);
    if(!x||x.type!==v.credit.type||x.original!==v.credit.original||applied<=0n||applied>BigInt(x.remaining))
      throw new BuildaError('That credit is no longer available for this sale. Select the credit again.');
  }
  return {kind:'sale',...await stock(c,v),amount:v.amount,received:v.received,settled:true,method:v.method,
    account:v.account,customerId:customer?.id??'',customer:customer?.name??'',creditId:v.credit?.id??'',
    creditApplied:currency(applied).slice(1),closeOrder:true,orderId:c.requestKey};
}
async function reviewSale(c,v){
  const e=await sale(c,v);
  return ['Total: '+currency(cents(e.amount)),'Cash received: '+currency(cents(e.received)),
    'Customer credit used: '+currency(cents(e.creditApplied)),'Unpaid: $0.00'].join('\n');
}

const lineCount=choose('lines','Number of product lines',Array.from({length:7},(_,i)=>String(i+2)));
const lineTotal=v=>Array.from({length:Number(v.lines)},(_,i)=>cents(v['amount'+i])).reduce((a,b)=>a+b,0n);
const saleComposition=v=>({...v,amount:currency(lineTotal(v)).slice(1)});
const multiCredit={...creditField,options:async(c,v)=>(await creditField.options(c,saleComposition(v))).filter(o=>o.value.type!=='reward'),
  label:'Customer credit (loyalty rewards require a single-line sale)'};
const multiAmount={...creditAmount,validate:(value,c,v)=>creditAmount.validate(value,c,saleComposition(v))};
const multiCash={...cashReceived,preset:v=>cashReceived.preset(saleComposition(v)),validate:(value,c,v)=>cashReceived.validate(value,c,saleComposition(v))};
function multiFields(v){
  if(!v.lines)return [lineCount];
  const lines=Array.from({length:Number(v.lines)},(_,i)=>[
    {...product,key:'product'+i,label:'Line '+(i+1)+' product'},
    {...unit,key:'unit'+i,label:'Line '+(i+1)+' unit',options:(c,v)=>unit.options(c,{product:v['product'+i]})},
    {...qty,key:'quantity'+i,label:'Line '+(i+1)+' quantity',validate:(x,_c,v)=>{
      try{quantityInNanograms(x,v['unit'+i]);return true;}catch(e){return e.message;}
    }},
    money('amount'+i,'Line '+(i+1)+' total',{min:'0.01'}),
  ]).flat();
  return [lineCount,...lines,member,multiCredit,multiAmount,multiCash,method,ac('account','Receiving account','business'),day];
}
async function prepareManualSale(c,v){
  if(!/^[2-8]$/.test(v.lines))throw new BuildaError('Choose two to eight product lines.');
  const {state:s,rows,version}=await c.store.state(c.ownerId,c.today);
  const payment=saleComposition(v), customer=v.customer?s.customers.find(x=>x.id===v.customer):null;
  if(v.customer&&!customer)throw new BuildaError('Choose an existing customer again.');
  const applied=creditTotal(payment),total=lineTotal(v);
  if(cents(v.received)+applied!==total)throw new BuildaError(settlementError);
  if(v.credit){
    const x=availableCredits(s,payment).find(x=>x.id===v.credit.id);
    if(!x||x.type==='reward'||x.type!==v.credit.type||x.original!==v.credit.original||applied<=0n||applied>BigInt(x.remaining))
      throw new BuildaError('Choose an eligible customer credit. Loyalty rewards require a single-line sale.');
  }
  let remaining=applied;
  const events=[];
  for(let i=0;i<Number(v.lines);i++){
    const amount=cents(v['amount'+i]), credit=amount<remaining?amount:remaining;
    remaining-=credit;
    const line=await stock({store:{state:async()=>({state:s})}},{product:v['product'+i],unit:v['unit'+i],quantity:v['quantity'+i]});
    events.push({kind:'sale',date:v.date??c.today,...line,account:v.account,method:v.method,customer:customer?.name??'',customerId:customer?.id??'',
      settled:true,orderId:c.requestKey,closeOrder:i===Number(v.lines)-1,amount:currency(amount).slice(1),
      received:currency(amount-credit).slice(1),creditId:credit>0n?v.credit.id:'',creditApplied:currency(credit).slice(1)});
  }
  if(remaining!==0n)throw new BuildaError(settlementError);
  replay([...rows,...events.map((event,i)=>({id:'review-line-'+i,created:Date.now(),seq:version+i+1,event}))],c.today);
  return {events,version,total,applied};
}
const manualOrder={
  id:'new-manual-order',section:'record',title:'Record a multi-line sale',fields:multiFields,
  async preview(c,v){
    const {events,total,applied}=await prepareManualSale(c,v);
    return [...events.map(e=>e.product+' · '+e.enteredQuantity+' '+RETAIL_UNIT_LABELS[e.enteredUnit]+' · $'+e.amount),
      'Total: '+currency(total),'Cash received: '+currency(total-applied),'Customer credit: '+currency(applied),'Unpaid: $0.00'].join('\n');
  },
  async submit(c,v){
    const result=await c.store.findRecordedRequest?.(c.ownerId,c.requestKey);
    if(result)return 'Already recorded. No duplicate sale was posted.';
    const {events,version,total}=await prepareManualSale(c,v);
    const saved=await c.store.appendManualSale(c.ownerId,events,{expectedRevision:version,requestKey:c.requestKey});
    return saved.duplicate?'Already recorded. No duplicate sale was posted.':events.length+' product lines recorded · '+currency(total)+' paid in full.';
  },
};

export const routineWorkflows=[
 manualOrder,
 routine('opening-stock','Record opening stock','inventory',[product,unit,qty,money('cost','Total acquisition cost'),day],async(c,v)=>({kind:'openingStock',...await stock(c,v),amount:v.cost})),
 routine('new-purchase','Record purchase','record',[product,unit,qty,money('cost','Total acquisition cost'),money('paid','Amount paid',{preset:v=>({label:'Paid in full',value:v.cost}),validate:(p,_c,v)=>cents(p)<=cents(v.cost)||'Paid amount cannot exceed total cost.'}),ac('account','Business account','business'),
   choose('supplier','Supplier',async c=>(await state(c)).suppliers.map(x=>({label:x.name,value:x.name})),{optional:true,create:'supplier-terms'}),day],
   async(c,v)=>({kind:'purchase',...await stock(c,v),amount:v.cost,paid:v.paid,account:v.account,supplier:v.supplier??''})),
 routine('new-cash-sale','Record settled sale','record',[product,unit,qty,money('amount','Full sale total',{min:'0.01'}),member,creditField,creditAmount,cashReceived,method,ac('account','Receiving account','business'),day],sale,reviewSale),
 routine('new-expense','Record expense','record',[ac('account','Paid from'),text('category','Expense category'),money('amount','Amount paid',{min:'0.01'}),day],(_,v)=>({kind:'expense',account:v.account,category:v.category,amount:v.amount})),
 routine('cash-inflow','Record cash inflow','record',[ac('account','Received into'),money('amount','Amount received',{min:'0.01'}),day],(_,v)=>({kind:'inflow',account:v.account,amount:v.amount})),
 routine('new-transfer','Transfer between accounts','record',[ac('from','From account'),ac('to','To account',null,'from'),money('amount','Amount transferred',{min:'0.01'}),day],(_,v)=>({kind:'transfer',account:v.from,to:v.to,amount:v.amount})),
];

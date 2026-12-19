import { createCustomerIdentityRequest } from './customer-identity.mjs';
import { BuildaError, replay } from '../builda-engine.mjs';
import { RETAIL_UNITS, RETAIL_UNIT_LABELS, quantityInNanograms, gramsStringFromNanograms } from '../builda-catalog.mjs';

const field=(key,label,kind,extra={})=>({key,label,kind,...extra});
const snapshot=async c=>(await c.store.state(c.ownerId)).state;
const nameKey=x=>String(x).normalize('NFKC').trim().toLocaleLowerCase('en-US');
const money=c=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(c/100);
const append=async(c,event)=>c.store.append(c.ownerId,{date:c.today,...event},{requestKey:c.requestKey});
const customers=async c=>(await snapshot(c)).customers.map(x=>({label:x.name,value:x.id}));
const products=async c=>(await snapshot(c)).products.map(x=>({label:x.name,value:x.id}));
const select=async(c,list,id)=>{
  const row=(await snapshot(c))[list].find(x=>x.id===id);
  if(!row)throw new BuildaError('That record is no longer available. Select it again.');
  return row;
};
const units=Object.keys(RETAIL_UNITS).map(u=>({label:RETAIL_UNIT_LABELS[u],value:u}));
const text=(key,label,optional=false)=>field(key,label,'text',{optional});
const choice=(key,label,options,create)=>field(key,label,'choice',{options,create});

const difference=v=>(/^0(?:\.0+)?$/.test(v.count)?0n:BigInt(quantityInNanograms(v.count,v.product.unit)))-BigInt(v.product.weight);

export const operationsWorkflows=[
  {id:'link-customer',section:'customers',title:'Create customer link invitation',
    fields:[choice('customer','Manual customer',async c=>(await customers(c)).filter(x=>!x.value.startsWith('telegram:')),'new-customer')],
    preview:()=> 'Create a private, 30-minute invitation. The link does not take effect until customer consent and your independent verification.',
    async submit(c,v){
      const bot=(await c.api.call('getMe'))?.username;
      if(!/^[a-zA-Z0-9_]{5,32}$/.test(bot??''))throw new BuildaError('Builda could not create an invitation. Try again.');
      const token=await createCustomerIdentityRequest(c.store,c.ownerId,v.customer,c.requestKey);
      const link=token?'https://t.me/'+bot+'?start=link_'+token:null;
      return link?'Share this invitation privately with the customer. These instructions are only visible to you. Expires in 30 minutes.\n'+link:
        'Invitation already created. Open Customer links to review or cancel it. Create a new invitation if you no longer have the link.';
    }},
  {id:'edit-customer-profile',section:'customers',title:'Edit customer contact or note',
    fields:[choice('customer','Customer',customers,'new-customer'),
      choice('operation','Change',[
        {label:'Update contact',value:'contact'},{label:'Update note',value:'note'},
        {label:'Clear contact',value:'clear-contact'},{label:'Clear note',value:'clear-note'}
      ]),{...text('value','New value'),when:v=>v.operation==='contact'||v.operation==='note'}],
    submit:async(c,v)=>{const profile=await select(c,'customers',v.customer),key=v.operation.endsWith('contact')?'contact':'note';
      await append(c,{kind:'customerProfile',customerId:profile.id,[key]:v.operation.startsWith('clear-')?'':v.value});
      return 'Customer profile updated.';}},
  {id:'customer-sales-history',section:'customers',title:'Customer purchase history',readOnly:true,
    fields:[choice('customer','Customer',customers,'new-customer')],
    async submit(c,v){const s=await snapshot(c),person=s.customers.find(x=>x.id===v.customer);
      if(!person)throw new BuildaError('That customer is no longer available. Select again.');
      const sales=s.sales.filter(x=>x.customerId===person.id).sort((a,b)=>String(b.date).localeCompare(String(a.date))||b.seq-a.seq);
      return [person.name+' · purchase history',...(sales.length?sales.map(x=>{
        const label=x.productSnapshot?.name??x.product;
        const quantity=x.enteredQuantity&&x.enteredUnit?`${x.enteredQuantity} × ${RETAIL_UNIT_LABELS[x.enteredUnit]??x.enteredUnit}`:null;
        return [x.date,label,quantity,money(x.revenue),x.settled?'Settled':'Original sale not fully settled'].filter(Boolean).join(' · ');
      }):['No recorded purchases.'])].join('\n');}},
  {id:'batch-history',section:'inventory',title:'Inventory acquisition history',readOnly:true,
    fields:[choice('product','Product',products,'product-create')],async submit(c,v){
      const s=await snapshot(c),p=s.products.find(x=>x.id===v.product);
      if(!p)throw new BuildaError('Choose a current product.');
      const unit=p.inventoryUnit==='unit'?'units':'g';
      const lots=s.batches.filter(x=>x.productId===p.id).sort((a,b)=>b.seq-a.seq);
      return [p.name+' · acquisition history',...(lots.length?lots.map(x=>[x.date,x.supplier??'Opening stock',gramsStringFromNanograms(x.remainingQuantity)+' / '+gramsStringFromNanograms(x.quantity)+' '+unit,money(x.cost)].join(' · ')):['No acquisitions recorded.'])].join('\n');}},

  {id:'new-customer',section:'customers',title:'Create customer',
    fields:[field('name','Name','text',{validate:async(v,c)=>
      !(await snapshot(c)).customers.some(x=>nameKey(x.name)===nameKey(v))||'That customer name already exists. Select the existing record.'}),text('contact','Contact',true),text('note','Note',true)],
    submit:async(c,v)=>{await append(c,{kind:'customer',customerId:crypto.randomUUID(),name:v.name,contact:v.contact??'',note:v.note??''});return 'Customer saved.';}},
  {id:'customer-summary',section:'customers',title:'Find a customer',readOnly:true,lookup:true,
    fields:[choice('customer','Customer',customers,'new-customer')],
    preview:(c,v)=>customerSummary(c,v.customer),
    submit:(c,v)=>customerSummary(c,v.customer)},
  {id:'stock-take',section:'inventory',title:'Reconcile physical stock',
    fields:[choice('product','Product',async c=>(await snapshot(c)).products.filter(p=>p.active!==false)
        .map(p=>({label:p.name,value:{id:p.id,weight:String(p.weight),unit:p.inventoryUnit??'g'}})),'product-create'),
      field('count','Measured on-hand quantity','decimal',{precision:9,min:0,validate:(v,_c,x)=>
        /^0(?:\.0+)?$/.test(v)||(()=>{try{quantityInNanograms(v,x.product.unit);return true;}catch{return 'Enter a valid quantity for the product measurement.';}})()}),
      field('cost','Acquisition cost of the excess','money',{when:v=>v.count!=null&&difference(v)>0n}),
      text('note','Reason for the adjustment')],
    async preview(_c,v){const delta=difference(v),unit=v.product.unit==='unit'?'countable units':'grams';
      return delta===0n?'Physical count matches the ledger.':(delta<0n?'Record loss of ':'Add documented excess of ')+gramsStringFromNanograms(delta<0n?-delta:delta)+' '+unit+'.';
    },
    async submit(c,v){
      const {state,version}=await c.store.state(c.ownerId,c.today), p=state.products.find(p=>p.id===v.product.id);
      if(!p||p.active===false||String(p.weight)!==v.product.weight||(p.inventoryUnit??'g')!==v.product.unit)
        throw new BuildaError('The recorded stock changed. Re-select the product and count again.');
      const delta=difference(v),unit=v.product.unit;
      if(delta===0n)return 'Physical count matches. No ledger entry was posted.';
      let e={kind:'stockLoss',product:p.name,unit,quantity:gramsStringFromNanograms(delta<0n?-delta:delta),note:v.note};
      if(delta>0n){
        const cat=state.categories.find(a=>a.id===p.categoryId);
        if(!cat)throw new BuildaError('Assign a category before recording excess inventory.');
        e={...e,kind:'openingStock',productId:p.id,productSnapshot:{productId:p.id,name:p.name,categoryId:cat.id,categoryName:cat.name,attributes:p.attributes??{}},amount:v.cost};
      }
      await c.store.append(c.ownerId,{...e,date:c.today},{requestKey:c.requestKey,expectedRevision:version});return 'Physical stock adjustment recorded.';
    }},
  {id:'inventory-filter',section:'inventory',title:'Filter inventory',readOnly:true,
    fields:[choice('filter','Show products',['all','available','reserved','out of stock','archived','aging'])],
    async submit(c,v){const db=await c.store.pool.connect();let output;
      try {
        await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const s=replay(await c.store.events(c.ownerId,db),c.today);
        const {rows}=await db.query("SELECT product_id, SUM(quantity_nanograms)::text AS qty FROM builda_inventory_reservations WHERE owner_id=$1 AND status='active' GROUP BY product_id",[String(c.ownerId)]);
        const held=new Map(rows.map(r=>[r.product_id,BigInt(r.qty)]));
        const aged=new Set(s.batches.filter(b=>BigInt(b.remainingQuantity)>0n&&Date.parse(c.today+'T00:00:00Z')-Date.parse(b.date+'T00:00:00Z')>=30*86400000).map(b=>b.productId));
        const products=s.products.map(p=>({...p,onHand:BigInt(p.weight),reserved:held.get(p.id)??0n}));
        const chosen=products.filter(p=>{
          if(v.filter==='archived')return p.active===false;
          if(v.filter==='available')return p.active!==false&&p.onHand>p.reserved;
          if(v.filter==='reserved')return p.reserved>0n;
          if(v.filter==='out of stock')return p.active!==false&&p.onHand===0n;
          if(v.filter==='aging')return aged.has(p.id);
          return true;
        });
        output=['Inventory · '+v.filter,...(chosen.length?chosen.map(p=>{
          const unit=p.inventoryUnit==='unit'?'units':'g',avail=p.onHand>=p.reserved?p.onHand-p.reserved:0n;
          return p.name+' · '+gramsStringFromNanograms(p.onHand)+' '+unit+' on hand · '+gramsStringFromNanograms(p.reserved)+' reserved · '+gramsStringFromNanograms(avail)+' available';
        }):['No products in this view.'])].join('\n');
        await db.query('COMMIT');
      }catch(e){await db.query('ROLLBACK').catch(()=>{});throw e;}
      finally{db.release();}
      return output;
    }},
  {id:'supplier-profile',section:'inventory',title:'Review supplier terms',readOnly:true,
    fields:[choice('supplier','Supplier',async c=>(await snapshot(c)).suppliers.map(x=>({label:x.name,value:x.name})),'supplier-terms')],
    async submit(c,v){
      const supplier=(await snapshot(c)).suppliers.find(x=>x.name===v.supplier);
      if(!supplier)throw new BuildaError('That supplier is no longer available. Select again.');
      const minimum=supplier.minimumOrderQuantity!=null
        ? supplier.minimumOrderQuantity+' × '+(RETAIL_UNIT_LABELS[supplier.minimumOrderUnit]??supplier.minimumOrderUnit)
        : 'Not recorded';
      return [supplier.name,'Lead time: '+(supplier.leadTimeDays!=null?supplier.leadTimeDays+' days':'Not recorded'),
        'Minimum order: '+minimum,'Recorded purchases: '+supplier.purchases,'Acquisition cost: '+money(supplier.cost)].join('\n');
    }},
  {id:'supplier-terms',section:'inventory',title:'Record supplier terms',
    fields:[text('name','Supplier name'),field('days','Lead time in days','integer',{optional:true,validate:v=>Number.isInteger(Number(v))&&Number(v)>=0&&Number(v)<=365||'Enter between 0 and 365 days.'}),
      field('minimum','Minimum order quantity','decimal',{optional:true}),field('unit','Minimum order unit','choice',{options:units,when:v=>v.minimum!=null&&v.minimum!==''})],
    submit:async(c,v)=>{if(v.minimum!=null&&v.minimum!=='')quantityInNanograms(String(v.minimum),v.unit);await append(c,{kind:'supplierTerms',name:v.name,leadTimeDays:String(v.days??''),minimumOrderQuantity:String(v.minimum??''),minimumOrderUnit:v.unit??''});return 'Supplier terms saved.';}},
  {id:'record-stock-loss',section:'inventory',title:'Record loss or damage',
    fields:[choice('product','Product',products),field('quantity','Quantity lost','decimal'),
      choice('unit','Unit',async(c,v)=>{const p=await select(c,'products',v.product);return units.filter(u=>(u.value==='unit')===((p.inventoryUnit??'g')==='unit'));}),
      text('note','Reason for the loss')],
    submit:async(c,v)=>{const p=await select(c,'products',v.product);const count=(p.inventoryUnit??'g')==='unit';
      if(count!==(v.unit==='unit'))throw new BuildaError('That unit doesn’t match this product.');
      const base=gramsStringFromNanograms(quantityInNanograms(String(v.quantity),v.unit));
      await append(c,{kind:'stockLoss',product:p.name,quantity:base,unit:count?'unit':'g',note:v.note});
      return 'Stock loss recorded.';}},
  {id:'inventory-summary',section:'inventory',title:'Inspect inventory',readOnly:true,
    fields:[choice('product','Product',products)],preview:(c,v)=>inventorySummary(c,v.product),submit:(c,v)=>inventorySummary(c,v.product)}
];

async function customerSummary(c,id){
  const a=await select(c,'customers',id);
  return [a.name,a.contact&&('Contact: '+a.contact),a.note&&('Note: '+a.note),
    'Purchases: '+a.sales,'Last purchase: '+(a.last??'None'),
    'Sales: '+money(a.revenue),'Outstanding: '+money(a.outstanding),'Credit: '+money(a.creditBalance??0),
    'Loyalty stamps: '+(a.stamps??0)+' / 10'].filter(Boolean).join('\n');
}
async function inventorySummary(c,id){
  const db=await c.store.pool.connect();
  let p, rows;
  try {
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    p=replay(await c.store.events(c.ownerId,db),c.today).products.find(x=>x.id===id);
    if(!p)throw new BuildaError('That product is no longer available.');
    ({rows}=await db.query("SELECT COALESCE(SUM(quantity_nanograms),0)::text AS reserved FROM builda_inventory_reservations WHERE owner_id=$1 AND product_id=$2 AND status='active'",[String(c.ownerId),id]));
    await db.query('COMMIT');
  }catch(e){await db.query('ROLLBACK').catch(()=>{});throw e;}
  finally{db.release();}
  const u=(p.inventoryUnit??'g')==='unit'?'units':'g';
  const held=BigInt(rows[0].reserved), total=BigInt(p.weight);
  return [p.name,'On hand: '+gramsStringFromNanograms(total)+' '+u,'Reserved: '+gramsStringFromNanograms(held)+' '+u,
    'Available: '+gramsStringFromNanograms(total>held?total-held:0n)+' '+u,'Carrying cost: '+money(p.cost)].join('\n');
}

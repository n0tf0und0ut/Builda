import { BuildaError } from '../builda-engine.mjs';

const choice=(key,label,options,extra={})=>({key,label,kind:'choice',options,...extra});
const reason={key:'reason',label:'Reason for this grouping change',kind:'text',
  validate:v=>typeof v==='string'&&v.trim().length>0&&v.trim().length<=100||'Enter a reason of 1–100 characters.'};
const get=c=>c.store.state(c.ownerId,c.today);
const links=s=>s.customerAliases??[];
const getProfile=(s,id)=>{
  const p=s.customers.find(x=>x.id===id);
  if(!p)throw new BuildaError('That customer profile is no longer available.');
  return p;
};
const profileLabel=name=>String(name).replace(/ \(Telegram [0-9]+\)$/,' (Telegram profile)');
const option=p=>({label:profileLabel(p.name),value:p.id});
const existingLinks=s=>links(s).map(link=>({
  label:profileLabel(getProfile(s,link.aliasId).name)+' under '+profileLabel(getProfile(s,link.primaryId).name),value:link,
}));
const amount=cents=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(cents/100);

export function customerGroupView(s,customerId){
  const primaryId=links(s).find(link=>link.aliasId===customerId)?.primaryId??customerId;
  const primary=getProfile(s,primaryId);
  const members=[primary,...links(s).filter(link=>link.primaryId===primaryId).map(link=>getProfile(s,link.aliasId))];
  return [profileLabel(primary.name)+' · '+(members.length===1?'standalone profile':'grouped customer profiles'),
    'For owner review only. Orders, credits and rewards remain on their original profiles.',
    ...members.map((m,i)=>[(i===0?'Main: ':'Linked: ')+profileLabel(m.name),
      'Purchases: '+m.sales+' · Last: '+(m.last??'None'),
      'Sales: '+amount(m.revenue)+' · Open balance: '+amount(m.outstanding),
      'Credit: '+amount(m.creditBalance??0)+' · Stamps: '+(m.stamps??0)].join('\n')),
  ].join('\n\n');
}

export const customerAliasWorkflows=[
  {id:'customer-group',section:'customers',title:'Group duplicate profiles',fields:[
    choice('primary','Main profile',async c=>{
      const {state:s}=await get(c), children=new Set(links(s).map(l=>l.aliasId));
      return s.customers.filter(x=>!children.has(x.id)).map(option);
    },{create:'new-customer'}),
    choice('alias','Standalone profile to group',async(c,v)=>{
      const {state:s}=await get(c), grouped=new Set(links(s).flatMap(l=>[l.aliasId,l.primaryId]));
      return s.customers.filter(x=>x.id!==v.primary&&!grouped.has(x.id)).map(option);
    },{create:'new-customer'}),
    reason,
  ],async preview(c,v){
    const {state:s}=await get(c);
    return 'Show '+profileLabel(getProfile(s,v.alias).name)+' under '+profileLabel(getProfile(s,v.primary).name)+
      ' in the owner’s grouped view. This does not merge records, move balances or grant access.';
  },async submit(c,v){
    const {state:s,version}=await get(c);
    getProfile(s,v.primary);getProfile(s,v.alias);
    await c.store.append(c.ownerId,{kind:'customerAlias',operation:'add',primaryId:v.primary,aliasId:v.alias,reason:v.reason,date:c.today},
      {requestKey:c.requestKey,expectedRevision:version});
    return 'Profiles grouped for owner review. All original histories and balances were preserved.';
  }},
  {id:'customer-ungroup',section:'customers',title:'Separate grouped profiles',fields:[
    choice('link','Profile to separate',async c=>existingLinks((await get(c)).state)),reason,
  ],async preview(c,v){
    const {state:s}=await get(c);
    return 'Show '+profileLabel(getProfile(s,v.link.aliasId).name)+' separately again. No history or balances will change.';
  },async submit(c,v){
    const {version}=await get(c);
    await c.store.append(c.ownerId,{kind:'customerAlias',operation:'remove',primaryId:v.link.primaryId,aliasId:v.link.aliasId,
      linkId:v.link.linkId,reason:v.reason,date:c.today},{requestKey:c.requestKey,expectedRevision:version});
    return 'Profiles now appear separately. All original histories and balances were preserved.';
  }},
  {id:'customer-group-view',section:'customers',title:'View grouped customer profiles',readOnly:true,fields:[
    choice('customer','Customer',async c=>(await get(c)).state.customers.map(option),{create:'new-customer'}),
  ],async submit(c,v){return customerGroupView((await get(c)).state,v.customer);}},
];

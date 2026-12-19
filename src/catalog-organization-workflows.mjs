import { BuildaError } from '../builda-engine.mjs';

// Presentation changes only. Accounting and stock retain their original IDs.
const option=(label,value)=>({label,value});
const choice=(key,label,options,extra={})=>({key,label,kind:'choice',options,...extra});
const input=(key,label,extra={})=>({key,label,kind:'text',directText:true,...extra});
const EDIT_FIELDS=[
  ['name','Title or name'],['description','Description'],['emoji','Emoji'],
  ['descriptor','Descriptor'],['status','Status'],['separator','Separator'],['position','Position'],
];
const isGroup=x=>x.kind==='tier'||x.kind==='collection';
const kinds={catalog:'Catalog',category:'Category',tier:'Tier',collection:'Collection',product:'Product'};
function records(state){
  const configured=(state.catalogOrganization??[]).filter(x=>!x.deleted);
  const get=(kind,id)=>configured.find(x=>x.kind===kind&&x.id===id);
  const root=configured.find(x=>x.kind==='catalog')??{id:'catalog',kind:'catalog',parentId:null};
  return [
    {...root,baseName:'Catalog'},
    ...(state.categories??[]).filter(x=>!x.archived).map(x=>({id:x.id,kind:'category',parentId:null,baseName:x.name,...get('category',x.id)})),
    ...configured.filter(isGroup),
    ...(state.products??[]).filter(x=>x.active!==false&&!x.archived).map(x=>({id:x.id,kind:'product',parentId:x.categoryId??null,baseName:x.name,...get('product',x.id)})),
  ];
}
const label=x=>kinds[x.kind]+': '+(x.name||x.baseName||'Untitled')+(x.visible===false?' (hidden)':'');
async function current(ctx){return ctx.store.state(ctx.ownerId,ctx.today);}
async function fromForm(ctx,values){
  const {state,version}=await current(ctx), all=records(state);
  return {version,all,selected:all.find(x=>x.id===values.target)};
}
const nodes=(filter,field='target')=>choice(field,'Catalog item',async ctx=>
  records((await current(ctx)).state).filter(filter).map(x=>option(label(x),x.id)));
function inside(all,item,ancestor){
  const seen=new Set();
  while(item&&!seen.has(item.id)){
    if(item.id===ancestor)return true;
    seen.add(item.id);
    item=all.find(x=>x.id===item.parentId);
  }
  return false;
}
const parentAllowed=(kind,parent)=>parent.kind==='category'||
  parent.kind==='tier'&&(kind==='collection'||kind==='product')||
  parent.kind==='collection'&&kind==='product';
const destination=(newKind=null)=>choice('parent','Display under',async(ctx,v)=>{
  const {all,selected}=await fromForm(ctx,v),kind=newKind??selected?.kind;
  return all.filter(x=>parentAllowed(kind,x)&&!inside(all,x,selected?.id))
    .map(x=>option(label(x),x.id));
});
const chooseVisibility=choice('visibility','Catalog visibility',[option('Show','show'),option('Hide','hide')]);
function required(x){
  if(!x)throw new BuildaError('This catalog item is no longer available.');
  return x;
}
function fullRecord(item,changes={}){
  const next={id:item.id,kind:item.kind,parentId:item.parentId};
  for(const key of ['name','description','emoji','descriptor','status','separator','visible','position'])
    if(Object.hasOwn(item,key))next[key]=item[key];
  for(const [key,val] of Object.entries(changes)){
    if(val===null&&key!=='parentId')delete next[key];
    else next[key]=val;
  }
  return next;
}
async function mutate(ctx,version,action,record){
  const result=await ctx.store.append(ctx.ownerId,{kind:'catalogOrganization',date:ctx.today,action,record},
    {requestKey:ctx.requestKey,expectedRevision:version});
  return result?.duplicate?'This catalog change was already saved.':'Catalog display updated.';
}
function workflow(id,title,fields,preview,submit){
  return {id,section:'catalog-org',title,fields,preview,submit};
}
function createGroup(kind){
  return workflow('cat-org-'+kind,'Create '+kind,
    [input('name','Name'),destination(kind)],
    async(_ctx,v)=>'Create a display '+kind+' named '+v.name+'. No accounting or inventory will change.',
    async(ctx,v)=>{
      const {version}=await current(ctx);
      return mutate(ctx,version,'upsert',{id:crypto.randomUUID(),kind,name:v.name,parentId:v.parent});
    });
}
const metadata=choice('property','Display field',EDIT_FIELDS.map(([key,title])=>option(title,key)));
const metadataMode=choice('mode','Action',async(ctx,v)=>{
  const {selected}=await fromForm(ctx,v);
  return [option('Set value','set'),...(v.property==='name'&&selected&&isGroup(selected)?[]:[option('Clear custom value','clear')])];
},
  {when:v=>v.property!=='position'});
const valueText=input('text','New value',{maxLength:1000,when:v=>v.property!=='position'&&v.mode==='set'});
const valuePosition={key:'position',label:'Position',kind:'integer',min:0,when:v=>v.property==='position'};
export const catalogOrganizationWorkflows=[
  createGroup('tier'),createGroup('collection'),
  workflow('cat-org-edit','Edit catalog display',
    [nodes(x=>x.kind!=='product'||x.parentId!==null),metadata,metadataMode,valueText,valuePosition],
    async(ctx,v)=>'Change '+EDIT_FIELDS.find(([key])=>key===v.property)?.[1]+' for '+label(required((await fromForm(ctx,v)).selected))+'.',
    async(ctx,v)=>{
      const {version,selected}=await fromForm(ctx,v), item=required(selected);
      return mutate(ctx,version,'upsert',fullRecord(item,{
        [v.property]:v.property==='position'?Number(v.position):v.mode==='clear'?null:v.text}));
    }),
  workflow('cat-org-move','Move a display item',
    [nodes(x=>isGroup(x)||x.kind==='product'),destination()],
    async(ctx,v)=>'Move '+label(required((await fromForm(ctx,v)).selected))+' in the display only.',
    async(ctx,v)=>{
      const {version,selected}=await fromForm(ctx,v), item=required(selected);
      return mutate(ctx,version,'upsert',fullRecord(item,{parentId:v.parent}));
    }),
  workflow('cat-org-visibility','Show or hide a display item',
    [nodes(x=>x.kind!=='product'||x.parentId!==null),chooseVisibility],
    async(ctx,v)=>(v.visibility==='show'?'Show ':'Hide ')+label(required((await fromForm(ctx,v)).selected))+' in the display.',
    async(ctx,v)=>{
      const {version,selected}=await fromForm(ctx,v), item=required(selected);
      return mutate(ctx,version,'upsert',fullRecord(item,{visible:v.visibility==='show'}));
    }),
  workflow('cat-org-restore','Restore a removed display group',
    [choice('removed','Removed group',async ctx=>
      ((await current(ctx)).state.catalogOrganization??[]).filter(x=>x.deleted&&isGroup(x))
        .map(x=>option(label(x),x.id))),
    choice('parent','Restore under',async(ctx,v)=>{
      const {state}=await current(ctx);
      const item=(state.catalogOrganization??[]).find(x=>x.deleted&&x.id===v.removed);
      return item?records(state).filter(x=>parentAllowed(item.kind,x)).map(x=>option(label(x),x.id)):[];
    })],
    async()=> 'Restore this display group with its original identifier. No stock or transactions will change.',
    async(ctx,v)=>{
      const {state,version}=await current(ctx);
      const item=required((state.catalogOrganization??[]).find(x=>x.deleted&&x.id===v.removed&&isGroup(x)));
      return mutate(ctx,version,'upsert',fullRecord(item,{parentId:v.parent}));
    }),
  workflow('cat-org-delete','Delete a display group',
    [choice('target','Empty display group',async ctx=>{
      const {state}=await current(ctx),all=records(state);
      return all.filter(x=>isGroup(x)&&!(state.catalogOrganization??[]).some(y=>!y.deleted&&y.parentId===x.id))
        .map(x=>option(label(x),x.id));
    })],
    async(ctx,v)=>'Delete '+label(required((await fromForm(ctx,v)).selected))+' from the display. Products and stock will not be deleted.',
    async(ctx,v)=>{
      const {version,selected}=await fromForm(ctx,v), item=required(selected);
      return mutate(ctx,version,'delete',{id:item.id,kind:item.kind,parentId:item.parentId});
    }),
];

import test from 'node:test';
import assert from 'node:assert/strict';
import {catalogWorkflows} from '../src/catalog-workflows.mjs';
import {replay} from '../builda-engine.mjs';
test('catalog forms preserve identity and independent publication through archive and restore',async()=>{
 const rows=[],today='2026-12-18',ctx={ownerId:'123',today,requestKey:'test',store:{
  state:async()=>({state:replay(rows,today),version:rows.length}),
  append:async(_owner,event,{expectedRevision})=>{assert.equal(expectedRevision,rows.length); rows.push({id:crypto.randomUUID(),seq:rows.length+1,event}); replay(rows,today);}
 }};
 async function run(id,data){return catalogWorkflows.find(w=>w.id===id).submit(ctx,data);}
 await run('category-create',{name:'Tools'});
 const category=replay(rows,today).categories[0].id;
 await run('category-add-field',{category,name:'Finish',required:'yes'});
 const create=catalogWorkflows.find(w=>w.id==='product-create');
 assert.equal((await create.fields({category},ctx)).at(-1).label,'Finish');
 await run('product-create',{name:'Hammer',category,unit:'unit',attr0:'Steel',description:'A countable hammer'});
 let p=replay(rows,today).products[0];
 assert.equal(p.published,false);
 const product=p.id;
 await run('product-price',{product,unit:'unit',price:'20.00'});
 assert.match(await run('product-quote',{product,unit:'unit',quantity:'2'}),/40\.00/);
 await run('product-publish',{product,mode:'publish'});
 await run('product-archive',{product});await run('product-restore',{product});
 await run('category-edit-field',{category,field:'Finish',mode:'rename',newName:'Material'});
 assert.deepEqual(replay(rows,today).products[0].attributes,{Material:'Steel'});
 await run('category-edit-field',{category,field:'Material',mode:'remove'});
 p=replay(rows,today).products[0];
 assert.deepEqual([p.id,p.published,p.active,p.description,p.attributes],[product,true,true,'A countable hammer',{}]);
 assert.deepEqual(rows.find(r=>r.event.kind==='product').event.attributes,{Finish:'Steel'});
});

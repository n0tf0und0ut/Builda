import { BuildaError } from '../builda-engine.mjs';

const dollars = (c) => '$' + (Number(c) / 100).toFixed(2);
const clean = (s) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,100);
const kb = (rows) => ({inline_keyboard:rows});

export async function handleCustomerOrderUpdate(update,{api,orders,ownerId}) {
  const message=update.message, callback=update.callback_query;
  const actor=message?.from??callback?.from, chat=message?.chat??callback?.message?.chat;
  if(!actor||!chat||chat.type!=='private'||String(chat.id)!==String(actor.id)||String(actor.id)===String(ownerId)) return false;
  const customerId=String(actor.id), name=[actor.first_name,actor.last_name].filter(Boolean).join(' ')||'Telegram customer';
  try {
    if(callback){
      const data=String(callback.data??'');
      if(data.startsWith('cinc:')){
        const [,productId,unit]=data.split(':');
        const item=(await orders.catalog(ownerId)).find(x=>x.id===productId&&x.unit===unit);
        if(!item) throw new BuildaError('That unit is no longer available.');
        await orders.add(ownerId,customerId,productId,'1',unit,String(update.update_id));
        await api.answerCallback(callback.id,'Quantity increased.');
        await showCart(api,chat.id,orders,ownerId,customerId);
      } else if(data.startsWith('cdec:')){
        await orders.decrease(ownerId,customerId,data.slice(5),String(update.update_id));
        await api.answerCallback(callback.id,'Quantity decreased.');
        await showCart(api,chat.id,orders,ownerId,customerId);
      } else if(data.startsWith('cocancel:')){
        const id=data.slice(9);
        await orders.cancelCustomer(ownerId,id,customerId,String(update.update_id));
        await api.answerCallback(callback.id,'Order cancelled. Reserved stock released.');
        await api.sendMessage(chat.id,'Order '+id+' cancelled. Its inventory reservation has been released.');
      } else if(data.startsWith('cadd:')){
        const [,productId,unit]=data.split(':');
        const catalog=await orders.catalog(ownerId), item=catalog.find(x=>x.id===productId&&x.unit===unit);
        if(!item) throw new BuildaError('This product or price is no longer available.');
        await orders.add(ownerId,customerId,productId,'1',unit,String(update.update_id));
        await api.answerCallback(callback.id,'Added to cart.');
        await api.sendMessage(chat.id,'Added: '+item.name+' — 1 '+unit+'. Use /cart to review.',kb([[{text:'View cart',callback_data:'ccart'}],[{text:'Continue shopping',callback_data:'cshop'}]]));
      } else if(data==='cshop'||data.startsWith('cshop:')){
        await api.answerCallback(callback.id);
        await showShop(api,chat.id,orders,ownerId,data.includes(':')?data.split(':')[1]:null);
      } else if(data.startsWith('cview:')){
        await api.answerCallback(callback.id);
        await showProduct(api,chat.id,orders,ownerId,data.slice(6));
      } else if(data==='ccart'){
        await api.answerCallback(callback.id);
        await showCart(api,chat.id,orders,ownerId,customerId);
      } else if(data==='ccheckout'){
        const result=await orders.submit(ownerId,customerId,name,String(update.update_id));
        await api.answerCallback(callback.id,result.duplicate?'Already submitted.':'Order submitted.');
        await api.sendMessage(chat.id,'Order '+result.id+' submitted. Total '+dollars(result.totalCents??0)+'. Your items are reserved for '+orders.expiryMinutes+' minutes while the business reviews the order. Use /myorders to check status.');
        await api.sendMessage(ownerId,'NEW CUSTOMER ORDER\n'+result.id+'\nCustomer: '+clean(name)+'\nTotal: '+dollars(result.totalCents??0),kb([[{text:'Review order',callback_data:'o:'+result.id}]]));
      } else if(data.startsWith('cremove:')){
        await orders.remove(ownerId,customerId,data.slice(8),String(update.update_id));
        await api.answerCallback(callback.id,'Removed.');
        await showCart(api,chat.id,orders,ownerId,customerId);
      } else {
        await api.answerCallback(callback.id,'Unknown action.');
      }
      return true;
    }
    const text=String(message?.text??'').trim();
    if(!text) return true;
    const command=text.split(/\s+/)[0].split('@')[0].toLowerCase();
    if(command==='/start'||command==='/shop'||command==='/menu'){
      await api.sendMessage(chat.id,'Welcome. Browse the current catalog, add products to your cart, then submit your order for owner approval.',kb([[{text:'Browse products',callback_data:'cshop'}],[{text:'View cart',callback_data:'ccart'}]]));
    } else if(command==='/cart') await showCart(api,chat.id,orders,ownerId,customerId);
    else if(command==='/myorders'){
      const rows=await orders.list(ownerId,customerId);
      const buttons=rows.filter(x=>['pending','accepted','processing','ready'].includes(x.status)).map(x=>[{text:x.id.slice(0,8)+' · '+x.status+' · '+dollars(x.total_cents),callback_data:'cocancel:'+x.id}]);
      await api.sendMessage(chat.id,rows.length?('YOUR ORDERS\\n'+rows.map(x=>x.id+' — '+x.status+' — '+dollars(x.total_cents)).join('\\n')+'\\nSelect an active order below to cancel it.'):'No orders yet.',kb(buttons));
    } else if(command==='/cancelorder'){
      const id=text.slice(command.length).trim();
      if(!id) throw new BuildaError('Syntax: /cancelorder Order-ID');
      await orders.cancelCustomer(ownerId,id,customerId,String(update.update_id));
      await api.sendMessage(chat.id,'Order '+id+' cancelled. Its inventory reservation has been released.');
    } else if(command==='/help'){
      await api.sendMessage(chat.id,'/shop — browse products\\n/cart — review your cart\\n/myorders — check order status\\n/cancelorder Order-ID — cancel an active order');
    }else {
      await api.sendMessage(chat.id,'Use /shop to browse, /cart to review your cart, /myorders to check order status, or /cancelorder Order-ID to cancel an active order.');
    }
    return true;
  } catch(error) {
    if(callback) await api.answerCallback(callback.id,'Unable to complete.').catch(()=>{});
    await api.sendMessage(chat.id,error instanceof Error?error.message:'Unable to process that request.').catch(()=>{});
    return true;
  }
}

async function showShop(api,chatId,orders,ownerId,categoryId=null){
  const items=await orders.catalog(ownerId);
  if(!categoryId){
    const categories=[...new Map(items.map(x=>[x.categoryId,{id:x.categoryId,name:x.category}])).values()];
    const rows=categories.map(x=>[{text:clean(x.name),callback_data:'cshop:'+x.id}]);
    await api.sendMessage(chatId,categories.length?'PRODUCT CATEGORIES\nChoose a category to browse.':'No products are currently published for ordering.',kb([...rows,[{text:'View cart',callback_data:'ccart'}]]));
    return;
  }
  const shown=items.filter(x=>x.categoryId===categoryId);
  const products=[...new Map(shown.map(x=>[x.id,{id:x.id,name:x.name}])).values()];
  const rows=products.slice(0,45).map(x=>[{text:clean(x.name),callback_data:'cview:'+x.id}]);
  await api.sendMessage(chatId,products.length?'AVAILABLE PRODUCTS — '+clean(shown[0].category)+'\\nSelect a product to view its details and selling units.':'No available products in this category.',kb([...rows,[{text:'Back to categories',callback_data:'cshop'}],[{text:'View cart',callback_data:'ccart'}]]));
}
async function showProduct(api,chatId,orders,ownerId,productId){
  const items=(await orders.catalog(ownerId)).filter(x=>x.id===productId);
  if(!items.length){await api.sendMessage(chatId,'This product is no longer available.');return;}
  const product=items[0];
  const specs=Object.entries(product.attributes??{}).map(([key,value])=>clean(key)+': '+clean(value));
  const text='PRODUCT\\n'+clean(product.name)+'\\nCategory: '+clean(product.category)+(specs.length?'\\n'+specs.join('\\n'):'\\nNo additional product details.')+'\\n\\nAvailable selling units:';
  const rows=items.map(x=>[{text:'Add 1 '+x.unit+' · 
  const cart=await orders.cart(ownerId,customerId);
  if(!cart.length){await api.sendMessage(chatId,'Your cart is empty.',kb([[{text:'Browse products',callback_data:'cshop'}]]));return;}
  const catalog=await orders.catalog(ownerId);
  const lines=cart.map(x=>{
    const p=catalog.find(y=>y.id===x.product_id&&y.unit===x.unit);
    return {x,p};
  });
  const text='YOUR CART\n'+lines.map(({x,p})=>clean(p?.name??'Unavailable product')+' — '+x.quantity+' '+x.unit+(p?' — $'+p.price+' each':' — unavailable')).join('\n')+'\n\nPrices and availability are revalidated when you submit.';
  const rows=lines.flatMap(({x,p})=>[
    [{text:'−',callback_data:'cdec:'+x.product_id},{text:'+',callback_data:'cinc:'+x.product_id+':'+x.unit},{text:'Remove '+clean(p?.name??x.product_id).slice(0,35),callback_data:'cremove:'+x.product_id}],
  ]);
  rows.push([{text:'Submit order',callback_data:'ccheckout'}],[{text:'Continue shopping',callback_data:'cshop'}]);
  await api.sendMessage(chatId,text,kb(rows));
}

export async function handleOwnerOrderUpdate(update,{api,orders,ownerId}) {
  const message=update.message,callback=update.callback_query;
  if(callback){
    const data=String(callback.data??'');
    if(data==='orders'){
      await api.answerCallback(callback.id);
      await showOwnerOrders(api,callback.message.chat.id,orders,ownerId);return true;
    }
    if(data==='orderhistory'){
      await api.answerCallback(callback.id);
      await showOwnerHistory(api,callback.message.chat.id,orders,ownerId);return true;
    }
    if(data.startsWith('o:')){
      const id=data.slice(2),detail=await orders.detail(ownerId,id),o=detail.order;
      const text='ORDER '+o.id+'\nCustomer: '+clean(o.customer_name)+'\nStatus: '+o.status+'\nPayment: '+o.payment_status+'\nTotal: '+dollars(o.total_cents)+'\n'+detail.lines.map(x=>x.product_name+' — '+x.quantity+' '+x.unit+' — '+dollars(x.line_total_cents)).join('\n');
      const rows=[];
      if(o.status==='pending') rows.push([{text:'Accept',callback_data:'oa:'+id+':accepted'},{text:'Decline',callback_data:'oa:'+id+':declined'}]);
      if(o.status==='accepted') rows.push([{text:'Start processing',callback_data:'oa:'+id+':processing'},{text:'Cancel',callback_data:'oa:'+id+':cancelled'}]);
      if(o.status==='processing') rows.push([{text:'Mark ready',callback_data:'oa:'+id+':ready'},{text:'Cancel',callback_data:'oa:'+id+':cancelled'}]);
      if(o.status==='ready') rows.push([{text:'Complete fulfillment',callback_data:'of:'+id},{text:'Cancel',callback_data:'oa:'+id+':cancelled'}]);
      rows.push([{text:'Back to orders',callback_data:'orders'}]);
      await api.answerCallback(callback.id);
      await api.sendMessage(callback.message.chat.id,text,kb(rows));return true;
    }
    if(data.startsWith('oa:')){
      const [,id,next]=data.split(':');
      const result=await orders.transition(ownerId,id,next,String(update.update_id));
      await api.answerCallback(callback.id,result.duplicate?'Already processed.':'Order updated: '+next);
      const detail=await orders.detail(ownerId,id);
      await api.sendMessage(detail.order.customer_id,'Your order '+id+' is now '+next+'.'+(['declined','cancelled'].includes(next)?' The inventory reservation has been released.':'')).catch(()=>{});
      await showOwnerOrders(api,callback.message.chat.id,orders,ownerId);return true;
    }
    if(data.startsWith('of:')){
      await api.answerCallback(callback.id);
      await api.sendMessage(callback.message.chat.id,'To post this order as a fully settled sale, send:\n/orderfulfill '+data.slice(3)+' | Business cash account | pickup | cash received\nUse delivery instead of pickup when applicable. If using customer credit, append | Credit-ID | credit applied. Cash plus credit must equal the order total.');
      return true;
    }
  }
  if(message?.text&&String(message.from?.id)===String(ownerId)){
    const command=message.text.trim().split(/\s+/)[0].split('@')[0].toLowerCase();
    if(command==='/orders'){
      await orders.expire(ownerId);
      await showOwnerOrders(api,message.chat.id,orders,ownerId);return true;
    }
    if(command==='/orderhistory'){
      await showOwnerHistory(api,message.chat.id,orders,ownerId);return true;
    }
    if(command==='/orderfulfill'){
      const args=message.text.trim().slice('/orderfulfill'.length).trim().split('|').map(x=>x.trim());
      if(![4,6].includes(args.length)||args.slice(0,4).some(x=>!x)||(args.length===6&&(!args[4]||!args[5]))) throw new BuildaError('Syntax: /orderfulfill Order-ID | business cash account | pickup or delivery | cash received | Credit-ID (optional) | credit applied (optional)');
      if(!['pickup','delivery'].includes(args[2].toLowerCase())) throw new BuildaError('Choose pickup or delivery.');
      const result=await orders.fulfill(ownerId,args[0],{account:args[1],method:args[2].toLowerCase(),cashReceived:args[3],creditId:args[4]==='none'?'':(args[4]??''),creditApplied:args[5]??'0',requestKey:'fulfill:'+args[0]});
      const detail=await orders.detail(ownerId,args[0]);
      await api.sendMessage(message.chat.id,result.duplicate?'This order was already fulfilled.':'Order fulfilled. '+result.sales.length+' sale line(s) recorded and fully settled.');
      await api.sendMessage(detail.order.customer_id,'Your order '+args[0]+' has been completed. Payment and fulfillment are recorded.').catch(()=>{});
      return true;
    }
  }
  return false;
}
async function showOwnerHistory(api,chatId,orders,ownerId){
  const rows=await orders.list(ownerId);
  const buttons=rows.map(x=>[{text:clean(x.customer_name)+' · '+x.status+' · '+dollars(x.total_cents),callback_data:'o:'+x.id}]);
  await api.sendMessage(chatId,rows.length?'ORDER HISTORY\nSelect an order to inspect its saved lines and payment status.':'No orders have been recorded.',kb([...buttons,[{text:'Back to inbox',callback_data:'orders'}]]));
}
async function showOwnerOrders(api,chatId,orders,ownerId){
  await orders.expire(ownerId);
  const rows=await orders.list(ownerId);
  const active=rows.filter(x=>['pending','accepted','processing','ready'].includes(x.status));
  const buttons=active.slice(0,30).map(x=>[{text:x.customer_name+' · '+x.status+' · '+dollars(x.total_cents),callback_data:'o:'+x.id}]);
  await api.sendMessage(chatId,active.length?'ORDER INBOX\n'+active.length+' active order(s). Select one to review.':'No active orders.',kb([...buttons,[{text:'Refresh',callback_data:'orders'},{text:'Order history',callback_data:'orderhistory'}]]));
}
+x.price,callback_data:'cadd:'+x.id+':'+x.unit}]);
  await api.sendMessage(chatId,text,kb([...rows,[{text:'Back to products',callback_data:'cshop:'+product.categoryId}],[{text:'View cart',callback_data:'ccart'}]]));
}
async function showCart(api,chatId,orders,ownerId,customerId){
  const cart=await orders.cart(ownerId,customerId);
  if(!cart.length){await api.sendMessage(chatId,'Your cart is empty.',kb([[{text:'Browse products',callback_data:'cshop'}]]));return;}
  const catalog=await orders.catalog(ownerId);
  const lines=cart.map(x=>{
    const p=catalog.find(y=>y.id===x.product_id&&y.unit===x.unit);
    return {x,p};
  });
  const text='YOUR CART\n'+lines.map(({x,p})=>clean(p?.name??'Unavailable product')+' — '+x.quantity+' '+x.unit+(p?' — $'+p.price+' each':' — unavailable')).join('\n')+'\n\nPrices and availability are revalidated when you submit.';
  const rows=lines.flatMap(({x,p})=>[
    [{text:'−',callback_data:'cdec:'+x.product_id},{text:'+',callback_data:'cinc:'+x.product_id+':'+x.unit},{text:'Remove '+clean(p?.name??x.product_id).slice(0,35),callback_data:'cremove:'+x.product_id}],
  ]);
  rows.push([{text:'Submit order',callback_data:'ccheckout'}],[{text:'Continue shopping',callback_data:'cshop'}]);
  await api.sendMessage(chatId,text,kb(rows));
}

export async function handleOwnerOrderUpdate(update,{api,orders,ownerId}) {
  const message=update.message,callback=update.callback_query;
  if(callback){
    const data=String(callback.data??'');
    if(data==='orders'){
      await api.answerCallback(callback.id);
      await showOwnerOrders(api,callback.message.chat.id,orders,ownerId);return true;
    }
    if(data==='orderhistory'){
      await api.answerCallback(callback.id);
      await showOwnerHistory(api,callback.message.chat.id,orders,ownerId);return true;
    }
    if(data.startsWith('o:')){
      const id=data.slice(2),detail=await orders.detail(ownerId,id),o=detail.order;
      const text='ORDER '+o.id+'\nCustomer: '+clean(o.customer_name)+'\nStatus: '+o.status+'\nPayment: '+o.payment_status+'\nTotal: '+dollars(o.total_cents)+'\n'+detail.lines.map(x=>x.product_name+' — '+x.quantity+' '+x.unit+' — '+dollars(x.line_total_cents)).join('\n');
      const rows=[];
      if(o.status==='pending') rows.push([{text:'Accept',callback_data:'oa:'+id+':accepted'},{text:'Decline',callback_data:'oa:'+id+':declined'}]);
      if(o.status==='accepted') rows.push([{text:'Start processing',callback_data:'oa:'+id+':processing'},{text:'Cancel',callback_data:'oa:'+id+':cancelled'}]);
      if(o.status==='processing') rows.push([{text:'Mark ready',callback_data:'oa:'+id+':ready'},{text:'Cancel',callback_data:'oa:'+id+':cancelled'}]);
      if(o.status==='ready') rows.push([{text:'Complete fulfillment',callback_data:'of:'+id},{text:'Cancel',callback_data:'oa:'+id+':cancelled'}]);
      rows.push([{text:'Back to orders',callback_data:'orders'}]);
      await api.answerCallback(callback.id);
      await api.sendMessage(callback.message.chat.id,text,kb(rows));return true;
    }
    if(data.startsWith('oa:')){
      const [,id,next]=data.split(':');
      const result=await orders.transition(ownerId,id,next,String(update.update_id));
      await api.answerCallback(callback.id,result.duplicate?'Already processed.':'Order updated: '+next);
      const detail=await orders.detail(ownerId,id);
      await api.sendMessage(detail.order.customer_id,'Your order '+id+' is now '+next+'.'+(['declined','cancelled'].includes(next)?' The inventory reservation has been released.':'')).catch(()=>{});
      await showOwnerOrders(api,callback.message.chat.id,orders,ownerId);return true;
    }
    if(data.startsWith('of:')){
      await api.answerCallback(callback.id);
      await api.sendMessage(callback.message.chat.id,'To post this order as a fully settled sale, send:\n/orderfulfill '+data.slice(3)+' | Business cash account | pickup | cash received\nUse delivery instead of pickup when applicable. If using customer credit, append | Credit-ID | credit applied. Cash plus credit must equal the order total.');
      return true;
    }
  }
  if(message?.text&&String(message.from?.id)===String(ownerId)){
    const command=message.text.trim().split(/\s+/)[0].split('@')[0].toLowerCase();
    if(command==='/orders'){
      await orders.expire(ownerId);
      await showOwnerOrders(api,message.chat.id,orders,ownerId);return true;
    }
    if(command==='/orderhistory'){
      await showOwnerHistory(api,message.chat.id,orders,ownerId);return true;
    }
    if(command==='/orderfulfill'){
      const args=message.text.trim().slice('/orderfulfill'.length).trim().split('|').map(x=>x.trim());
      if(![4,6].includes(args.length)||args.slice(0,4).some(x=>!x)||(args.length===6&&(!args[4]||!args[5]))) throw new BuildaError('Syntax: /orderfulfill Order-ID | business cash account | pickup or delivery | cash received | Credit-ID (optional) | credit applied (optional)');
      if(!['pickup','delivery'].includes(args[2].toLowerCase())) throw new BuildaError('Choose pickup or delivery.');
      const result=await orders.fulfill(ownerId,args[0],{account:args[1],method:args[2].toLowerCase(),cashReceived:args[3],creditId:args[4]==='none'?'':(args[4]??''),creditApplied:args[5]??'0',requestKey:'fulfill:'+args[0]});
      const detail=await orders.detail(ownerId,args[0]);
      await api.sendMessage(message.chat.id,result.duplicate?'This order was already fulfilled.':'Order fulfilled. '+result.sales.length+' sale line(s) recorded and fully settled.');
      await api.sendMessage(detail.order.customer_id,'Your order '+args[0]+' has been completed. Payment and fulfillment are recorded.').catch(()=>{});
      return true;
    }
  }
  return false;
}
async function showOwnerHistory(api,chatId,orders,ownerId){
  const rows=await orders.list(ownerId);
  const buttons=rows.map(x=>[{text:clean(x.customer_name)+' · '+x.status+' · '+dollars(x.total_cents),callback_data:'o:'+x.id}]);
  await api.sendMessage(chatId,rows.length?'ORDER HISTORY\nSelect an order to inspect its saved lines and payment status.':'No orders have been recorded.',kb([...buttons,[{text:'Back to inbox',callback_data:'orders'}]]));
}
async function showOwnerOrders(api,chatId,orders,ownerId){
  await orders.expire(ownerId);
  const rows=await orders.list(ownerId);
  const active=rows.filter(x=>['pending','accepted','processing','ready'].includes(x.status));
  const buttons=active.slice(0,30).map(x=>[{text:x.customer_name+' · '+x.status+' · '+dollars(x.total_cents),callback_data:'o:'+x.id}]);
  await api.sendMessage(chatId,active.length?'ORDER INBOX\n'+active.length+' active order(s). Select one to review.':'No active orders.',kb([...buttons,[{text:'Refresh',callback_data:'orders'},{text:'Order history',callback_data:'orderhistory'}]]));
}

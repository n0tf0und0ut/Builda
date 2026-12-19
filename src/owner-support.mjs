import { ownerHomeText } from './owner-navigation.mjs';
import metadata from '../package.json' with { type: 'json' };
import { executeCallback } from './commands.mjs';
import { showOwnerDashboard } from './owner-dashboard.mjs';

const allowed = new Set(['owner:open','owner:diagnostics','owner:notifications','owner:backup-help']);
const notificationPage = /^owner:notifications:([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;
const row = (text,callback_data)=>[{text,callback_data}];
const home = row('Home','owner:open');
export const ownerNotificationKeyboard = {inline_keyboard:[
  row('Open Builda','owner:open'),
  row('Delivery status','owner:notifications'),
]};

function configuredVersion() {
  const sha=typeof process==='undefined'?'':process.env.BUILDA_RELEASE_SHA??'';
  return /^([a-f0-9]{7,40})$/i.test(sha) ? metadata.version+' ('+sha.slice(0,12)+')' : metadata.version;
}

export async function handleOwnerSupport({ api,store,orders,ownerId,callback,mainMenu }) {
  const page = notificationPage.exec(callback?.data ?? '');
  if (!allowed.has(callback?.data) && !page) return false;
  const chat=callback?.message?.chat;
  if(chat?.type!=='private'||String(chat.id)!==String(ownerId)||String(callback?.from?.id)!==String(ownerId)) return false;
  // Stateless shortcuts from receipts are intentionally never allowed to adopt a dashboard.
  // They have no authority to write financial records or retry a notification.
  Promise.resolve().then(()=>api.answerCallback(callback.id)).catch(()=>{});
  let text,keyboard;
  if(callback.data==='owner:open') {
    text=ownerHomeText;keyboard=mainMenu;
  } else if(callback.data==='owner:notifications' || page) {
    try {
      if (typeof orders?.failedNotificationPage !== 'function') {
        ({text,keyboard}=await executeCallback('notifications',{store,orders,ownerId}));
      } else {
        const {items,next}=await orders.failedNotificationPage(ownerId,{before:page?.[1]??null});
        text=items.length ? 'FAILED NOTIFICATIONS\n'+items.map(item =>
          `${item.recipient_role==='customer'?'Customer':'Owner'} delivery · ${item.attempts}/${item.max_attempts} attempts · ${String(item.created_at instanceof Date ? item.created_at.toISOString() : item.created_at??'').slice(0,10) || 'date unknown'}`
        ).join('\n') : page ? 'No more failed notifications on this page.' : 'No permanently failed notifications.';
        keyboard={inline_keyboard:[
          ...items.map((item,index)=>row('Retry delivery '+(index+1),'notificationretry '+item.id)),
          ...(next?[row('Older failed deliveries','owner:notifications:'+next)]:[]),
          ...(page?[row('Newest failed deliveries','owner:notifications')]:[]),
          home,
        ]};
      }
    }catch{
      text='Delivery status is unavailable. Open it again to retry.';
      keyboard={inline_keyboard:[row('Try again','owner:notifications'),home]};
    }
  } else if(callback.data==='owner:backup-help') {
    text='BACKUPS\n\nLedger backup: encrypted financial history only; it cannot restore orders, carts or reservations. Upload it here to review a preview before confirming. Restoration requires an empty ledger.\n\nA full database backup also preserves operational records and is restored separately.';
    keyboard={inline_keyboard:[row('Create ledger backup','backup'),row('Restore ledger','restore'),home]};
  } else {
    let data='Not checked';
    if(typeof store.pool?.query==='function') {
      try {await store.pool.query('SELECT 1');data='Connected';}
      catch {data='Unavailable';}
    }
    text='BUILDA STATUS\n\nVersion: '+configuredVersion()+'\nDatabase: '+data+'\nTelegram: responding';
    keyboard={inline_keyboard:[row('Backups','owner:backup-help'),row('Delivery status','owner:notifications'),home]};
  }
  await showOwnerDashboard({api,store,ownerId,chat,source:null,text,keyboard});
  return true;
}

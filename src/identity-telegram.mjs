import { BuildaError } from '../builda-engine.mjs';
import { activeCustomerLinks, consentCustomerIdentity, customerIdentityReviews, reviewCustomerIdentity } from './customer-identity.mjs';

const b=(text,callback_data)=>({text,callback_data});
const uuid='[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}';
const decision=new RegExp('^il:(approve|cancel|revoke):('+uuid+')$');
const revoke=new RegExp('^il:revokecheck:('+uuid+')$');
const invite=/^\/start(?:@[a-zA-Z0-9_]+)? link_([-_a-zA-Z0-9]{32})$/;
const consent=/^il:consent:([-_a-zA-Z0-9]{32})$/;
const back=b('Customers','gw:s:customers');
const menu=b('Customer links','il:list:0');

export async function handleCustomerIdentity(update,{api,store,ownerId}){
  const msg=update.message,cb=update.callback_query;
  const actor=msg?.from??cb?.from,chat=msg?.chat??cb?.message?.chat;
  if(!store.pool||chat?.type!=='private'||String(chat.id)!==String(actor?.id)||String(actor.id)===String(ownerId))return false;
  const open=invite.exec(String(msg?.text??'').trim()), clicked=consent.exec(String(cb?.data??''));
  if(!open&&!clicked)return false;
  if(open){
    await api.sendMessage(chat.id,'Link this Telegram account to an existing Builda customer profile? If approved, future purchases may use that profile’s credits and loyalty. Nothing changes until the business owner verifies your code and approves.',{
      inline_keyboard:[[b('Consent and get verification code','il:consent:'+open[1])],[b('Cancel','cshop')]],
    });
  }else{
    await api.answerCallback(cb.id);
    try{
      const code=await consentCustomerIdentity(store,ownerId,actor.id,clicked[1]);
      await api.sendMessage(chat.id,'Your verification code: '+code+'\nShow it to the business owner privately through your usual contact. This request does not link the account until the owner approves it.');
    }catch(error){
      await api.sendMessage(chat.id,error instanceof BuildaError?error.message:'Builda could not verify the request. Try again.');
    }
  }
  return true;
}

export async function handleOwnerIdentity(callback,{api,store,ownerId,render}){
  const route=String(callback?.data??''),list=/^il:list:(\d{1,4})$/.exec(route),pick=decision.exec(route),active=/^il:active:(\d{1,4})$/.exec(route),ask=revoke.exec(route);
  const chat=callback?.message?.chat;
  if(!store.pool||chat?.type!=='private'||String(chat.id)!==String(ownerId)||String(callback.from?.id)!==String(ownerId)||(!list&&!pick&&!active&&!ask))return false;
  await api.answerCallback(callback.id);
  if(active||ask){
    const page=Number(active?.[1]??0), links=await activeCustomerLinks(store,ownerId,page,ask?.[1]??null);
    const {state}=await store.state(ownerId);
    const name=link=>String(state.customers.find(c=>c.id===link?.ledger_customer_id)?.name??'Profile unavailable').replace(/[\u0000-\u001f]/g,' ').slice(0,100);
    if(ask){
      await render(links.length?'Remove the active link to '+name(links[0])+'? Future orders will no longer use this profile. Prior transactions, credit and loyalty will not be changed.':'This link is no longer active.',{
        inline_keyboard:[...(links.length?[[b('Confirm unlink','il:revoke:'+links[0].id)]]:[]),[b('Back','il:active:0'),back]],
      });return true;
    }
    const nav=[...(page?[b('Previous','il:active:'+(page-1))]:[]),...(links.length>6?[b('Next','il:active:'+(page+1))]:[])];
    await render(links.length?'Active customer links · Select a profile to review removal.':'No active links.',{
      inline_keyboard:[...links.slice(0,6).map(l=>[b(name(l),'il:revokecheck:'+l.id)]),...(nav.length?[nav]:[]),[menu,back]],
    });return true;
  }
  if(pick){
    let result;
    try{result=await reviewCustomerIdentity(store,ownerId,pick[2],pick[1]);}
    catch (error){result=error instanceof BuildaError?error.message:'Builda could not verify the request. Try again.';}
    await render(result,{inline_keyboard:[[menu,back]]});return true;
  }
  const page=Number(list[1]);
  const links=await customerIdentityReviews(store,ownerId,page);
  const {state}=await store.state(ownerId);
  const text=['Customer account links','Ask the customer to show their code through a trusted contact independently. Do not approve from a display name or a forwarded invitation.'];
  const rows=[];
  for(const [i,link] of links.slice(0,6).entries()){
    const name=String(state.customers.find(c=>c.id===link.ledger_customer_id)?.name??'Profile unavailable').replace(/[\u0000-\u001f]/g,' ').slice(0,100);
    const label=String(page*6+i+1)+'. '+name;
    text.push(label+' · '+(link.code?'Verify '+link.code:'Waiting for consent'));
    rows.push([...(link.code?[b('Verified #'+(page*6+i+1)+' · Approve','il:approve:'+link.id)]:[]),b('Cancel #'+(page*6+i+1),'il:cancel:'+link.id)]);
  }
  if(!links.length)text.push('No current requests.');
  if(page||links.length>6)rows.push([...(page?[b('Previous','il:list:'+(page-1))]:[]),...(links.length>6?[b('Next','il:list:'+(page+1))]:[])]);
  await render(text.join('\n'),{inline_keyboard:[...rows,[b('Create link invitation','gw:o:link-customer'),b('Active links','il:active:0')],[back]]});
  return true;
}

// Use inside the same transaction as the order/reservation change. Notification
// delivery is retryable and does not control the authoritative order state.
export async function enqueueOrderNotice(client,{owner,orderId,key,recipient,role,kind,text}){
  await client.query(`
    INSERT INTO builda_notification_outbox
      (id,owner_id,notification_key,order_id,recipient_id,recipient_role,kind,payload,status)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,'pending')
    ON CONFLICT(owner_id,notification_key) DO NOTHING
  `,[crypto.randomUUID(),String(owner),key,orderId,String(recipient),role,kind,JSON.stringify({text})]);
}

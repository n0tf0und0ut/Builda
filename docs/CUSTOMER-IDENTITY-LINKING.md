# Customer account verification

In the owner's private Builda menu, choose **Customers → Customer links → Create
link invitation**, select an existing manual customer, and review and confirm.
Send the 30-minute invitation privately to that customer. It contains no name,
customer ID, order details or balance; storage retains only the invitation digest.
Creating a new invitation for that profile cancels any earlier live one.

The customer must open the link from the Telegram account they want to link and
tap **Consent and get verification code** in a private chat. Ask the customer to
show their code separately using an already trusted contact. In **Customer links**,
check that the code matches, then use **Verified · Approve**. Do not use a display
name, username, a forwarded link or a code sent by an unknown account as proof.
An invitation, tap, or code alone does not authorize a link. Cancel any request
you cannot verify.

Approval preserves every previous financial entry. Future Telegram settlements
use the same verified manual customer for credit selection, payment and loyalty.
Order access remains limited to the Telegram account that placed each order.
Builda will not approve a link with open orders, another active link or separate
existing Telegram financial history. Those records must remain separate; do not
move balances or stamps by editing original events.

Link consent and approval have timestamps in the operational database. The
complete encrypted operational archive preserves approved mappings and validates
the link table's count; its restore cancels unapproved invitations. A Telegram
ledger-only backup contains financial history but not mappings or invitations.
Use the operational archive when recovering a business that uses customer links.

To correct an incorrect link or replace a lost Telegram account, open **Active
links**, select the profile, review removal and confirm. An open order blocks
removal. The audit retains creation, consent, approval and removal timestamps.
Revocation affects future orders only; review any previously posted credit
or loyalty effects through their dedicated audit workflows.

import { randomUUID } from 'node:crypto';
import { dayAt, BuildaError } from '../builda-engine.mjs';
import { businessRecommendations, replenishmentAssessment } from './recommendations.mjs';

const parse = (raw) => raw.split('|').map((x) => x.trim());
const amount = (value) => /^\d{1,9}(\.\d{1,2})?$/.test(value);
const qty = (value) => /^\d{1,6}(\.\d{1,6})?$/.test(value);
const dollars = (cents) => '$' + (cents / 100).toFixed(2);
const grams = (nanograms) => (nanograms / 1e9).toFixed(2) + ' g';
const safe = (x) => String(x ?? '').replace(/[<>&]/g, '');
const menu = [
  [{ text: 'Financial summary', callback_data: 'report' }, { text: 'Inventory', callback_data: 'stock' }],
  [{ text: 'Recommendations', callback_data: 'recommend' }, { text: 'Customers', callback_data: 'customers' }],
  [{ text: 'Replenishment', callback_data: 'replenish' }, { text: 'Help', callback_data: 'help' }],
];

export const mainMenu = { inline_keyboard: menu };
export const commandHelp = `BUILDA — PRIVATE OWNER MENU

Quick views
/report — cash, inventory, debt, receivables, payables and equity
/stock — inventory and current carrying cost
/recommend — business-owner recommendations
/replenish — replenishment assessment and missing inputs
/customers — customer purchase history and repeat activity
/customer Name — one customer profile
/history — latest ledger entries
/backup — encrypted ledger backup
/restore — then upload a Builda JSON backup

Record activity (use | between fields)
/account Name | business or personal | opening balance
/product Product name
/newcustomer Name | contact (optional) | note (optional)
/opening Product | quantity | g or oz | total cost
/purchase Product | quantity | g or oz | total cost | amount paid | business account | supplier
/sale Product | quantity | g or oz | sale amount | full amount received | pickup or delivery | business account | customer (optional)
/expense Account | category | amount
/inflow Account | amount
/settings business reserve | personal reserve | monthly tax | working capital | personal expenses | business expenses
/void Event-ID | reason

All money is USD. Quantity supports up to six decimal places. The bot only accepts private messages from the configured owner. Records are immutable; corrections append a void record and preserve the original.
Example:
/sale Flower | 3.5 | g | 35.00 | 35.00 | pickup | Business Cash | Sam`;

function parseCommand(text) {
  const match = text.trim().match(/^\/([a-z_]+)(?:\s+([\s\S]*))?$/i);
  return match ? { command: match[1].toLowerCase(), raw: match[2] ?? '' } : null;
}

export async function executeText(text, { store, ownerId, updateId, today = dayAt(Date.now()) }) {
  const parsed = parseCommand(text);
  if (!parsed) return { text: 'Use /menu to see the available commands.', keyboard: mainMenu };
  const { command, raw } = parsed;
  const stateResult = () => store.state(ownerId, today);
  const append = async (event) => {
    const result = await store.append(ownerId, event, { requestKey: String(updateId ?? randomUUID()) });
    return { text: result.duplicate ? 'That Telegram update was already recorded.' : `Recorded as ledger entry #${result.seq}.`, keyboard: mainMenu };
  };
  const values = parse(raw);
  const requireFields = (n, syntax) => {
    if (values.length < n || values.slice(0, n).some((v) => !v)) throw new BuildaError('Syntax: ' + syntax);
  };
  switch (command) {
    case 'start':
    case 'menu':
      return { text: 'Builda is ready. Select a view or send a command.', keyboard: mainMenu };
    case 'help':
      return { text: commandHelp, keyboard: mainMenu };
    case 'account':
      requireFields(3, '/account Name | business or personal | opening balance');
      if (!['business', 'personal'].includes(values[1]) || !amount(values[2])) throw new BuildaError('Enter a valid account domain and USD amount.');
      return append({ kind: 'account', date: today, name: values[0], domain: values[1], amount: values[2] });
    case 'product':
      if (!raw.trim()) throw new BuildaError('Syntax: /product Product name');
      return append({ kind: 'product', date: today, name: raw.trim() });
    case 'newcustomer':
      requireFields(1, '/newcustomer Name | contact (optional) | note (optional)');
      return append({ kind: 'customer', date: today, name: values[0], contact: values[1] ?? '', note: values[2] ?? '' });
    case 'opening':
      requireFields(4, '/opening Product | quantity | g or oz | total cost');
      if (!qty(values[1]) || !['g', 'oz'].includes(values[2]) || !amount(values[3])) throw new BuildaError('Enter a valid quantity, unit and USD cost.');
      return append({ kind: 'openingStock', date: today, product: values[0], quantity: values[1], unit: values[2], amount: values[3] });
    case 'purchase':
      requireFields(7, '/purchase Product | quantity | g or oz | total cost | amount paid | business account | supplier');
      if (!qty(values[1]) || !['g', 'oz'].includes(values[2]) || !amount(values[3]) || !amount(values[4])) throw new BuildaError('Enter valid purchase quantity, unit, cost and paid amount.');
      return append({ kind: 'purchase', date: today, product: values[0], quantity: values[1], unit: values[2], amount: values[3], paid: values[4], account: values[5], supplier: values[6] });
    case 'sale':
      requireFields(7, '/sale Product | quantity | g or oz | sale amount | amount received | pickup or delivery | business account | customer (optional)');
      if (!qty(values[1]) || !['g', 'oz'].includes(values[2]) || !amount(values[3]) || !amount(values[4]) || !['pickup', 'delivery'].includes(values[5])) throw new BuildaError('Enter valid sale details.');
      if (Math.round(Number(values[3]) * 100) !== Math.round(Number(values[4]) * 100)) throw new BuildaError('Customer sales must be paid in full. Partial payments are not accepted. Customer-credit application is not implemented yet; record only fully cash-settled sales.');
      return append({ kind: 'sale', date: today, product: values[0], quantity: values[1], unit: values[2], amount: values[3], received: values[4], method: values[5], account: values[6], customer: values[7] ?? '' });
    case 'expense':
      requireFields(3, '/expense Account | category | amount');
      if (!amount(values[2])) throw new BuildaError('Enter a valid USD amount.');
      return append({ kind: 'expense', date: today, account: values[0], category: values[1], amount: values[2] });
    case 'inflow':
      requireFields(2, '/inflow Account | amount');
      if (!amount(values[1])) throw new BuildaError('Enter a valid USD amount.');
      return append({ kind: 'inflow', date: today, account: values[0], amount: values[1] });
    case 'settings':
      requireFields(6, '/settings business reserve | personal reserve | monthly tax | working capital | personal expenses | business expenses');
      if (values.slice(0, 6).some((v) => !amount(v))) throw new BuildaError('Enter six valid USD amounts.');
      return append({ kind: 'settings', date: today, businessReserve: values[0], personalReserve: values[1], monthlyTax: values[2], monthlyWorkingCapital: values[3], monthlyPersonalExpenses: values[4], monthlyBusinessExpenses: values[5] });
    case 'void':
      requireFields(2, '/void Event-ID | reason');
      return append({ kind: 'correct', date: today, target: values[0], replacement: null, reason: values.slice(1).join(' | ') });
    case 'correct': {
      requireFields(3, '/correct Event-ID | reason | replacement-event-JSON');
      let replacement;
      try { replacement = JSON.parse(values.slice(2).join(' | ')); } catch { throw new BuildaError('Replacement must be valid JSON for one complete ledger event.'); }
      if (!replacement || typeof replacement !== 'object' || Array.isArray(replacement)) throw new BuildaError('Replacement must be one complete ledger event object.');
      if (['refund', 'returnStock'].includes(replacement.kind)) throw new BuildaError('New refund and physical-return records are not permitted. Record an owner-approved customer-credit issuance only after that feature is available.');
      if (replacement.kind === 'sale') {
        if (!amount(replacement.amount) || !amount(replacement.received) || Math.round(Number(replacement.amount) * 100) !== Math.round(Number(replacement.received) * 100))
          throw new BuildaError('Corrected customer sales must be fully settled. Partial payments are not accepted.');
      }
      return append({ kind: 'correct', date: today, target: values[0], replacement, reason: values[1] });
    }
    case 'report': {
      const { state } = await stateResult();
      const s = state.summary;
      return { text: [
        'FINANCIAL SUMMARY',
        `Business cash: ${dollars(s.businessCash)}`,
        `Personal cash: ${dollars(s.personalCash)}`,
        `Inventory at cost: ${dollars(s.inventory)}`,
        `Business receivables: ${dollars(s.businessReceivables)}`,
        `Business payables: ${dollars(s.businessPayables)}`,
        `Business debt: ${dollars(s.businessDebt)}`,
        `Business equity: ${dollars(s.businessEquity)}`,
        `Personal net worth: ${dollars(s.personalWorth)}`,
        `Deployable capital: ${s.deployable === null ? 'Not established' : dollars(s.deployable)}`,
        `Sustainable monthly amount: ${s.sustainable === null ? 'Not established' : dollars(s.sustainable)}`,
        'Unknown figures are not treated as zero.',
      ].join('\n'), keyboard: mainMenu };
    }
    case 'stock': {
      const { state } = await stateResult();
      const rows = state.products.filter((p) => p.weight > 0);
      return { text: rows.length ? 'INVENTORY\n' + rows.map((p) => `${safe(p.name)} — ${grams(p.weight)} — carrying cost ${dollars(p.cost)}`).join('\n') : 'No inventory has been recorded.', keyboard: mainMenu };
    }
    case 'customers': {
      const { state } = await stateResult();
      return { text: state.customers.length ? 'CUSTOMER RECORDS\n' + state.customers.map((c) => `${safe(c.name)} — ${c.sales} sale(s) — ${dollars(c.revenue)} revenue — ${dollars(c.outstanding)} outstanding`).join('\n') : 'No customer records yet.', keyboard: mainMenu };
    }
    case 'customer': {
      if (!raw.trim()) throw new BuildaError('Syntax: /customer Name');
      const { state } = await stateResult();
      const c = state.customers.find((x) => x.name.toLowerCase() === raw.trim().toLowerCase());
      if (!c) throw new BuildaError('Customer not found. Create one with /newcustomer Name.');
      return { text: `CUSTOMER: ${safe(c.name)}\nContact: ${safe(c.contact || 'Not recorded')}\nSales: ${c.sales}\nRevenue: ${dollars(c.revenue)}\nCOGS: ${dollars(c.cogs)}\nOutstanding: ${dollars(c.outstanding)}\nLast purchase: ${c.last ?? 'None'}\nNote: ${safe(c.note || 'None')}`, keyboard: mainMenu };
    }
    case 'recommend': {
      const { state } = await stateResult();
      const rows = businessRecommendations(state, today);
      const lines = rows.map((r) => {
        if (r.type === 'customer_economics') {
          return [r.action, ...r.customers.map((c) => `${safe(c.name)} — ${c.sales} sale(s); revenue ${dollars(c.revenueCents)}; COGS ${dollars(c.cogsCents)}; gross profit ${dollars(c.grossProfitCents)}; outstanding ${dollars(c.outstandingCents)}; repeat interval ${c.averageDaysBetweenPurchases === null ? 'not established' : c.averageDaysBetweenPurchases + ' days'}; contribution ${c.contributionStatus}.`), r.rationale].join('\n');
        }
        const scenarios = r.priceScenarios?.length ? '\nPrice comparisons: ' + r.priceScenarios.map((p) => `${p.discountPercent}% off — ${dollars(p.pricePerGramCents)}/g; gross margin ${p.grossMargin === null ? 'not established' : (p.grossMargin * 100).toFixed(1) + '%'}; gross contribution on current stock ${dollars(p.grossContributionAtCurrentStockCents)}`).join(' | ') : '';
        const missing = r.missingInputs?.length ? '\nMissing inputs: ' + r.missingInputs.join(', ') : '';
        return [r.action, r.product ? safe(r.product) + ': ' : '', r.rationale, r.priceGuidance ?? '', scenarios, missing].filter(Boolean).join('\n');
      });
      return { text: lines.length ? 'BUSINESS RECOMMENDATIONS\n' + lines.join('\n\n') : 'No actionable recommendations from the recorded information. Missing data will not be guessed.', keyboard: mainMenu };
    }
    case 'replenish': {
      const { state } = await stateResult();
      const rows = replenishmentAssessment(state, today);
      return { text: rows.length ? 'REPLENISHMENT ASSESSMENT\n' + rows.map((r) => `${safe(r.product)} — ${r.currentStockGrams} g on hand\n60-day sales: ${r.recentSoldGrams} g total; ${r.recentDailySalesGrams === null ? 'daily pace not established' : r.recentDailySalesGrams + ' g/day'}\nEstimated stock coverage: ${r.estimatedDaysOfStock === null ? 'not established' : r.estimatedDaysOfStock + ' days'}\n${r.recommendation}\nWhy: ${r.reason}\nMissing: ${r.missingInputs.join(', ')}.`).join('\n\n') : 'No inventory records to assess.', keyboard: mainMenu };
    }
    case 'history': {
      const { rows } = await stateResult();
      return { text: rows.length ? 'RECENT LEDGER ACTIVITY\n' + rows.slice(-15).reverse().map((r) => `#${r.seq} ${r.id} — ${r.event.date} — ${r.event.kind}`).join('\n') : 'The ledger is empty.', keyboard: mainMenu };
    }
    case 'backup':
      return { action: 'backup', keyboard: mainMenu };
    case 'restore':
      return { text: 'Send the encrypted Builda JSON backup as a document in this private chat. Restore is accepted only into an empty ledger.', keyboard: mainMenu };
    default:
      return { text: 'Unknown command. Use /help.', keyboard: mainMenu };
  }
}

export async function executeCallback(data, context) {
  const command = data === 'menu' ? 'menu' : data;
  return executeText('/' + command, context);
}

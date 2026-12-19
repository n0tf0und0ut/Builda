const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const amount=n=>Number.isSafeInteger(n)?usd.format(n/100):'Not established';
const action=(text,callback_data)=>({text,callback_data});
const detail=(text,page)=>action(text,'owner:money:'+page);
const home=action('Home','menu');
const moneyRoutes=/^owner:money:(overview|cash|profit|balances)$/;

export function ownerMoneyPage(route,state){
  const page=moneyRoutes.exec(route)?.[1];
  if(!page)return null;
  const s=state.summary??{};
  const last=(state.monthly??[]).at(-1);
  const businessKnown=state.accounts?.some(a=>a.domain==='business');
  const personalKnown=state.accounts?.some(a=>a.domain==='personal');
  const protectedCash=s.liquidity?.protections??{};
  let lines,rows;
  switch(page){
    case 'overview':
      lines=['Financial summary','',
        'Recorded business cash: '+amount(businessKnown?s.businessCash:null),
        'Available after protections: '+amount(s.deployable),
        'Latest recorded net profit: '+(last?amount(last.netProfit)+' · '+last.month:'Not established')];
      if(!Number.isSafeInteger(s.deployable))lines.push('Open Cash protections to see what is missing.');
      rows=[[detail('Cash protections','cash'),detail('Profit & cash activity','profit')],
        [detail('Balances','balances'),action('Monthly close','monthly')]];
      break;
    case 'cash':
      lines=['Cash protections','',
        'Available after protections: '+amount(s.deployable),
        ...[
          ['Operating reserve','operatingReserve'],['Tax provision','taxProvision'],
          ['Extra working capital','extraWorkingCapital'],['Business payables','payables'],
          ['Issued customer credit','issuedCredit'],['Earned, unissued loyalty','earnedUnissuedLoyalty'],
          ['Verified debt payments','scheduledDebt'],
        ].map(([label,key])=>label+': '+amount(protectedCash[key])),
        ...(s.liquidity?.blockers??[]).map(reason=>'Check: '+reason)];
      rows=[[action('Record debt payment coverage','gw:o:debt-payment-review'),action('Reserves & monthly costs','gw:o:finance-assumptions')]];
      break;
    case 'profit':
      lines=['Profit & cash activity','',
        ...(last?[
          'Latest ledger period: '+last.month+' (may still be open)',
          'Sales: '+amount(last.revenue),
          'Gross profit: '+amount(last.grossProfit),
          'Net profit: '+amount(last.netProfit)+' (includes asset gains or losses)',
          'Operating and investing cash activity: '+amount(last.businessCashFlow),
          'Cash activity excludes borrowing, principal payments and owner transfers.',
        ]:['No ledger period recorded yet.'])];
      rows=[[action('Path to $2,400','take-home:path'),action('Detailed report','report')]];
      break;
    case 'balances':
      lines=['Recorded balances','',
        'Business cash: '+amount(businessKnown?s.businessCash:null),
        'Personal cash: '+amount(personalKnown?s.personalCash:null),
        'Inventory at cost: '+amount(s.inventory),
        'Business receivables: '+amount(s.businessReceivables),
        'Business payables: '+amount(s.businessPayables),
        'Business debt: '+amount(s.businessDebt), 'Personal debt: '+amount(s.personalDebt)];
      rows=[[action('Financial activity','gw:o:finance-ledger-history'),action('Detailed report','report')]];
      break;
  }
  if(page!=='overview')rows.push([detail('Back','overview'),detail('Refresh',page),home]);
  else rows.push([detail('Refresh',page),home]);
  return {text:lines.join('\n'),keyboard:{inline_keyboard:rows}};
}

export const isOwnerMoneyRoute=route=>moneyRoutes.test(route);

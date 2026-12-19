const button=(text,callback_data)=>({text,callback_data});
const keyboard=rows=>({inline_keyboard:rows.map(row=>row.map(([label,route])=>button(label,route)))});

export const ownerHomeText='Builda\n\nRecord something, handle an order, or check the business.';
export const mainMenu=keyboard([
  [['Record activity','gw:s:record'],['Orders','orders']],
  [['Check business','gw:s:check'],['Manage','gw:s:manage']],
  [['Saved drafts','gw:drafts']],
]);

// These are entry points to existing workflows, not a second dispatch table for
// financial operations. The underlying handlers still authorize and validate.
const screens={
  record:{
    text:'Record activity\n\nChoose what already happened.',
    rows:[
      [['Record settled sale','gw:o:new-cash-sale'],['Record purchase','gw:o:new-purchase']],
      [['Record expense','gw:o:new-expense'],['Transfer cash','gw:o:new-transfer']],
      [['Other entries','gw:s:record-all']],
    ],
  },
  check:{
    text:'Check business\n\nChoose the answer you need.',
    rows:[
      [['Financial summary','report'],['Stock on hand','stock']],
      [['Path to $2,400','take-home:path'],['Monthly close','monthly']],
      [['More analysis','gw:s:insights']],
    ],
  },
  manage:{
    text:'Manage\n\nSet up or maintain your business records.',
    rows:[
      [['Products','gw:s:products'],['Inventory','gw:s:inventory']],
      [['Customers','gw:s:customers'],['Finances','gw:s:finances']],
      [['Settings','gw:s:settings'],['Help','help']],
    ],
  },
};

export function ownerSectionScreen(id){
  if(!Object.hasOwn(screens,id))return null;
  const screen=screens[id];
  return {text:screen.text,rows:keyboard(screen.rows).inline_keyboard};
}

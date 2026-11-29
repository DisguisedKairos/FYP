'use strict';

// Read adjacent amount alternatives as a single instruction. A missing repeated
// currency ("SGD 5 or 50") must not silently authorize the first value.
function additionalAmounts(message,match){
  const amounts=[];
  let rest=message.slice(match.index+match[0].length),next;
  while((next=rest.match(/^\s+(?:or|and)\s+(?:(?:maybe|perhaps|possibly|alternatively|about|around|approximately)\s+){0,2}(?:(?:SGD\s*|S\$\s*|\$\s*|amount(?:\s+(?:is|of))?\s*))?([-+\d][^\s]*)/i))){
    amounts.push(next[1]);rest=rest.slice(next[0].length);
  }
  return amounts;
}

function hasForeignAmount(message){
  const codes='USD|EUR|MYR|AUD|GBP|CNY|HKD|JPY|INR|CHF|US\\$|[\u00a3\u00a5\u20ac]';
  return /\b(?:USD|EUR|MYR|AUD|GBP|CNY|HKD|JPY|INR|CHF)\s*[-+\d]|(?:US\$|[\u00a3\u00a5\u20ac])\s*[-+\d]/i.test(message)
    || new RegExp('^\\s*(?:'+codes+')[.!?]?\\s*$','i').test(message)
    || new RegExp('\\b(?:in|use|currency(?:\\s+(?:is|to))?)\\s*:?\\s+(?:'+codes+')(?=\\s*(?:[.!?;,:]|$)|\\s+(?:instead|rather|please|for|to|from|by|on|today|tomorrow)\\b)','i').test(message);
}

module.exports={additionalAmounts,hasForeignAmount};

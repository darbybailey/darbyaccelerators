// SPDX-License-Identifier: Apache-2.0
// Offline planning only. Token IDs are sensitive. No token content appears in a plan.
const integer=(x,min,max)=>Number.isSafeInteger(x)&&x>=min&&x<=max;
const pairs=n=>n*(n+1)/2;
function shared(a,b,unit){
  if(!a)return 0;
  const length=Math.min(a.length,b.length);
  let i=0;
  while(i<length&&a[i]===b[i])i++;
  return i-i%unit;
}

/** Exact adjacent-prefix scheduling within ONE independent, reorderable cache partition.
 * Cache model: the immediately preceding prompt's complete blocks are resident.
 */
export function planPrefixes(sequences,blockSize=1){
  if(!Array.isArray(sequences)||sequences.length>100000||!integer(blockSize,1,1000000))
    throw new TypeError('Check sequence count and block size.');
  let totalTokens=0,attentionPairs=0;
  const order=[];
  for(const row of sequences){
    if(!(Array.isArray(row)||row instanceof Uint32Array)||!integer(row.length,1,1000000))
      throw new TypeError('Use nonempty token ID arrays.');
    totalTokens+=row.length;
    if(totalTokens>8000000)throw new RangeError('Batch exceeds eight million tokens.');
    for(const token of row)if(!integer(token,0,0xffffffff))throw new TypeError('Invalid token ID.');
    attentionPairs+=pairs(row.length);
    order.push(order.length);
  }
  function cost(){
    let last=null,reused=0,savedPairs=0;
    const reuse=[];
    for(const pos of order){
      const row=sequences[pos];
      const n=shared(last,row,blockSize);
      reuse.push(n);
      reused+=n;
      savedPairs+=pairs(n);
      last=row;
    }
    return {reused,prefillTokens:totalTokens-reused,attentionPairs:attentionPairs-savedPairs,reuse};
  }
  const original=cost();
  // Every shared prefix is a contiguous interval. At any block depth a group
  // of k rows can have at most k - 1 internal adjacent edges. This attains it.
  order.sort((i,j)=>{
    const a=sequences[i],b=sequences[j],n=shared(a,b,1);
    return n===Math.min(a.length,b.length)?a.length-b.length||i-j:a[n]-b[n];
  });
  const planned=cost();
  return {blockSize,totalTokens,attentionPairs,original,planned,order,
    fewerPrefillTokens:original.prefillTokens-planned.prefillTokens,
    fewerAttentionPairs:original.attentionPairs-planned.attentionPairs};
}

/** Exact 0/1 context selection. Mandatory blocks cannot be traded away.
 * Objective: maximum optional utility, then minimum tokens, then keep earlier
 * choices on exact ties. Keep blocks intact and return them in original order.
 */
export function selectContext(blocks,budget){
  if(!Array.isArray(blocks)||blocks.length>256||!integer(budget,0,65536))
    throw new TypeError('Use at most 256 blocks and a budget up to 65,536.');
  let requiredTokens=0,totalTokens=0;
  for(const b of blocks){
    if(!b||!integer(b.tokens,1,65536)||!integer(b.utility,0,1000000)||
      (Object.hasOwn(b,'required')&&typeof b.required!=='boolean'))throw new TypeError('Invalid block.');
    if(b.required)requiredTokens+=b.tokens;
    totalTokens+=b.tokens;
  }
  if(requiredTokens>budget)throw new RangeError('Required blocks exceed the token budget.');
  const remaining=Math.min(totalTokens,budget)-requiredTokens;
  const width=remaining+1;
  const best=new Int32Array(width).fill(-1);
  const trace=new Uint8Array(Math.ceil(width*blocks.length/8));
  best[0]=0;
  for(let i=0;i<blocks.length;i++){
    const b=blocks[i];
    if(b.required||!b.utility)continue;
    for(let n=remaining;n>=b.tokens;n--){
      const prev=best[n-b.tokens];
      if(prev<0||prev+b.utility<=best[n])continue;
      best[n]=prev+b.utility;
      const bit=i*width+n;
      trace[bit>>>3]|=1<<(bit&7);
    }
  }
  let at=0;
  for(let i=1;i<width;i++)if(best[i]>best[at])at=i;
  const used=requiredTokens+at;
  const selected=[],omitted=[];
  let utility=0;
  for(let i=blocks.length-1;i>=0;i--){
    const b=blocks[i],bit=i*width+at;
    if(b.required||(trace[bit>>>3]&(1<<(bit&7)))){
      selected.push(i);
      if(!b.required)at-=b.tokens;
      utility+=b.utility;
    }else omitted.push(i);
  }
  return {budget,requiredTokens,totalTokens,used,utility,available:budget-used,
    selected:selected.reverse(),omitted:omitted.reverse(),reviewRequired:omitted.length>0};
}

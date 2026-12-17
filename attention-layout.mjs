// SPDX-License-Identifier: Apache-2.0
// Private local pipe for the optional NumPy benchmark. No files or sockets.
import {createInterface} from 'node:readline';
import {packLengths} from './pack.mjs';
import {buildLayout,verifyLayout} from './layout.mjs';

for await (const line of createInterface({input:process.stdin})) {
  try {
    const {rows,capacity}=JSON.parse(line);
    if(!Number.isInteger(capacity)||capacity<1||capacity>256||
       !Array.isArray(rows)||rows.length>512||rows.some(r=>!Array.isArray(r))||
       rows.reduce((sum,r)=>sum+r.length,0)>16384) throw Error();
    const plan=packLengths(rows.map(r=>r.length),capacity);
    const layout=buildLayout(rows,plan);
    verifyLayout(rows,plan,layout);
    const fields=['tokens','positionIds','cuSeqlens','windowSegments','segmentToRow'];
    console.log(JSON.stringify(Object.fromEntries(fields.map(k=>[k,[...layout[k]]]))));
  } catch {
    console.log('null');
  }
}

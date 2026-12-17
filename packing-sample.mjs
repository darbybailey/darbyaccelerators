// SPDX-License-Identifier: Apache-2.0
// Reconstruct the packing example from compute.mjs without running attention.
// Its two attention fixtures consume 104 stems and 192 suffixes.
export function packingSample() {
  let seed = 31;
  const draw = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
  for (let i = 0; i < 104 * 112 + 192 * 16; i++) draw();
  return {capacity: 2048, lengths: Array.from({length: 4096}, () => 16 + (draw() >>> 4) % 2017),
    certificate: {capacity: 2048, steps: [
      [0,0], [299,4], [447,6], [590,8], [728,9], [731,10], [886,12], [1023,13],
      [1026,14], [1163,16], [1318,17], [1321,18], [1459,20], [1602,22], [1750,26],
    ]}};
}

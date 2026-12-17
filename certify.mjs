// SPDX-License-Identifier: Apache-2.0
import {readFileSync} from 'node:fs';
import {packLengths} from './pack.mjs';
import {certifyPacking} from './packing-proof.mjs';
import {packingSample} from './packing-sample.mjs';

try {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--sample-input') {
    const {lengths, capacity} = packingSample();
    console.log(JSON.stringify({lengths, capacity}));
  } else {
    const example = args.length === 1 && args[0] === '--example';
    if (!example && !(args.length === 0 || (args.length === 2 && args[0] === '--certificate'))) {
      throw Error('Use --example, --sample-input, or pipe a JSON batch with optional --certificate FILE.');
    }
    const batch = example ? packingSample() : JSON.parse(readFileSync(0, 'utf8'));
    const {lengths, capacity} = batch;
    const certificate = args.length === 2 ? JSON.parse(readFileSync(args[1], 'utf8')) : batch.certificate;
    const result = certifyPacking(lengths, capacity, packLengths(lengths, capacity), certificate);
    console.log(JSON.stringify(result, null, 2));
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}

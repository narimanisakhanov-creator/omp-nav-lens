import { inspect } from './discovery.js';

const expected = process.argv[2];
if (!['enabled', 'disabled'].includes(expected)) throw Error('Expected enabled or disabled');
// Never submit a prompt on a live provider. This checks only the public catalog.
const result = await inspect({}, expected === 'enabled', []);
console.log(`Nav Lens registration count: ${result.registrations}`);

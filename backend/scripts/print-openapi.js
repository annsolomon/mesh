// Prints the OpenAPI document (used by CI to publish docs/openapi.json and by client generators).
import { openapi } from '../src/openapi.js';
process.stdout.write(`${JSON.stringify(openapi, null, 2)}\n`);

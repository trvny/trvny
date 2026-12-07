import { writeFile } from 'node:fs/promises';
import { magazineJsonSchema } from '../src/lib/digest-schema.mjs';

await writeFile(new URL('../public/przeglad/magazine.schema.json', import.meta.url),
  JSON.stringify(magazineJsonSchema(), null, 2) + '\n');

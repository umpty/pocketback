import { run } from './app.ts';
import { Client } from './client.ts';
import { blobOnly } from './trusted.ts';

window.trustedTypes?.createPolicy('default', { createScriptURL: blobOnly });

run(() => new Client());

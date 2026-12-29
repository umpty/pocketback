import { run } from './app.ts';
import { Client } from './client.ts';

const policy = window.trustedTypes;
policy?.createPolicy('default', {
  createScriptURL(url) {
    if (url.startsWith('blob:')) {
      return url;
    }
    throw new TypeError('Only the worker of this page may start.');
  },
});

run(() => new Client());

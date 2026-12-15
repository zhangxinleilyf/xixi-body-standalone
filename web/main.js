import React from 'react';
import { createRoot } from 'react-dom/client';
const root = createRoot(document.getElementById('root'));
globalThis.__ModuleLoader__ = {
  load({ factory }) {
    const host = { effect(fn) { const run = fn(); for (const register of run()) register(); }, slots: {
      inject(name, cb) { return cb; },
      register({ name }, view) { return () => { if (name === 'main') root.render(view()); }; }
    }};
    factory(name => { if (name === 'react') return React; throw Error('Unexpected dependency'); }).apply(host);
  }
};
await import('../lib/client.js');

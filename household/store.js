// Chooses the data store: Firebase when a config is present, otherwise the local Demo store.
import { firebaseConfig } from './firebase-config.js';
import { flags } from './flags.js';
import { createDemoStore } from './store-demo.js';

export async function createStore() {
  if (flags.liveSync && firebaseConfig && firebaseConfig.apiKey && firebaseConfig.projectId) {
    try {
      const { createFirebaseStore } = await import('./store-firebase.js');
      return await createFirebaseStore(firebaseConfig);
    } catch (err) {
      // Log only the error kind: messages can carry request details, and nothing personal belongs in logs.
      console.error('Firebase could not start.', err && (err.code || err.name) ? (err.code || err.name) : 'unknown');
      if (!flags.demoFallbackOnError) throw err;
      const demo = createDemoStore();
      demo.label = 'Firebase could not start. Running in Demo mode.';
      return demo;
    }
  }
  return createDemoStore();
}

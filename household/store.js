// Chooses the data store: Firebase when a config is present, otherwise the local Demo store.
import { firebaseConfig } from './firebase-config.js';
import { createDemoStore } from './store-demo.js';

export async function createStore() {
  if (firebaseConfig && firebaseConfig.apiKey && firebaseConfig.projectId) {
    try {
      const { createFirebaseStore } = await import('./store-firebase.js');
      return await createFirebaseStore(firebaseConfig);
    } catch (err) {
      console.error('Firebase could not start; falling back to Demo mode.', err);
      const demo = createDemoStore();
      demo.label = 'Firebase could not start (' + (err && err.message ? err.message : 'unknown error') + '). Running in Demo mode.';
      return demo;
    }
  }
  return createDemoStore();
}

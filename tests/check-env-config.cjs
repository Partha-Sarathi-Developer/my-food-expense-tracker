// Deploy guard: refuses to deploy an environment whose app config would not talk to that environment's own Firebase project.
// Usage: FIREBASE_PROJECT_ID=<id> node tests/check-env-config.cjs <staging|production>
const path = require('path');
const { pathToFileURL } = require('url');

(async () => {
  const env = process.argv[2];
  const want = process.env.FIREBASE_PROJECT_ID;
  if (!['staging', 'production'].includes(env)) { console.error('Usage: check-env-config.cjs <staging|production>'); process.exit(2); }
  if (!want) { console.error('FIREBASE_PROJECT_ID is not set for the ' + env + ' environment.'); process.exit(1); }
  const cfg = (await import(pathToFileURL(path.join(__dirname, '..', 'household', 'config', env + '.js')).href)).firebaseConfig;
  const prod = (await import(pathToFileURL(path.join(__dirname, '..', 'household', 'config', 'production.js')).href)).firebaseConfig;
  if (!cfg || !cfg.projectId || !cfg.apiKey) { console.error(`household/config/${env}.js has no Firebase config yet: the deployed site would run in Demo mode. Paste the ${env} project's web config first.`); process.exit(1); }
  if (cfg.projectId !== want) { console.error(`household/config/${env}.js points at "${cfg.projectId}" but this environment deploys to "${want}".`); process.exit(1); }
  if (env === 'staging' && cfg.projectId === prod.projectId) { console.error('Staging must not use the production Firebase project.'); process.exit(1); }
  console.log(`${env}: config matches project ${want}`);
})();

// PRODUCTION: the live Firebase project. The web config is not a secret; data is protected by firestore.rules.
// Real households use this. Do not point tests or experiments at it.
export const firebaseConfig = {
  apiKey: "AIzaSyDzIYe9mdRuHEnnRSbbcliwRPsGfNZaiGk",
  authDomain: "roomate-expenses-3f5b4.firebaseapp.com",
  projectId: "roomate-expenses-3f5b4",
  storageBucket: "roomate-expenses-3f5b4.firebasestorage.app",
  messagingSenderId: "195930192634",
  appId: "1:195930192634:web:cf8f83808eeddd64246743"
};

export const flags = {
  errorReportUrl: null,      // https endpoint that receives scrubbed error reports (kind, code, file:line only); null = none sent
  liveSync: true,            // false = always run the local Demo store
  demoFallbackOnError: true, // if Firebase cannot start, fall back to Demo mode (and say so on screen)
  emailLink: false,          // email-link sign-in (turn on only after enabling it in Firebase Auth)
};

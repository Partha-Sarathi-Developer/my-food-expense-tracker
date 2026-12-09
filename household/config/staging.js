// STAGING: a separate Firebase project for pre-release checks (create it in Phase 6, then paste its web config here).
// While this is null, the staging site runs in Demo mode so nobody touches production data by accident.
//
// export const firebaseConfig = { apiKey: "...", authDomain: "...", projectId: "...", storageBucket: "...", messagingSenderId: "...", appId: "..." };
export const firebaseConfig = null;

export const flags = {
  liveSync: true,
  demoFallbackOnError: true,
  emailLink: true,
};

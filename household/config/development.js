// DEVELOPMENT: used on localhost. Null means Demo mode (data stays in your browser), so local work never writes to live data.
// To try live sync while developing, paste a development Firebase project's web config here,
// or open the page with ?env=production (localhost only) when you really want the live project.
export const firebaseConfig = null;

export const flags = {
  errorReportUrl: null,      // https endpoint that receives scrubbed error reports (kind, code, file:line only); null = none sent
  liveSync: true,
  demoFallbackOnError: true,
  emailLink: true,
};

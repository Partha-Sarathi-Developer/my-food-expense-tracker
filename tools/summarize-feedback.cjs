// Summarises pilot feedback for the organiser. Reads a JSON export of the `feedback` collection and prints, per topic,
// how many notes, the average rating, how many households and people took part, and the comments.
// Accepts either a plain array of notes, or the Firestore REST format ({ documents: [{ fields: { ... } }] }).
//
// Get the data (needs your Google Cloud sign-in; the app itself can never read other people's notes):
//   gcloud auth login
//   curl -s -H "Authorization: Bearer $(gcloud auth print-access-token)" \
//     "https://firestore.googleapis.com/v1/projects/<PROJECT_ID>/databases/(default)/documents/feedback?pageSize=300" > feedback.json
// Then: node tools/summarize-feedback.cjs feedback.json
const fs = require('fs');

const TOPICS = ['roles', 'splits', 'other'];

function fromRestValue(v) {
  if (v === null || typeof v !== 'object') return v;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('booleanValue' in v) return v.booleanValue;
  if ('timestampValue' in v) return v.timestampValue;
  return null;
}

// Turn either export format into plain notes.
function normalize(input) {
  const list = Array.isArray(input) ? input : (input && Array.isArray(input.documents) ? input.documents : []);
  return list.map(d => {
    if (d && d.fields) { const o = {}; for (const k of Object.keys(d.fields)) o[k] = fromRestValue(d.fields[k]); return o; }
    return d;
  }).filter(n => n && TOPICS.includes(n.topic) && Number.isInteger(n.rating) && n.rating >= 1 && n.rating <= 5);
}

function summarize(input) {
  const notes = normalize(input);
  const out = { total: notes.length, households: new Set(notes.map(n => n.householdId)).size, people: new Set(notes.map(n => n.createdBy)).size, topics: {} };
  for (const t of TOPICS) {
    const mine = notes.filter(n => n.topic === t);
    const hist = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 }; mine.forEach(n => { hist[n.rating]++; });
    out.topics[t] = {
      count: mine.length,
      average: mine.length ? Math.round(mine.reduce((a, n) => a + n.rating, 0) / mine.length * 100) / 100 : null,
      lowRatings: mine.filter(n => n.rating <= 2).length,
      histogram: hist,
      households: new Set(mine.map(n => n.householdId)).size,
      comments: mine.filter(n => typeof n.comment === 'string' && n.comment.trim()).map(n => ({ rating: n.rating, month: n.month, comment: n.comment.trim() })),
    };
  }
  return out;
}

function render(s) {
  const lines = [`Notes: ${s.total} from ${s.people} people in ${s.households} households`];
  for (const t of TOPICS) {
    const x = s.topics[t];
    lines.push('', `${t.toUpperCase()}: ${x.count} notes, average ${x.average === null ? 'n/a' : x.average}/5, ${x.lowRatings} rated 1 or 2, ${x.households} households`);
    lines.push('  ratings 1..5: ' + [1, 2, 3, 4, 5].map(r => x.histogram[r]).join(' / '));
    x.comments.forEach(c => lines.push(`  - (${c.rating}/5, ${c.month}) ${c.comment}`));
  }
  return lines.join('\n');
}

module.exports = { normalize, summarize, render };

if (require.main === module) {
  const file = process.argv[2];
  if (!file) { console.error('Usage: node tools/summarize-feedback.cjs feedback.json'); process.exit(2); }
  console.log(render(summarize(JSON.parse(fs.readFileSync(file, 'utf8')))));
}

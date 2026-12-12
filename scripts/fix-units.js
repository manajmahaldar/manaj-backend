/**
 * Fixes units that do not make sense for a post's category, e.g. a water pump
 * priced "per kg" (see src/migrations/fixUnits.js). The server also runs this
 * once by itself on start; this script is for checking or re-running by hand.
 *
 *   node scripts/fix-units.js            # dry run: prints what would change
 *   node scripts/fix-units.js --apply    # writes the changes
 *
 * Uses MONGODB_URI from .env (or the environment). Check the printed host first.
 */
require('dotenv').config();
const mongoose = require('mongoose');
const { fixUnits } = require('../src/migrations/fixUnits');

const APPLY = process.argv.includes('--apply');

(async () => {
    const uri = process.env.MONGODB_URI;
    if (!uri) { console.error('MONGODB_URI is not set.'); process.exit(1); }
    await mongoose.connect(uri);
    const { host, name } = mongoose.connection;
    console.log(`Database: ${host}/${name} (${APPLY ? 'APPLY' : 'dry run'})`);
    const counts = await fixUnits(mongoose.connection.db, { apply: APPLY, log: (line) => console.log(line) });
    const total = counts.listings + counts.buyingposts;
    console.log(total ? (APPLY ? 'Done.' : 'Nothing written. Run with --apply to fix.') : 'All units already fit their category.');
    await mongoose.disconnect();
})().catch((err) => { console.error(err.message); process.exit(1); });

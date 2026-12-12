/**
 * Fixes units that do not make sense for a post's category, e.g. a water pump
 * priced "per kg". The unit becomes the category's default (equipment → piece);
 * numbers are not changed. The old units are kept in legacy.unitFix.
 *
 *   node scripts/fix-units.js            # dry run: prints what would change
 *   node scripts/fix-units.js --apply    # writes the changes
 *
 * Uses MONGODB_URI from .env (or the environment). Check the printed host first.
 */
require('dotenv').config();
const mongoose = require('mongoose');
const { unitForCategory } = require('../src/utils/listingFields');

const APPLY = process.argv.includes('--apply');
const COLLECTIONS = [
    { name: 'listings', title: 'productName', price: 'price', qty: 'quantity' },
    { name: 'buyingposts', title: 'fishName', price: 'buyingPrice', qty: 'requiredQuantity' },
];

(async () => {
    const uri = process.env.MONGODB_URI;
    if (!uri) { console.error('MONGODB_URI is not set.'); process.exit(1); }
    await mongoose.connect(uri);
    const { host, name } = mongoose.connection;
    console.log(`Database: ${host}/${name} (${APPLY ? 'APPLY' : 'dry run'})`);

    let total = 0;
    for (const c of COLLECTIONS) {
        const col = mongoose.connection.db.collection(c.name);
        const docs = await col.find({}, { projection: { category: 1, priceUnit: 1, quantityUnit: 1, [c.title]: 1, [c.price]: 1, [c.qty]: 1 } }).toArray();
        const changes = [];
        for (const d of docs) {
            const priceUnit = unitForCategory(d.category, d.priceUnit);
            const quantityUnit = unitForCategory(d.category, d.quantityUnit);
            if (priceUnit === d.priceUnit && quantityUnit === d.quantityUnit) continue;
            changes.push({ d, priceUnit, quantityUnit });
            console.log(`  ${c.name} ${d._id} [${d.category}] "${d[c.title]}": ₹${d[c.price]} / ${d.priceUnit} → / ${priceUnit}; qty ${d[c.qty] ?? '-'} ${d.quantityUnit} → ${quantityUnit}`);
        }
        if (APPLY) {
            for (const { d, priceUnit, quantityUnit } of changes) {
                await col.updateOne({ _id: d._id }, {
                    $set: { priceUnit, quantityUnit, 'legacy.unitFix': { priceUnit: d.priceUnit, quantityUnit: d.quantityUnit } },
                });
            }
        }
        console.log(`${c.name}: ${docs.length} total, ${changes.length} ${APPLY ? 'fixed' : 'would change'}`);
        total += changes.length;
    }
    console.log(total ? (APPLY ? 'Done.' : 'Nothing written. Run with --apply to fix.') : 'All units already fit their category.');
    await mongoose.disconnect();
})().catch((err) => { console.error(err.message); process.exit(1); });

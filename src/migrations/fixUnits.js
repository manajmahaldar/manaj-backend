/**
 * Fixes units that do not make sense for a post's category, e.g. a water pump
 * priced "per kg". The unit becomes the category's default (equipment → piece);
 * numbers are not changed. The old units are kept in legacy.unitFix.
 *
 * Safe to run again: posts whose units already fit are left alone.
 * Used by scripts/fix-units.js and, once, on server start (runOnce).
 */
const { unitForCategory } = require('../utils/listingFields');

const MIGRATION_ID = 'fix-units-2026-12-12';

const COLLECTIONS = [
    { name: 'listings', title: 'productName', price: 'price', qty: 'quantity' },
    { name: 'buyingposts', title: 'fishName', price: 'buyingPrice', qty: 'requiredQuantity' },
];

/**
 * @param {import('mongodb').Db} db
 * @param {{ apply?: boolean, log?: (line: string) => void }} options
 * @returns {Promise<{ listings: number, buyingposts: number }>} posts changed (or that would change)
 */
const fixUnits = async (db, { apply = false, log = () => {} } = {}) => {
    const counts = {};
    for (const c of COLLECTIONS) {
        const col = db.collection(c.name);
        const docs = await col.find({}, {
            projection: { category: 1, priceUnit: 1, quantityUnit: 1, [c.title]: 1, [c.price]: 1, [c.qty]: 1 },
        }).toArray();
        let changed = 0;
        for (const d of docs) {
            const priceUnit = unitForCategory(d.category, d.priceUnit);
            const quantityUnit = unitForCategory(d.category, d.quantityUnit);
            if (priceUnit === d.priceUnit && quantityUnit === d.quantityUnit) continue;
            changed += 1;
            log(`  ${c.name} ${d._id} [${d.category}] "${d[c.title]}": ₹${d[c.price]} / ${d.priceUnit} → / ${priceUnit}; qty ${d[c.qty] ?? '-'} ${d.quantityUnit} → ${quantityUnit}`);
            if (apply) {
                await col.updateOne({ _id: d._id }, {
                    $set: { priceUnit, quantityUnit, 'legacy.unitFix': { priceUnit: d.priceUnit, quantityUnit: d.quantityUnit } },
                });
            }
        }
        log(`${c.name}: ${docs.length} total, ${changed} ${apply ? 'fixed' : 'would change'}`);
        counts[c.name] = changed;
    }
    return counts;
};

/**
 * Runs the fix once per database. A record in the "migrations" collection is
 * inserted first and acts as a lock: with several server instances only the
 * one whose insert succeeds runs it. If the fix fails the record is removed so
 * the next start tries again.
 */
const runOnce = async (db) => {
    const migrations = db.collection('migrations');
    try {
        await migrations.insertOne({ _id: MIGRATION_ID, status: 'running', startedAt: new Date() });
    } catch (err) {
        if (err.code === 11000) return null; // already applied (or running elsewhere)
        throw err;
    }
    try {
        const counts = await fixUnits(db, { apply: true });
        await migrations.updateOne({ _id: MIGRATION_ID }, { $set: { status: 'done', appliedAt: new Date(), counts } });
        console.log(`[migration] ${MIGRATION_ID}: fixed ${counts.listings} listings, ${counts.buyingposts} buy posts`);
        return counts;
    } catch (err) {
        await migrations.deleteOne({ _id: MIGRATION_ID }).catch(() => {});
        throw err;
    }
};

module.exports = { fixUnits, runOnce, MIGRATION_ID };

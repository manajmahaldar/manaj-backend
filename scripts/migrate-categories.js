/**
 * Migrate listings and buying posts to the 5 categories and numeric
 * price / quantity with units. Safe to run more than once: documents that
 * are already converted are skipped. Values that cannot be parsed are kept
 * in a `legacy` field so nothing is lost.
 *
 *   node scripts/migrate-categories.js          # dry run: shows what would change
 *   node scripts/migrate-categories.js --apply  # writes the changes
 *
 * Uses MONGODB_URI from .env. Check the printed host before using --apply.
 */
require('dotenv').config();
const mongoose = require('mongoose');
const {
    CATEGORIES, normalizeCategory, normalizeUnit, parseNumber, unitFromText, round2
} = require('../src/utils/listingFields');
const { DEFAULT_UNIT } = require('../src/services/postInput');

const APPLY = process.argv.includes('--apply');

const isDone = (doc, priceField) =>
    CATEGORIES.includes(doc.category) && typeof doc[priceField] === 'number' && doc.priceUnit;

/** Build the $set / $unset for one document. */
const convert = (doc, { priceField, qtyField }) => {
    const set = {};
    const unset = {};
    const legacy = { ...(doc.legacy || {}) };

    // Category
    let cat = normalizeCategory(doc.category);
    if (!cat) {
        cat = { category: 'fish', subCategory: '' };
        legacy.category = doc.category;
    }
    set.category = cat.category;
    set.subCategory = doc.subCategory || cat.subCategory;

    // Unit: explicit unit field, else a unit written in the quantity / price text.
    // Numbers are NOT rescaled: real posts showed sellers often picked the wrong
    // unit (e.g. "₹600 per gm" for feed), so rescaling would invent prices.
    // gm / ton / mound become kg and the original unit is kept in legacy.unit.
    const hit = normalizeUnit(doc.unit)
        || unitFromText(doc[qtyField])
        || unitFromText(doc[priceField])
        || { unit: DEFAULT_UNIT[cat.category], factor: 1 };
    const unitHit = { unit: hit.unit, factor: 1 };
    if (doc.unit && (!normalizeUnit(doc.unit) || hit.factor !== 1)) legacy.unit = doc.unit;

    // Price per unit, as the seller typed it
    const price = parseNumber(doc[priceField]);
    if (price === null) {
        legacy[priceField] = doc[priceField];
        set[priceField] = 0;
    } else {
        set[priceField] = round2(price / unitHit.factor);
    }

    // Quantity
    const qty = parseNumber(doc[qtyField]);
    if (qty === null) {
        if (doc[qtyField] !== undefined && doc[qtyField] !== '') legacy[qtyField] = doc[qtyField];
        set[qtyField] = qtyField === 'requiredQuantity' ? 0 : null;
    } else {
        set[qtyField] = round2(qty * unitHit.factor);
    }

    set.priceUnit = unitHit.unit;
    set.quantityUnit = unitHit.unit;

    if ('mrp' in doc) {
        const mrp = parseNumber(doc.mrp);
        set.mrp = mrp === null ? null : round2(mrp / unitHit.factor);
        if (mrp === null && doc.mrp) legacy.mrp = doc.mrp;
    }
    if ('unit' in doc) unset.unit = '';
    if (Object.keys(legacy).length) set.legacy = legacy;

    return { set, unset };
};

const migrate = async (name, opts) => {
    const col = mongoose.connection.collection(name);
    const docs = await col.find({}).toArray();
    let changed = 0;
    let withLegacy = 0;

    for (const doc of docs) {
        if (isDone(doc, opts.priceField)) continue;
        const { set, unset } = convert(doc, opts);
        changed += 1;
        if (set.legacy) withLegacy += 1;
        if (!APPLY) {
            console.log(`  ${name} ${doc._id}: ${doc.category} → ${set.category}/${set.subCategory || '-'}, ` +
                `${opts.priceField} ${JSON.stringify(doc[opts.priceField])} → ${set[opts.priceField]} per ${set.priceUnit}, ` +
                `${opts.qtyField} ${JSON.stringify(doc[opts.qtyField])} → ${set[opts.qtyField]}`);
            continue;
        }
        const update = { $set: set };
        if (Object.keys(unset).length) update.$unset = unset;
        await col.updateOne({ _id: doc._id }, update);
    }
    console.log(`${name}: ${docs.length} total, ${changed} ${APPLY ? 'migrated' : 'to migrate'}, ${withLegacy} with unparsed values kept in "legacy"`);
};

(async () => {
    if (!process.env.MONGODB_URI) {
        console.error('MONGODB_URI is not set.');
        process.exit(1);
    }
    await mongoose.connect(process.env.MONGODB_URI);
    console.log(`Database: ${mongoose.connection.host}/${mongoose.connection.name} (${APPLY ? 'APPLY' : 'dry run'})`);

    await migrate('listings', { priceField: 'price', qtyField: 'quantity' });
    await migrate('buyingposts', { priceField: 'buyingPrice', qtyField: 'requiredQuantity' });

    await mongoose.disconnect();
})().catch((err) => {
    console.error(err);
    process.exit(1);
});

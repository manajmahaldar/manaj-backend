/**
 * Builds the MongoDB filter, sort and paging for the public listing and
 * buying-post feeds, so both behave the same way.
 */
const User = require('../models/User');
const { CATEGORIES, normalizeCategory, categoryAliases, parseNumber } = require('../utils/listingFields');

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Words people search with → category
const SEARCH_WORDS = {
    fish: ['fish', 'fishes', 'mach', 'machh', 'মাছ', 'मछली'],
    seed: ['seed', 'seeds', 'spawn', 'fingerling', 'pona', 'renu', 'পোনা', 'চারা', 'রেণু'],
    feed: ['feed', 'feeds', 'food', 'khabar', 'খাবার', 'ফিড', 'दाना'],
    medicine: ['medicine', 'medicines', 'treatment', 'chemical', 'oshudh', 'ওষুধ', 'दवा'],
    equipment: ['equipment', 'equipments', 'tool', 'tools', 'net', 'aerator', 'pump', 'যন্ত্র', 'পাম্প']
};

/** Accepts "fish", "Fish", "Spawn,Fingerling", ... and matches new and old stored values. */
const categoryFilter = (param) => {
    const wanted = new Set();
    String(param).split(',').forEach((v) => {
        const hit = normalizeCategory(v);
        if (hit) wanted.add(hit.category);
    });
    if (!wanted.size) return null;
    const values = [...wanted].flatMap((c) => [c, ...categoryAliases(c)]);
    return { $in: [...new Set(values)] };
};

/**
 * @param {object} q   req.query (already stripped of $ operators)
 * @param {{ nameField: string, priceField: string, descField: string, ownerField: string }} f
 */
const buildFeedQuery = async (q, f) => {
    const query = { status: 'approved' };

    if (q.category) {
        const cat = categoryFilter(q.category);
        if (cat) query.category = cat;
    }
    if (q.subCategory) query.subCategory = new RegExp(`^${escapeRegex(String(q.subCategory))}$`, 'i');
    if (q.district) query.district = String(q.district);
    if (q.localDistrict) query.localDistrict = String(q.localDistrict);

    const minPrice = parseNumber(q.minPrice);
    const maxPrice = parseNumber(q.maxPrice);
    if (minPrice !== null || maxPrice !== null) {
        query[f.priceField] = {};
        if (minPrice !== null) query[f.priceField].$gte = minPrice;
        if (maxPrice !== null) query[f.priceField].$lte = maxPrice;
    }

    if (q.sellerRole) {
        const ids = await User.find({ role: String(q.sellerRole) }).distinct('_id');
        query[f.ownerField] = { $in: ids };
    }

    if (q.search) {
        const raw = String(q.search).trim().slice(0, 80);
        if (raw) {
            const regex = new RegExp(escapeRegex(raw), 'i');
            const or = [
                { [f.nameField]: regex },
                { subCategory: regex },
                { [f.descField]: regex },
                { district: regex },
                { localDistrict: regex }
            ];
            const lower = raw.toLowerCase();
            const cats = CATEGORIES.filter((c) => SEARCH_WORDS[c].some((w) => lower.includes(w)));
            if (cats.length) or.push({ category: { $in: cats.flatMap((c) => [c, ...categoryAliases(c)]) } });
            query.$or = or;
        }
    }

    return query;
};

const feedSort = (sort, priceField) => {
    if (sort === 'price_asc') return { [priceField]: 1, createdAt: -1 };
    if (sort === 'price_desc') return { [priceField]: -1, createdAt: -1 };
    return { createdAt: -1 };
};

const pageParams = (q) => {
    const page = Math.max(1, Number.parseInt(q.page, 10) || 1);
    const limit = Math.min(50, Math.max(1, Number.parseInt(q.limit, 10) || 12));
    return { page, limit, skip: (page - 1) * limit };
};

module.exports = { buildFeedQuery, feedSort, pageParams, categoryFilter };

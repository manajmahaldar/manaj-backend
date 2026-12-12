/**
 * Shared rules for listing / buying-post fields: the 5 categories, units,
 * and parsers that turn old free-text values ("Fingerling", "50 kg", "₹1,200")
 * into the canonical shape. Used by controllers and scripts/migrate-categories.js.
 */

const CATEGORIES = ['fish', 'seed', 'feed', 'medicine', 'equipment'];
const UNITS = ['piece', 'kg', 'quintal', 'ton', '1000pcs', 'packet', 'bottle', 'bag', 'litre', 'unit'];

// The units that make sense for each category (bulk trade). The first is the default.
// Equipment is never sold by weight.
const CATEGORY_UNITS = {
    fish:      ['kg', 'quintal', 'ton', 'piece'],
    seed:      ['1000pcs', 'piece', 'kg'],
    feed:      ['bag', 'kg', 'ton'],
    medicine:  ['packet', 'bottle', 'litre', 'kg'],
    equipment: ['piece', 'unit']
};

/** A unit allowed for the category, or the category's default. */
const unitForCategory = (category, unit) => {
    const allowed = CATEGORY_UNITS[category] || CATEGORY_UNITS.fish;
    return allowed.includes(unit) ? unit : allowed[0];
};

// Old category values → [category, subCategory]
const LEGACY_CATEGORIES = {
    'fish': ['fish', ''],
    'fresh fish': ['fish', ''],
    'prawn': ['fish', 'prawn'],
    'prawns': ['fish', 'prawn'],
    'crab': ['fish', 'crab'],
    'crabs': ['fish', 'crab'],
    'dry fish': ['fish', 'dry fish'],
    'shellfish': ['fish', 'shellfish'],
    'মাছ': ['fish', ''],
    'seed': ['seed', ''],
    'fish seed': ['seed', ''],
    'spawn/seed': ['seed', ''],
    'spawn': ['seed', 'spawn'],
    'fingerling': ['seed', 'fingerling'],
    'yearling': ['seed', 'yearling'],
    'পোনা': ['seed', ''],
    'feed': ['feed', ''],
    'fish feed': ['feed', ''],
    'ফিড': ['feed', ''],
    'medicine': ['medicine', ''],
    'fish medicine': ['medicine', ''],
    'ওষুধ': ['medicine', ''],
    'equipment': ['equipment', ''],
    'fish equipment': ['equipment', '']
};

/** @returns {{ category: string, subCategory: string } | null} */
const normalizeCategory = (value) => {
    const key = String(value || '').trim().toLowerCase();
    const hit = LEGACY_CATEGORIES[key];
    return hit ? { category: hit[0], subCategory: hit[1] } : null;
};

/** Every stored value (new or legacy) that means one of the 5 categories. */
const categoryAliases = (category) =>
    Object.entries(LEGACY_CATEGORIES)
        .filter(([, [cat]]) => cat === category)
        .flatMap(([alias]) => [alias, alias.replace(/\b\w/g, (c) => c.toUpperCase())]);

// Old unit text → canonical unit and the factor that converts the old quantity into it
const LEGACY_UNITS = {
    'piece': ['piece', 1], 'pieces': ['piece', 1], 'pcs': ['piece', 1], 'pc': ['piece', 1], 'pis': ['piece', 1], 'পিস': ['piece', 1], 'টি': ['piece', 1],
    'kg': ['kg', 1], 'kgs': ['kg', 1], 'kilo': ['kg', 1], 'কেজি': ['kg', 1],
    'gm': ['kg', 0.001], 'g': ['kg', 0.001], 'gram': ['kg', 0.001], 'grams': ['kg', 0.001],
    'mound': ['kg', 40], 'maund': ['kg', 40], 'mon': ['kg', 40], 'মণ': ['kg', 40],
    'ton': ['ton', 1], 'tons': ['ton', 1], 'tonne': ['ton', 1],
    'quintal': ['quintal', 1], 'quintals': ['quintal', 1], 'qtl': ['quintal', 1], 'কুইন্টাল': ['quintal', 1],
    'bottle': ['bottle', 1], 'bottles': ['bottle', 1], 'বোতল': ['bottle', 1],
    '1000pcs': ['1000pcs', 1], 'thousand': ['1000pcs', 1], 'hajar': ['1000pcs', 1], 'হাজার': ['1000pcs', 1],
    'packet': ['packet', 1], 'packets': ['packet', 1], 'pack': ['packet', 1], 'pkt': ['packet', 1],
    'bag': ['bag', 1], 'bags': ['bag', 1], 'bosta': ['bag', 1], 'বস্তা': ['bag', 1],
    'litre': ['litre', 1], 'liter': ['litre', 1], 'litres': ['litre', 1], 'liters': ['litre', 1], 'l': ['litre', 1], 'ltr': ['litre', 1],
    'unit': ['unit', 1], 'units': ['unit', 1], 'nos': ['unit', 1], 'no': ['unit', 1]
};

/** @returns {{ unit: string, factor: number } | null} */
const normalizeUnit = (value) => {
    const key = String(value || '').trim().toLowerCase().replace(/\.$/, '');
    if (UNITS.includes(key)) return { unit: key, factor: 1 };
    const hit = LEGACY_UNITS[key];
    return hit ? { unit: hit[0], factor: hit[1] } : null;
};

const BN_DIGITS = { '০': '0', '১': '1', '২': '2', '৩': '3', '৪': '4', '৫': '5', '৬': '6', '৭': '7', '৮': '8', '৯': '9' };

/** First number in a value: 220, "220", "₹1,200", "50 kg", "৫০" → number; otherwise null. */
const parseNumber = (value) => {
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (value === null || value === undefined) return null;
    const text = String(value).replace(/[০-৯]/g, (d) => BN_DIGITS[d]).replace(/,/g, '');
    const match = text.match(/\d+(\.\d+)?/);
    return match ? Number(match[0]) : null;
};

/** Unit written inside a value such as "50 kg" or "10 bags", if any. */
const unitFromText = (value) => {
    const words = String(value || '').toLowerCase().replace(/[\d.,]/g, ' ').split(/[\s/]+/).filter(Boolean);
    for (const word of words) {
        const hit = normalizeUnit(word);
        if (hit) return hit;
    }
    return null;
};

/** Round to 2 decimals to keep converted values readable. */
const round2 = (n) => Math.round(n * 100) / 100;

module.exports = {
    CATEGORIES,
    UNITS,
    CATEGORY_UNITS,
    unitForCategory,
    normalizeCategory,
    categoryAliases,
    normalizeUnit,
    parseNumber,
    unitFromText,
    round2
};

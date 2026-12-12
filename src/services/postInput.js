/**
 * Turns a create/update request body into canonical fields for a Listing
 * ("sell") or a BuyingPost ("buy"). Accepts both the new form fields and the
 * older free-text values (e.g. from the AI listing assistant).
 */
const {
    normalizeCategory, normalizeUnit, parseNumber, unitFromText, round2, CATEGORY_UNITS, unitForCategory
} = require('../utils/listingFields');

const DEFAULT_UNIT = Object.fromEntries(Object.entries(CATEGORY_UNITS).map(([c, units]) => [c, units[0]]));

const clean = (v) => (v === undefined || v === null ? '' : String(v).trim());

/**
 * Resolve a price or quantity and its unit. A legacy unit such as "ton" is
 * converted to kg, scaling the number the right way.
 */
const resolveAmount = (rawValue, rawUnit, fallbackUnit, isPrice) => {
    const value = parseNumber(rawValue);
    const unitHit = normalizeUnit(rawUnit) || unitFromText(rawValue);
    if (value === null) return { value: null, unit: unitHit ? unitHit.unit : fallbackUnit };
    if (!unitHit) return { value, unit: fallbackUnit };
    const scaled = isPrice ? value / unitHit.factor : value * unitHit.factor;
    return { value: round2(scaled), unit: unitHit.unit };
};

/**
 * @param {object} body      request body (strings from multipart forms)
 * @param {object} user      req.user (for phone / location defaults)
 * @param {'sell'|'buy'} kind
 * @param {boolean} partial  true for updates: only fields present in body are returned
 */
const buildPostFields = (body = {}, user = {}, kind = 'sell', partial = false) => {
    const out = {};
    const has = (k) => body[k] !== undefined && body[k] !== '';

    // Category (+ sub-category implied by legacy values like "Fingerling")
    if (has('category') || !partial) {
        const cat = normalizeCategory(body.category) || { category: 'fish', subCategory: '' };
        out.category = cat.category;
        out.subCategory = clean(body.subCategory) || cat.subCategory;
    } else if (body.subCategory !== undefined) {
        out.subCategory = clean(body.subCategory);
    }
    const category = out.category || normalizeCategory(body.category)?.category || 'fish';
    const fallbackUnit = DEFAULT_UNIT[category];

    // Name
    const nameKey = kind === 'sell' ? 'productName' : 'fishName';
    const name = clean(body[nameKey] ?? body.productName ?? body.fishName);
    if (name || !partial) out[nameKey] = name;

    // Price
    const priceKey = kind === 'sell' ? 'price' : 'buyingPrice';
    const rawPrice = body[priceKey] ?? body.price ?? body.buyingPrice;
    if (rawPrice !== undefined || !partial) {
        const price = resolveAmount(rawPrice, body.priceUnit ?? body.unit, fallbackUnit, true);
        out[priceKey] = price.value;
        out.priceUnit = price.unit;
    } else if (has('priceUnit')) {
        out.priceUnit = normalizeUnit(body.priceUnit)?.unit || fallbackUnit;
    }

    // Quantity
    const qtyKey = kind === 'sell' ? 'quantity' : 'requiredQuantity';
    const rawQty = body[qtyKey] ?? body.quantity ?? body.requiredQuantity;
    if (rawQty !== undefined || !partial) {
        const qty = resolveAmount(rawQty, body.quantityUnit ?? body.unit, out.priceUnit || fallbackUnit, false);
        out[qtyKey] = qty.value;
        out.quantityUnit = qty.unit;
    } else if (has('quantityUnit')) {
        out.quantityUnit = normalizeUnit(body.quantityUnit)?.unit || fallbackUnit;
    }

    // Only units that make sense for the category (no water pump "per kg")
    if (out.category || !partial) {
        if (out.priceUnit) out.priceUnit = unitForCategory(category, out.priceUnit);
        if (out.quantityUnit) out.quantityUnit = unitForCategory(category, out.quantityUnit);
    }

    if (kind === 'sell' && has('mrp')) out.mrp = parseNumber(body.mrp);

    // Bulk details (all optional)
    if (body.size !== undefined) out.size = clean(body.size).slice(0, 60);
    if (body.minOrder !== undefined) { const n = parseNumber(body.minOrder); out.minOrder = n > 0 ? n : null; }
    if (body.village !== undefined) out.village = clean(body.village).slice(0, 80);
    const dateKey = kind === 'sell' ? 'availableFrom' : 'neededBy';
    if (body[dateKey] !== undefined) {
        const d = body[dateKey] ? new Date(body[dateKey]) : null;
        out[dateKey] = d && !Number.isNaN(d.getTime()) ? d : null;
    }

    // Description (optional)
    const descKey = kind === 'sell' ? 'description' : 'additionalRequirement';
    const desc = body[descKey] ?? body.description ?? body.additionalRequirement;
    if (desc !== undefined || !partial) out[descKey] = clean(desc);

    // Location: defaults to the user's profile
    if (has('district') || !partial) out.district = clean(body.district) || user.district || '';
    if (body.localDistrict !== undefined || !partial) out.localDistrict = clean(body.localDistrict ?? user.localDistrict);
    if (body.policeStation !== undefined) out.policeStation = clean(body.policeStation);

    const lat = parseNumber(body.lat);
    const lng = parseNumber(body.lng);
    if (lat !== null && lng !== null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
        out.location = { type: 'Point', coordinates: [lng, lat] };
    } else if (!partial && user.location?.coordinates?.length === 2 && !has('district')) {
        out.location = user.location;
    }

    // Phone: defaults to the account phone
    if (has('phoneNumber') || !partial) out.phoneNumber = clean(body.phoneNumber) || user.phone || '';

    return out;
};

module.exports = { buildPostFields, DEFAULT_UNIT };

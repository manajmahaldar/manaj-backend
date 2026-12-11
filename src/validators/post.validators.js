/**
 * express-validator rules for listings ("sell") and buying posts ("buy").
 * They accept the new form values and the older free-text ones, since
 * services/postInput.js normalizes both.
 */
const { body } = require('express-validator');
const { normalizeCategory, normalizeUnit, parseNumber } = require('../utils/listingFields');

const isCategory = (v) => Boolean(normalizeCategory(v));
const isUnit = (v) => Boolean(normalizeUnit(v));
const isAmount = (v) => parseNumber(v) !== null && parseNumber(v) >= 0;
const MAX_PRICE = 10_000_000;

const rules = (kind, partial) => {
    const name  = kind === 'sell' ? 'productName' : 'fishName';
    const price = kind === 'sell' ? 'price' : 'buyingPrice';
    const qty   = kind === 'sell' ? 'quantity' : 'requiredQuantity';
    const need  = (chain) => (partial ? chain.optional({ values: 'falsy' }) : chain);

    return [
        need(body('category')).custom(isCategory).withMessage('Choose a category.'),
        need(body(name)).trim().isLength({ min: 2, max: 80 }).withMessage('Write what you are selling (2–80 letters).'),
        need(body(price))
            .custom(isAmount).withMessage('Enter a price.')
            .bail()
            .custom((v) => parseNumber(v) <= MAX_PRICE).withMessage('Price looks too high.'),
        body('priceUnit').optional({ values: 'falsy' }).custom(isUnit).withMessage('Choose a price unit.'),
        (kind === 'buy' ? need(body(qty)) : body(qty).optional({ values: 'falsy' }))
            .custom(isAmount).withMessage('Enter a quantity.'),
        body('quantityUnit').optional({ values: 'falsy' }).custom(isUnit).withMessage('Choose a quantity unit.'),
        body('subCategory').optional().isString().trim().isLength({ max: 40 }),
        body(kind === 'sell' ? 'description' : 'additionalRequirement').optional().isString().isLength({ max: 1000 })
            .withMessage('Description is too long (max 1000 letters).'),
        body('phoneNumber').optional({ values: 'falsy' }).custom((v) => /^(\+?91)?[6-9]\d{9}$/.test(String(v).replace(/\D/g, '').slice(-12)))
            .withMessage('Enter a valid 10-digit mobile number.'),
        body('lat').optional({ values: 'falsy' }).isFloat({ min: -90, max: 90 }).withMessage('Invalid location.'),
        body('lng').optional({ values: 'falsy' }).isFloat({ min: -180, max: 180 }).withMessage('Invalid location.')
    ];
};

module.exports = {
    createListingRules: rules('sell', false),
    updateListingRules: rules('sell', true),
    createPostRules: rules('buy', false),
    updatePostRules: rules('buy', true)
};

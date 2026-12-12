/**
 * Public browse feed: one small, lean response for the home page and the
 * listings page, for both "for sale" (listings) and "want to buy" (buying posts).
 *
 *   GET /api/feed?view=sell|buy&category=&subCategory=&search=&minPrice=&maxPrice=
 *                &sort=&page=&limit=&state=&area=&counts=1
 *
 * - counts=1 adds the number of live posts per category (used by the home tiles)
 * - state / area (the viewer's state and district) put nearby posts first
 * - Phone numbers are never included; see POST /api/contact-clicks/reveal
 */
const Listing = require('../models/Listing');
const BuyingPost = require('../models/BuyingPost');
const { CATEGORIES, normalizeCategory } = require('../utils/listingFields');
const { buildFeedQuery, feedSort, pageParams } = require('../services/feedQuery');

const VIEWS = {
    sell: {
        Model: Listing, owner: 'sellerId', name: 'productName', price: 'price',
        qty: 'quantity', desc: 'description'
    },
    buy: {
        Model: BuyingPost, owner: 'traderId', name: 'fishName', price: 'buyingPrice',
        qty: 'requiredQuantity', desc: 'additionalRequirement'
    }
};

const projectionFor = (v) => ({
    category: 1, subCategory: 1, [v.name]: 1, [v.price]: 1, priceUnit: 1, [v.qty]: 1, quantityUnit: 1,
    district: 1, localDistrict: 1, createdAt: 1, [v.owner]: 1, cover: { $first: '$photos' },
    size: 1, minOrder: 1
});

/** Same shape for both views so cards need no special cases. */
const toItem = (doc, v, kind, sellers) => ({
    _id: doc._id,
    kind,
    title: doc[v.name],
    category: normalizeCategory(doc.category)?.category || doc.category,
    subCategory: doc.subCategory || '',
    price: doc[v.price],
    priceUnit: doc.priceUnit,
    quantity: doc[v.qty],
    quantityUnit: doc.quantityUnit,
    size: doc.size || '',
    minOrder: doc.minOrder || null,
    cover: doc.cover || null,
    state: doc.district,
    district: doc.localDistrict || '',
    createdAt: doc.createdAt,
    sellerName: sellers.get(String(doc[v.owner])) || ''
});

const sellerNames = async (docs, owner) => {
    const User = require('../models/User');
    const ids = [...new Set(docs.map((d) => String(d[owner])).filter(Boolean))];
    if (!ids.length) return new Map();
    const users = await User.find({ _id: { $in: ids } }, { name: 1 }).lean();
    return new Map(users.map((u) => [String(u._id), u.name || '']));
};

const countByCategory = async (Model) => {
    const rows = await Model.aggregate([
        { $match: { status: 'approved' } },
        { $group: { _id: '$category', n: { $sum: 1 } } }
    ]);
    const counts = Object.fromEntries(CATEGORIES.map((c) => [c, 0]));
    rows.forEach(({ _id, n }) => {
        const cat = normalizeCategory(_id)?.category;
        if (cat) counts[cat] += n;
    });
    return counts;
};

exports.getFeed = async (req, res) => {
    try {
        const kind = req.query.view === 'buy' ? 'buy' : 'sell';
        const v = VIEWS[kind];
        const { page, limit, skip } = pageParams({ limit: 20, ...req.query });
        const match = await buildFeedQuery(req.query, {
            nameField: v.name, priceField: v.price, descField: v.desc, ownerField: v.owner
        });

        // Nearby first: same district, then same state, then everything else (newest first in each)
        const state = req.query.state ? String(req.query.state) : '';
        const area = req.query.area ? String(req.query.area) : '';
        const nearbyFirst = (state || area) && !req.query.sort;

        const pipeline = [{ $match: match }];
        if (nearbyFirst) {
            pipeline.push({
                $addFields: {
                    _near: {
                        $add: [
                            { $cond: [{ $and: [!!area, { $eq: ['$localDistrict', area] }] }, 2, 0] },
                            { $cond: [{ $and: [!!state, { $eq: ['$district', state] }] }, 1, 0] }
                        ]
                    }
                }
            });
            pipeline.push({ $sort: { _near: -1, createdAt: -1 } });
        } else {
            pipeline.push({ $sort: feedSort(req.query.sort, v.price) });
        }
        // One extra row tells us whether another page exists, without a count query
        pipeline.push({ $skip: skip }, { $limit: limit + 1 }, { $project: projectionFor(v) });

        const [docs, counts] = await Promise.all([
            v.Model.aggregate(pipeline),
            req.query.counts === '1' ? countByCategory(v.Model) : null
        ]);
        const hasMore = docs.length > limit;
        const pageDocs = hasMore ? docs.slice(0, limit) : docs;
        const sellers = await sellerNames(pageDocs, v.owner);

        res.json({
            items: pageDocs.map((d) => toItem(d, v, kind, sellers)),
            page,
            hasMore,
            ...(counts && { counts })
        });
    } catch (err) {
        console.error('Error in getFeed:', err);
        res.status(500).json({ msg: 'Could not load posts.' });
    }
};

/** POST /api/feed/view { kind, id } — adds one view to a live post. Always answers 204. */
exports.recordView = async (req, res) => {
    const { kind, id } = req.body || {};
    const Model = kind === 'buy' ? BuyingPost : Listing;
    if (/^[0-9a-fA-F]{24}$/.test(String(id || ''))) {
        Model.updateOne({ _id: id, status: 'approved' }, { $inc: { views: 1 } }).catch(() => {});
    }
    res.status(204).end();
};

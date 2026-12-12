const mongoose = require('mongoose');
const User = require('../models/User');
const Listing = require('../models/Listing');
const BuyingPost = require('../models/BuyingPost');
const ContactClick = require('../models/ContactClick');
const { clearCache } = require('../middleware/cache');

const TZ = 'Asia/Kolkata';
const DAY = 24 * 60 * 60 * 1000;
const CATEGORIES = ['fish', 'seed', 'feed', 'medicine', 'equipment'];
const USER_FIELDS = 'name phone role district localDistrict accountStatus verifiedStatus isFlagged profilePicture createdAt';

const startOfTodayIST = () => {
    // Midnight in India, expressed in UTC
    const now = new Date();
    const ist = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
    ist.setUTCHours(0, 0, 0, 0);
    return new Date(ist.getTime() - 5.5 * 60 * 60 * 1000);
};

const toMap = (rows) => Object.fromEntries(rows.map((r) => [r._id ?? 'other', r.n]));
const perDay = (field = '$createdAt') => ({ $dateToString: { format: '%Y-%m-%d', date: field, timezone: TZ } });
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * GET /api/admin/overview
 * Everything the overview screen needs, computed in parallel (one round of
 * queries instead of many sequential counts). Cached for 60 seconds by the route.
 */
exports.overview = async (req, res) => {
    try {
        const today = startOfTodayIST();
        const d7 = new Date(today.getTime() - 6 * DAY);
        const d30 = new Date(today.getTime() - 29 * DAY);
        const notAdmin = { role: { $ne: 'admin' } };

        const [users, sellerIds, traderIds, buyerIds, listingCats, buyingCats, taps, listingDays, buyingDays, places] = await Promise.all([
            User.aggregate([
                { $match: notAdmin },
                { $facet: {
                    total: [{ $count: 'n' }],
                    today: [{ $match: { createdAt: { $gte: today } } }, { $count: 'n' }],
                    d7: [{ $match: { createdAt: { $gte: d7 } } }, { $count: 'n' }],
                    d30: [{ $match: { createdAt: { $gte: d30 } } }, { $count: 'n' }],
                    suspended: [{ $match: { accountStatus: 'suspended' } }, { $count: 'n' }],
                    days: [{ $match: { createdAt: { $gte: d30 } } }, { $group: { _id: perDay(), n: { $sum: 1 } } }],
                } },
            ]),
            Listing.distinct('sellerId'),
            BuyingPost.distinct('traderId'),
            ContactClick.distinct('userId', { userId: { $ne: null } }),
            Listing.aggregate([{ $match: { status: 'approved' } }, { $group: { _id: '$category', n: { $sum: 1 } } }]),
            BuyingPost.aggregate([{ $match: { status: 'approved' } }, { $group: { _id: '$category', n: { $sum: 1 } } }]),
            ContactClick.aggregate([{ $facet: {
                all: [{ $group: { _id: '$type', n: { $sum: 1 } } }],
                d7: [{ $match: { createdAt: { $gte: d7 } } }, { $group: { _id: '$type', n: { $sum: 1 } } }],
                d30: [{ $match: { createdAt: { $gte: d30 } } }, { $group: { _id: '$type', n: { $sum: 1 } } }],
            } }]),
            Listing.aggregate([{ $match: { createdAt: { $gte: d30 } } }, { $group: { _id: perDay(), n: { $sum: 1 } } }]),
            BuyingPost.aggregate([{ $match: { createdAt: { $gte: d30 } } }, { $group: { _id: perDay(), n: { $sum: 1 } } }]),
            User.aggregate([
                { $match: { ...notAdmin, localDistrict: { $nin: [null, ''] } } },
                { $group: { _id: { district: '$localDistrict', state: '$district' }, n: { $sum: 1 } } },
                { $sort: { n: -1 } },
                { $limit: 6 },
            ]),
        ]);

        const u = users[0];
        const first = (arr) => arr?.[0]?.n || 0;
        const sellers = new Set([...sellerIds, ...traderIds].map(String));
        const t = taps[0];

        // One row per day for the last 30 days, gaps filled with 0
        const userDays = toMap(u.days);
        const postDays = toMap(listingDays);
        const buyDays = toMap(buyingDays);
        const series = Array.from({ length: 30 }, (_, i) => {
            const day = new Date(d30.getTime() + i * DAY + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
            return { day, users: userDays[day] || 0, posts: (postDays[day] || 0) + (buyDays[day] || 0) };
        });

        const sell = toMap(listingCats);
        const buy = toMap(buyingCats);

        res.json({
            users: { total: first(u.total), today: first(u.today), d7: first(u.d7), d30: first(u.d30), suspended: first(u.suspended) },
            sellers: sellers.size,
            buyers: buyerIds.length,
            posts: {
                sell: Object.values(sell).reduce((a, b) => a + b, 0),
                buy: Object.values(buy).reduce((a, b) => a + b, 0),
                byCategory: CATEGORIES.map((c) => ({ category: c, sell: sell[c] || 0, buy: buy[c] || 0 })),
            },
            taps: {
                all: { whatsapp: 0, call: 0, ...toMap(t.all) },
                d7: { whatsapp: 0, call: 0, ...toMap(t.d7) },
                d30: { whatsapp: 0, call: 0, ...toMap(t.d30) },
            },
            places: places.map((p) => ({ district: p._id.district, state: p._id.state, users: p.n })),
            series,
        });
    } catch (err) {
        console.error('admin overview error:', err);
        res.status(500).json({ msg: 'Could not load the overview' });
    }
};

/**
 * GET /api/admin/people?search=&status=&page=&limit=
 * Users with how many posts they made and how many times they tapped WhatsApp/Call.
 */
exports.people = async (req, res) => {
    try {
        const page = Math.max(1, parseInt(req.query.page, 10) || 1);
        const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 20));
        const match = { role: { $ne: 'admin' } };
        const search = String(req.query.search || '').trim();
        if (search) {
            const re = { $regex: escapeRegex(search), $options: 'i' };
            match.$or = [{ name: re }, { phone: re }, { localDistrict: re }, { district: re }];
        }
        if (['active', 'suspended', 'pending'].includes(req.query.status)) match.accountStatus = req.query.status;

        const [rows, total] = await Promise.all([
            User.aggregate([
                { $match: match },
                { $sort: { createdAt: -1 } },
                { $skip: (page - 1) * limit },
                { $limit: limit },
                { $lookup: { from: 'listings', let: { id: '$_id' }, pipeline: [{ $match: { $expr: { $eq: ['$sellerId', '$$id'] } } }, { $count: 'n' }], as: 'l' } },
                { $lookup: { from: 'buyingposts', let: { id: '$_id' }, pipeline: [{ $match: { $expr: { $eq: ['$traderId', '$$id'] } } }, { $count: 'n' }], as: 'b' } },
                { $lookup: { from: 'contactclicks', let: { id: '$_id' }, pipeline: [{ $match: { $expr: { $eq: ['$userId', '$$id'] } } }, { $count: 'n' }], as: 'c' } },
                { $project: {
                    name: 1, phone: 1, role: 1, district: 1, localDistrict: 1, accountStatus: 1, verifiedStatus: 1, isFlagged: 1, profilePicture: 1, createdAt: 1,
                    posts: { $add: [{ $ifNull: [{ $first: '$l.n' }, 0] }, { $ifNull: [{ $first: '$b.n' }, 0] }] },
                    taps: { $ifNull: [{ $first: '$c.n' }, 0] },
                } },
            ]),
            User.countDocuments(match),
        ]);

        res.json({ items: rows, total, page, hasMore: page * limit < total });
    } catch (err) {
        console.error('admin people error:', err);
        res.status(500).json({ msg: 'Could not load users' });
    }
};

/** GET /api/admin/people/:id — one user, their posts and their tap counts. */
exports.person = async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ msg: 'User not found' });
        const id = new mongoose.Types.ObjectId(req.params.id);
        const [user, listings, buying, taps] = await Promise.all([
            User.findById(id).select(USER_FIELDS).lean(),
            Listing.find({ sellerId: id }).select('productName category subCategory price priceUnit photos status createdAt').sort({ createdAt: -1 }).limit(50).lean(),
            BuyingPost.find({ traderId: id }).select('productName fishName category subCategory buyingPrice priceUnit photos status createdAt').sort({ createdAt: -1 }).limit(50).lean(),
            ContactClick.aggregate([{ $match: { userId: id } }, { $group: { _id: '$type', n: { $sum: 1 } } }]),
        ]);
        if (!user) return res.status(404).json({ msg: 'User not found' });
        res.json({
            user,
            taps: { whatsapp: 0, call: 0, ...toMap(taps) },
            posts: [
                ...listings.map((l) => ({ _id: l._id, kind: 'sell', title: l.productName, category: l.category, price: l.price, priceUnit: l.priceUnit, cover: l.photos?.[0] || '', status: l.status, createdAt: l.createdAt })),
                ...buying.map((b) => ({ _id: b._id, kind: 'buy', title: b.productName || b.fishName, category: b.category, price: b.buyingPrice, priceUnit: b.priceUnit, cover: b.photos?.[0] || '', status: b.status, createdAt: b.createdAt })),
            ].sort((a, b) => b.createdAt - a.createdAt),
        });
    } catch (err) {
        console.error('admin person error:', err);
        res.status(500).json({ msg: 'Could not load the user' });
    }
};

/**
 * GET /api/admin/all-posts?kind=sell|buy&category=&state=&flagged=1&search=&page=
 * Every post (any status), newest first, with the poster's name and phone.
 */
exports.allPosts = async (req, res) => {
    try {
        const kind = req.query.kind === 'buy' ? 'buy' : 'sell';
        const Model = kind === 'buy' ? BuyingPost : Listing;
        const ownerField = kind === 'buy' ? 'traderId' : 'sellerId';
        const page = Math.max(1, parseInt(req.query.page, 10) || 1);
        const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 20));

        const match = {};
        if (CATEGORIES.includes(req.query.category)) match.category = req.query.category;
        if (req.query.state) match.district = String(req.query.state);
        if (req.query.flagged === '1') match.isFlagged = true;
        const search = String(req.query.search || '').trim();
        if (search) {
            const re = { $regex: escapeRegex(search), $options: 'i' };
            match.$or = kind === 'buy'
                ? [{ productName: re }, { fishName: re }, { localDistrict: re }]
                : [{ productName: re }, { localDistrict: re }];
        }

        const [items, total] = await Promise.all([
            Model.find(match)
                .select(`${ownerField} productName fishName category subCategory price buyingPrice priceUnit photos status isFlagged district localDistrict createdAt`)
                .populate(ownerField, 'name phone')
                .sort({ createdAt: -1 })
                .skip((page - 1) * limit)
                .limit(limit)
                .lean(),
            Model.countDocuments(match),
        ]);

        res.json({
            items: items.map((p) => ({
                _id: p._id,
                kind,
                title: p.productName || p.fishName,
                category: p.category,
                subCategory: p.subCategory,
                price: kind === 'buy' ? p.buyingPrice : p.price,
                priceUnit: p.priceUnit,
                cover: p.photos?.[0] || '',
                status: p.status,
                isFlagged: Boolean(p.isFlagged),
                state: p.district,
                district: p.localDistrict,
                createdAt: p.createdAt,
                owner: p[ownerField] ? { _id: p[ownerField]._id, name: p[ownerField].name, phone: p[ownerField].phone } : null,
            })),
            total,
            page,
            hasMore: page * limit < total,
        });
    } catch (err) {
        console.error('admin posts error:', err);
        res.status(500).json({ msg: 'Could not load posts' });
    }
};

/** PUT /api/admin/people/:id/status { status: 'active' | 'suspended' } */
exports.setStatus = async (req, res) => {
    try {
        const { status } = req.body;
        if (!['active', 'suspended'].includes(status)) return res.status(400).json({ msg: 'Status must be active or suspended' });
        if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ msg: 'User not found' });
        const user = await User.findOneAndUpdate(
            { _id: req.params.id, role: { $ne: 'admin' } },
            { accountStatus: status },
            { new: true },
        ).select(USER_FIELDS).lean();
        if (!user) return res.status(404).json({ msg: 'User not found' });
        clearCache('/api/admin');
        res.json(user);
    } catch (err) {
        console.error('admin status error:', err);
        res.status(500).json({ msg: 'Could not update the user' });
    }
};

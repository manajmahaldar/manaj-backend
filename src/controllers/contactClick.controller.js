const ContactClick = require('../models/ContactClick');
const { clearCache } = require('../middleware/cache');

// @desc    Track a Call Now or WhatsApp button click
// @route   POST /api/contact-clicks
// @access  Public or Protected
exports.trackClick = async (req, res) => {
    try {
        const { type, targetPhone } = req.body;
        if (!type || !['call', 'whatsapp'].includes(type)) {
            return res.status(400).json({ msg: 'Invalid click type. Must be call or whatsapp.' });
        }

        const click = new ContactClick({
            userId: req.user ? req.user.id : null,
            type,
            targetPhone: targetPhone || ''
        });

        await click.save();
        clearCache('/api/admin/stats');
        clearCache('/api/admin/users/analytics');

        res.status(201).json({ success: true, click });
    } catch (err) {
        console.error('Error tracking contact click:', err);
        res.status(500).json({ msg: 'Server error tracking click' });
    }
};

// @desc    Give a signed-in user the phone number for a post and record the click
// @route   POST /api/contact-clicks/reveal  { kind: 'sell'|'buy', id, type: 'call'|'whatsapp' }
// @access  Signed in. Phone numbers are not part of any public listing response.
exports.revealContact = async (req, res) => {
    try {
        const { kind, id, type } = req.body;
        if (!['call', 'whatsapp'].includes(type)) return res.status(400).json({ msg: 'Invalid contact type.' });
        const Model = kind === 'buy' ? require('../models/BuyingPost') : require('../models/Listing');
        const owner = kind === 'buy' ? 'traderId' : 'sellerId';

        const post = await Model.findOne({ _id: id, status: 'approved' }, { phoneNumber: 1, [owner]: 1 }).lean();
        if (!post) return res.status(404).json({ msg: 'This post is no longer available.' });

        let phone = String(post.phoneNumber || '').replace(/\D/g, '');
        if (!phone) {
            const User = require('../models/User');
            const owner_ = await User.findById(post[owner], { phone: 1 }).lean();
            phone = String(owner_?.phone || '').replace(/\D/g, '');
        }
        if (!phone) return res.status(404).json({ msg: 'The seller has not added a phone number.' });
        // 10-digit Indian numbers get the country code for WhatsApp
        const international = phone.length === 10 ? `91${phone}` : phone;

        ContactClick.create({ userId: req.user.id, type, targetPhone: phone, postId: post._id, postKind: kind === 'buy' ? 'buy' : 'sell' }).catch(() => {});
        // Count the tap on the post itself (not when owners tap their own post)
        if (String(post[owner]) !== String(req.user.id)) Model.updateOne({ _id: post._id }, { $inc: { contactTaps: 1 } }).catch(() => {});
        clearCache('/api/admin/stats');

        res.json({ phone: phone.slice(-10), whatsapp: international });
    } catch (err) {
        if (err.name === 'CastError') return res.status(404).json({ msg: 'This post is no longer available.' });
        console.error('Error revealing contact:', err);
        res.status(500).json({ msg: 'Server error' });
    }
};

// @desc    Get Call Now & WhatsApp click analytics for admin
// @route   GET api/admin/contact-clicks/stats
// @access  Admin only
exports.getContactClickStats = async (req, res) => {
    try {
        const [totalCallClicks, totalWhatsappClicks, recentClicks, trendData] = await Promise.all([
            ContactClick.countDocuments({ type: 'call' }),
            ContactClick.countDocuments({ type: 'whatsapp' }),
            ContactClick.find()
                .sort({ createdAt: -1 })
                .limit(20)
                .populate('userId', 'name phone role district localDistrict profilePicture')
                .lean(),
            ContactClick.aggregate([
                {
                    $match: {
                        createdAt: { $gte: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) }
                    }
                },
                {
                    $group: {
                        _id: {
                            date: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } },
                            type: "$type"
                        },
                        count: { $sum: 1 }
                    }
                },
                { $sort: { "_id.date": 1 } }
            ])
        ]);

        // Process trend data into formatted timeline
        const trendMap = {};
        trendData.forEach(item => {
            const date = item._id.date;
            const type = item._id.type;
            if (!trendMap[date]) {
                trendMap[date] = { date, call: 0, whatsapp: 0, total: 0 };
            }
            trendMap[date][type] = item.count;
            trendMap[date].total += item.count;
        });

        const formattedTrend = Object.values(trendMap);

        res.json({
            totalCallClicks,
            totalWhatsappClicks,
            totalClicks: totalCallClicks + totalWhatsappClicks,
            recentClicks,
            trend: formattedTrend
        });
    } catch (err) {
        console.error('Error fetching contact click stats:', err);
        res.status(500).json({ msg: 'Server error fetching contact click stats' });
    }
};

const BuyingPost = require('../models/BuyingPost');
const { uploadPostFiles, MAX_POST_PHOTOS } = require('../config/cloudinary');
const { clearCache } = require('../middleware/cache');
const FraudService = require('../services/FraudService');
const { buildPostFields } = require('../services/postInput');
const { buildFeedQuery, feedSort, pageParams } = require('../services/feedQuery');

// Category-specific extras kept from the old form (all optional)
const EXTRA_FIELDS = ['size', 'feedType', 'medicineType', 'strength', 'packingSize'];
const pickExtras = (body) => Object.fromEntries(
    EXTRA_FIELDS.filter((k) => body[k] !== undefined).map((k) => [k, String(body[k]).trim()])
);
const badRequest = (err) => err.status === 400 || err.name === 'ValidationError';

exports.createPost = async (req, res) => {
    try {
        const fields = buildPostFields(req.body, req.user, 'buy');
        if (!fields.district) return res.status(400).json({ msg: 'Choose your state and district.' });
        if (!fields.phoneNumber) return res.status(400).json({ msg: 'Add a mobile number.' });

        const { photos } = await uploadPostFiles(req.files);

        const fraudResult = await FraudService.detectListingSpam(req.user.id, {
            fishName: fields.fishName, category: fields.category
        }, 'BuyingPost');

        const post = await BuyingPost.create({
            ...pickExtras(req.body),
            ...fields,
            traderId: req.user.id,
            photos,
            isFlagged: fraudResult.isFlagged,
            fraudReason: fraudResult.reason,
            fraudScore: fraudResult.fraudScore,
            status: 'approved' // Live immediately; fraud flag kept for admin review
        });

        clearCache('/api/posts');
        res.status(201).json(post);
    } catch (err) {
        if (badRequest(err)) return res.status(400).json({ msg: err.status === 400 ? err.message : 'Please check the form and try again.' });
        console.error('Error creating post:', err);
        res.status(500).json({ msg: 'Could not create the post. Please try again.' });
    }
};

exports.getMyPosts = async (req, res) => {
    try {
        // STRICT ISOLATION: Always filter by authenticated user ID
        const posts = await BuyingPost.find({ traderId: req.user.id }).sort({ createdAt: -1 }).lean();
        res.json(posts);
    } catch (err) {
        console.error(err); res.status(500).send('Server error');
    }
};

exports.updatePost = async (req, res) => {
    try {
        // IDOR PREVENTION: Check ownership in the query
        const post = await BuyingPost.findOne({ _id: req.params.id, traderId: req.user.id });
        if (!post) return res.status(404).json({ msg: 'Post not found or unauthorized' });

        const fields = { ...pickExtras(req.body), ...buildPostFields(req.body, req.user, 'buy', true) };
        const uploaded = await uploadPostFiles(req.files);

        if (req.body.keepPhotos !== undefined) {
            let keep = [];
            try { keep = JSON.parse(req.body.keepPhotos); } catch { keep = []; }
            keep = Array.isArray(keep) ? keep.filter((url) => post.photos.includes(url)) : [];
            fields.photos = [...keep, ...uploaded.photos];
        } else if (uploaded.photos.length) {
            fields.photos = uploaded.photos;
        }
        if (fields.photos && fields.photos.length > MAX_POST_PHOTOS) {
            return res.status(400).json({ msg: `You can add up to ${MAX_POST_PHOTOS} photos.` });
        }

        post.set(fields);
        await post.save();

        clearCache('/api/posts');
        res.json(post);
    } catch (err) {
        if (badRequest(err)) return res.status(400).json({ msg: err.status === 400 ? err.message : 'Please check the form and try again.' });
        console.error('Error updating post:', err);
        res.status(500).json({ msg: 'Could not save the post. Please try again.' });
    }
};

exports.deletePost = async (req, res) => {
    try {
        // IDOR PREVENTION: Check ownership in the query
        const post = await BuyingPost.findOneAndDelete({ _id: req.params.id, traderId: req.user.id });
        if (!post) {
            return res.status(404).json({ msg: 'Post not found or unauthorized' });
        }
        clearCache('/api/posts');
        res.json({ msg: 'Post removed' });
    } catch (err) {
        console.error(err); res.status(500).send('Server error');
    }
};

exports.getAllPosts = async (req, res) => {
    try {
        const { page, limit, skip } = pageParams(req.query);
        const query = await buildFeedQuery(req.query, {
            nameField: 'fishName', priceField: 'buyingPrice', descField: 'additionalRequirement', ownerField: 'traderId'
        });

        const [posts, total] = await Promise.all([
            BuyingPost.find(query, { phoneNumber: 0 })
                .populate('traderId', 'name district verifiedStatus role profilePicture') // public fields only
                .sort(feedSort(req.query.sort, 'buyingPrice'))
                .skip(skip)
                .limit(limit)
                .lean(),
            BuyingPost.countDocuments(query)
        ]);

        res.json({ posts, pagination: { total, page, pages: Math.ceil(total / limit) } });
    } catch (err) {
        console.error(err); res.status(500).send('Server error');
    }
};

exports.updatePostStatus = async (req, res) => {
    try {
        const { status } = req.body;
        const post = await BuyingPost.findByIdAndUpdate(req.params.id, { status }, { new: true });
        if (!post) return res.status(404).json({ msg: 'Post not found' });
        clearCache('/api/posts');
        res.json(post);
    } catch (err) {
        console.error(err); res.status(500).send('Server error');
    }
};

exports.getPostById = async (req, res) => {
    try {
        const post = await BuyingPost.findById(req.params.id, { phoneNumber: 0 })
            .populate('traderId', 'name district verifiedStatus role profilePicture createdAt')
            .lean();
        if (!post) return res.status(404).json({ msg: 'Post not found' });
        res.json(post);
    } catch (err) {
        if (err.name === 'CastError') return res.status(404).json({ msg: 'Post not found' });
        console.error('Error in getPostById:', err);
        res.status(500).send('Server error');
    }
};

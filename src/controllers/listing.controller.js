const Listing = require('../models/Listing');
const User = require('../models/User'); // for role-based filtering
const { uploadPostFiles, MAX_POST_PHOTOS } = require('../config/cloudinary');
const { clearCache } = require('../middleware/cache');
const FraudService = require('../services/FraudService');
const { buildPostFields } = require('../services/postInput');
const { buildFeedQuery, feedSort, pageParams } = require('../services/feedQuery');

const SELLER_FIELDS = 'name district localDistrict policeStation verifiedStatus role profilePicture';

exports.createListing = async (req, res) => {
    try {
        if (req.user.role === 'admin') {
            return res.status(403).json({ msg: 'Admin cannot list products' });
        }

        const fields = buildPostFields(req.body, req.user, 'sell');
        if (!fields.district) return res.status(400).json({ msg: 'Choose your state and district.' });
        if (!fields.phoneNumber) return res.status(400).json({ msg: 'Add a mobile number.' });

        const { photos, video } = await uploadPostFiles(req.files);

        const fraudResult = await FraudService.detectListingSpam(req.user.id, {
            productName: fields.productName, category: fields.category, description: fields.description || fields.productName
        }, 'Listing');

        const listing = await Listing.create({
            ...fields,
            sellerId: req.user.id,
            photos,
            video,
            status: 'approved', // Live immediately; admin can reject or delete later
            isFlagged: fraudResult.isFlagged,
            fraudReason: fraudResult.reason,
            fraudScore: fraudResult.fraudScore
        });

        clearCache('/api/listings');
        res.status(201).json(listing);
    } catch (err) {
        if (err.status === 400 || err.name === 'ValidationError') {
            return res.status(400).json({ msg: err.status === 400 ? err.message : 'Please check the form and try again.' });
        }
        console.error('Error creating listing:', err);
        res.status(500).json({ msg: 'Could not create the listing. Please try again.' });
    }
};

exports.getListings = async (req, res) => {
    try {
        const { page, limit, skip } = pageParams(req.query);
        const query = await buildFeedQuery(req.query, {
            nameField: 'productName', priceField: 'price', descField: 'description', ownerField: 'sellerId'
        });

        const [listings, total] = await Promise.all([
            Listing.find(query, { phoneNumber: 0 })
                .populate('sellerId', SELLER_FIELDS)
                .sort(feedSort(req.query.sort, 'price'))
                .skip(skip)
                .limit(limit)
                .lean(),
            Listing.countDocuments(query)
        ]);

        res.json({
            listings,
            pagination: { total, page, pages: Math.ceil(total / limit) }
        });
    } catch (err) {
        console.error('Error in getListings:', err);
        res.status(500).send('Server error');
    }
};

exports.getListingById = async (req, res) => {
    try {
        const listing = await Listing.findById(req.params.id, { phoneNumber: 0 }).populate('sellerId', SELLER_FIELDS + ' createdAt').lean();
        if (!listing) return res.status(404).json({ msg: 'Listing not found' });
        res.json(listing);
    } catch (err) {
        if (err.name === 'CastError') return res.status(404).json({ msg: 'Listing not found' });
        console.error('Error in getListingById:', err);
        res.status(500).send('Server error');
    }
};

exports.getHomeSummary = async (req, res) => {
    try {
        const BuyingPost = require('../models/BuyingPost');
        const [fishListings, feedMedicineListings, buyingPosts] = await Promise.all([
            Listing.find({ status: 'approved', category: { $in: ['fish', 'seed'] } }, { phoneNumber: 0 })
                .populate('sellerId', SELLER_FIELDS)
                .sort({ createdAt: -1 })
                .limit(8)
                .lean(),
            Listing.find({ status: 'approved', category: { $in: ['feed', 'medicine'] } }, { phoneNumber: 0 })
                .populate('sellerId', SELLER_FIELDS)
                .sort({ createdAt: -1 })
                .limit(8)
                .lean(),
            BuyingPost.find({ status: 'approved' }, { phoneNumber: 0 })
                .populate('traderId', 'name district verifiedStatus role profilePicture')
                .sort({ createdAt: -1 })
                .limit(8)
                .lean()
        ]);

        res.json({ fishListings, feedMedicineListings, buyingPosts });
    } catch (err) {
        console.error('Error in getHomeSummary:', err);
        res.status(500).send('Server error');
    }
};

exports.updateListingStatus = async (req, res) => {
    try {
        const { status } = req.body;
        const listing = await Listing.findByIdAndUpdate(req.params.id, { status }, { new: true });
        clearCache('/api/listings');
        res.json(listing);
    } catch (err) {
        res.status(500).send('Server error');
    }
};

exports.getMyListings = async (req, res) => {
    try {
        const listings = await Listing.find({ sellerId: req.user.id }).sort({ createdAt: -1 }).lean();
        res.json(listings);
    } catch (err) {
        console.error('Error fetching my listings:', err);
        res.status(500).send('Server error');
    }
};

exports.updateListing = async (req, res) => {
    try {
        if (req.user.role === 'admin') {
            return res.status(403).json({ msg: 'Admin cannot list products' });
        }

        const listing = await Listing.findOne({ _id: req.params.id, sellerId: req.user.id });
        if (!listing) return res.status(404).json({ msg: 'Listing not found or unauthorized' });

        const fields = buildPostFields(req.body, req.user, 'sell', true);
        const uploaded = await uploadPostFiles(req.files);

        // keepPhotos: JSON list of existing photo URLs to keep (in order). New photos are added after them.
        if (req.body.keepPhotos !== undefined) {
            let keep = [];
            try { keep = JSON.parse(req.body.keepPhotos); } catch { keep = []; }
            keep = Array.isArray(keep) ? keep.filter((url) => listing.photos.includes(url)) : [];
            fields.photos = [...keep, ...uploaded.photos];
        } else if (uploaded.photos.length) {
            fields.photos = uploaded.photos;
        }
        if (fields.photos && fields.photos.length > MAX_POST_PHOTOS) {
            return res.status(400).json({ msg: `You can add up to ${MAX_POST_PHOTOS} photos.` });
        }
        if (uploaded.video) fields.video = uploaded.video;
        if (fields.price !== undefined && fields.price !== listing.price) fields.lastPriceUpdate = Date.now();

        listing.set(fields);
        await listing.save();

        clearCache('/api/listings');
        res.json(listing);
    } catch (err) {
        if (err.status === 400 || err.name === 'ValidationError') {
            return res.status(400).json({ msg: err.status === 400 ? err.message : 'Please check the form and try again.' });
        }
        console.error('Error updating listing:', err);
        res.status(500).json({ msg: 'Could not save the listing. Please try again.' });
    }
};

exports.deleteListing = async (req, res) => {
    try {
        const listing = await Listing.findOneAndDelete({ _id: req.params.id, sellerId: req.user.id });

        if (!listing) {
            return res.status(404).json({ msg: 'Listing not found or unauthorized' });
        }

        clearCache('/api/listings');
        res.json({ msg: 'Listing removed' });
    } catch (err) {
        console.error('Error deleting listing:', err);
        res.status(500).send('Server error');
    }
};

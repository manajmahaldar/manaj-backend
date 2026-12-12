const express = require('express');
const router = express.Router();
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const { auth, admin } = require('../middleware/auth.middleware');
const contactClickController = require('../controllers/contactClick.controller');

// Optional auth helper middleware
const optionalAuth = async (req, res, next) => {
    const token = req.header('x-auth-token');
    if (!token) return next();
    try {
        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        const user = await User.findById(decoded.id).select('-password');
        if (user) req.user = user;
    } catch (err) {
        // Ignore token verify error for optional auth tracking
    }
    next();
};

// @route   POST /api/contact-clicks
// @desc    Track a Call Now or WhatsApp button click
// @access  Public / Optional Auth
router.post('/', optionalAuth, contactClickController.trackClick);

// @route   POST /api/contact-clicks/reveal
// @desc    Phone number for a post's Call / WhatsApp buttons (signed-in users only); records the click
router.post('/reveal', auth, contactClickController.revealContact);

// @route   GET /api/contact-clicks/stats
// @desc    Get contact click analytics (Admin only)
// @access  Admin
router.get('/stats', auth, admin, contactClickController.getContactClickStats);

module.exports = router;

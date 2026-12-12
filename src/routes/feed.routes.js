const express = require('express');
const router = express.Router();
const { cache } = require('../middleware/cache');
const { getFeed } = require('../controllers/feed.controller');

// @route   GET api/feed
// @desc    Public browse feed (home + listings pages), lean and cached for 60s
router.get('/', cache(60), getFeed);

module.exports = router;

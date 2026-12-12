const express = require('express');
const router = express.Router();
const { cache } = require('../middleware/cache');
const { getFeed, recordView } = require('../controllers/feed.controller');

// @route   GET api/feed
// @desc    Public browse feed (home + listings pages), lean and cached for 60s
router.get('/', cache(60), getFeed);

// @route   POST api/feed/view { kind: 'sell'|'buy', id }
// @desc    Count one view of a post (the app sends it once per post per visit)
router.post('/view', recordView);

module.exports = router;

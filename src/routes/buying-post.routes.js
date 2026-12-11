const express = require('express');
const router = express.Router();
const { auth, admin, canPost, authorizeRoles } = require('../middleware/auth.middleware');
const { postUpload } = require('../config/cloudinary');
const { createPostRules, updatePostRules } = require('../validators/post.validators');
const { handleValidationErrors } = require('../middleware/validate.middleware');
const { cache } = require('../middleware/cache');
const postController = require('../controllers/buyingPost.controller');

// @route   POST api/posts
// @desc    Create a buying post
router.post('/', auth, canPost, authorizeRoles('user', 'farmer', 'seller', 'trader', 'hatchery', 'admin'), postUpload, createPostRules, handleValidationErrors, postController.createPost);

// @route   GET api/posts/my-posts
// @desc    Get user's own buying posts
router.get('/my-posts', auth, postController.getMyPosts);

// @route   PUT api/posts/:id
// @desc    Update a buying post
router.put('/:id', auth, canPost, authorizeRoles('user', 'farmer', 'seller', 'trader', 'hatchery', 'admin'), postUpload, updatePostRules, handleValidationErrors, postController.updatePost);

// @route   PATCH api/posts/:id
// @desc    Partial update a buying post
router.patch('/:id', auth, canPost, authorizeRoles('user', 'farmer', 'seller', 'trader', 'hatchery', 'admin'), postUpload, updatePostRules, handleValidationErrors, postController.updatePost);

// @route   DELETE api/posts/:id
// @desc    Delete a buying post
router.delete('/:id', auth, authorizeRoles('user', 'farmer', 'seller', 'trader', 'hatchery', 'admin'), postController.deletePost);

// @route   GET api/posts
// @desc    Get all approved posts
router.get('/', cache(3600), postController.getAllPosts);

// @route   GET api/posts/:id
// @desc    Get single post
router.get('/:id', postController.getPostById);

// @route   PUT api/posts/:id/status
// @desc    Update post status (Admin only)
router.put('/:id/status', auth, admin, postController.updatePostStatus);

module.exports = router;

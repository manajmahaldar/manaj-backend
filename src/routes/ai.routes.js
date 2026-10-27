const express = require('express');
const router = express.Router();
const multer = require('multer');
const { handleAIProcess, handleAITranscribe, handleAITts } = require('../controllers/ai.controller');
const { auth } = require('../middleware/auth.middleware');

// Configure Multer for audio file memory storage
const storage = multer.memoryStorage();
const upload = multer({
    storage,
    limits: { fileSize: 25 * 1024 * 1024 } // 25MB max limit
});

// Optional Auth Middleware (attaches req.user if token present)
const optionalAuth = (req, res, next) => {
    const token = req.header('x-auth-token');
    if (!token) return next();
    return auth(req, res, next);
};

// POST /api/ai/process
router.post('/process', optionalAuth, handleAIProcess);

// POST /api/ai/transcribe & POST /api/marketplace-ai/transcribe
router.post('/transcribe', optionalAuth, upload.single('audio'), handleAITranscribe);

// GET /api/ai/tts?text=...&lang=bn  — Server-side TTS for Indian languages
router.get('/tts', handleAITts);

module.exports = router;



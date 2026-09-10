const { processAIRequest, transcribeAudioWithGroq } = require('../services/aiAgentEngine');

/**
 * AI Agent Process Endpoint Controller
 * POST /api/ai/process
 */
exports.handleAIProcess = async (req, res) => {
    try {
        const { message, context, history, language } = req.body;
        const user = req.user || null;

        if (!message && !context) {
            return res.status(400).json({ msg: 'Message or context is required.' });
        }

        const result = await processAIRequest({
            message: message || '',
            context: context || {},
            user,
            language: language || 'en'
        });

        return res.json({
            success: true,
            data: result
        });
    } catch (err) {
        console.error('AI Controller Error:', err);
        return res.status(500).json({ msg: 'AI Processing Server Error', error: err.message });
    }
};

/**
 * Audio Transcription Endpoint Controller
 * POST /api/ai/transcribe & POST /api/marketplace-ai/transcribe
 */
exports.handleAITranscribe = async (req, res) => {
    try {
        if (!req.file || !req.file.buffer || req.file.buffer.length === 0) {
            return res.status(400).json({
                success: false,
                msg: "I couldn't hear that clearly. Please try again."
            });
        }

        const { language } = req.body;
        const originalName = req.file.originalname || 'audio.webm';
        const mimeType = req.file.mimetype || 'audio/webm';

        // Check max 25MB file size
        if (req.file.buffer.length > 25 * 1024 * 1024) {
            return res.status(400).json({
                success: false,
                msg: 'Audio recording file size exceeds maximum limit of 25MB.'
            });
        }

        const result = await transcribeAudioWithGroq({
            fileBuffer: req.file.buffer,
            originalName,
            mimeType,
            language: language || 'auto'
        });

        if (!result.text) {
            return res.status(400).json({
                success: false,
                msg: "I couldn't hear that clearly. Please try again."
            });
        }

        return res.json({
            success: true,
            text: result.text,
            language: result.language || 'auto'
        });

    } catch (err) {
        console.error('[Marketplace STT] Transcription Error:', err.message);
        return res.status(500).json({
            success: false,
            msg: "I couldn't hear that clearly. Please try again.",
            error: process.env.NODE_ENV === 'development' ? err.message : undefined
        });
    }
};


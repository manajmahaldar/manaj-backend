const { processAIRequest } = require('../services/aiAgentEngine');
const axios = require('axios');
const FormData = require('form-data');

// Helper to map incoming language parameter to Python Voice Service language codes ('en', 'bn', 'hi', 'or')
function mapToVoiceServiceLang(lang) {
    if (!lang) return 'en';
    const clean = String(lang).toLowerCase().trim();
    if (clean.startsWith('bn')) return 'bn';
    if (clean.startsWith('hi')) return 'hi';
    if (clean.startsWith('or') || clean.startsWith('od')) return 'or';
    return 'en';
}

// ── In-memory TTS response cache ──────────────────────────────────────────────
const TTS_CACHE = new Map();
const TTS_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour
const TTS_CACHE_MAX = 200;               // max entries

function ttsCache_get(key) {
    const entry = TTS_CACHE.get(key);
    if (!entry) return null;
    if (Date.now() - entry.ts > TTS_CACHE_TTL_MS) { TTS_CACHE.delete(key); return null; }
    return entry;
}

function ttsCache_set(key, audioBuffer, contentType) {
    if (TTS_CACHE.size >= TTS_CACHE_MAX) {
        TTS_CACHE.delete(TTS_CACHE.keys().next().value);
    }
    TTS_CACHE.set(key, { audioBuffer, contentType, ts: Date.now() });
}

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
 * Uses Python Voice Service (Whisper-Tiny for EN, IndicConformer for BN, HI, OR)
 */
exports.handleAITranscribe = async (req, res) => {
    try {
        console.log(`[Marketplace STT Request] fileReceived=${Boolean(req.file)} bytes=${req.file?.buffer?.length || 0} mime=${req.file?.mimetype} name=${req.file?.originalname}`);

        if (!req.file || !req.file.buffer || req.file.buffer.length === 0) {
            console.warn('[Marketplace STT] Empty or missing audio buffer');
            return res.status(400).json({
                success: false,
                msg: "Audio recording was empty or missing. Please try again."
            });
        }

        const { language, langCode } = req.body;
        const targetLang = mapToVoiceServiceLang(language || langCode || 'en');

        if (req.file.buffer.length > 25 * 1024 * 1024) {
            return res.status(400).json({
                success: false,
                msg: 'Audio recording file size exceeds maximum limit of 25MB.'
            });
        }

        const voiceServiceUrl = process.env.PYTHON_VOICE_SERVICE_URL || 'http://127.0.0.1:8000';
        const magicHex = req.file.buffer ? req.file.buffer.subarray(0, 16).toString('hex') : 'none';
        console.log(`[Marketplace STT DIAGNOSTIC] targetLang='${targetLang}' origName='${req.file.originalname}' mime='${req.file.mimetype}' size=${req.file.size || req.file.buffer?.length} magicHex=${magicHex}`);

        const form = new FormData();
        form.append('language', targetLang);
        form.append('audio', req.file.buffer, {
            filename: req.file.originalname || 'speech.m4a',
            contentType: req.file.mimetype || 'audio/x-m4a'
        });

        const response = await axios.post(`${voiceServiceUrl}/api/v1/stt/transcribe`, form, {
            headers: {
                ...form.getHeaders()
            },
            timeout: 120000 // Allow up to 120s for neural speech model (Whisper/IndicConformer) CPU inference
        });

        if (response.data && response.data.success && response.data.text?.trim()) {
            console.log(`[Marketplace STT] Python Voice Service transcription: "${response.data.text.trim()}" (provider=${response.data.provider})`);
            return res.json({
                success: true,
                text: response.data.text.trim(),
                language: response.data.language || targetLang,
                provider: response.data.provider
            });
        } else {
            console.warn('[Marketplace STT] Python Voice Service returned no text or failure:', response.data);
            return res.status(400).json({
                success: false,
                msg: "I couldn't hear any speech in that recording. Please speak clearly and try again."
            });
        }

    } catch (err) {
        const errorDetail = err.response?.data?.error?.message
            || (typeof err.response?.data?.detail === 'string' ? err.response?.data?.detail : JSON.stringify(err.response?.data?.detail))
            || err.response?.data?.msg
            || err.message;
        const statusCode = err.response?.status || 500;
        console.error(`[Marketplace STT Error HTTP ${statusCode}]:`, JSON.stringify(err.response?.data || err.message));
        return res.status(statusCode).json({
            success: false,
            msg: errorDetail,
            error: err.response?.data || err.message
        });
    }
};

/**
 * Text-to-Speech Endpoint Controller
 * GET /api/ai/tts?text=...&lang=bn
 * Uses Python Voice Service (Edge-TTS for EN, BN, HI; MMS-TTS-ONNX for OR)
 */
exports.handleAITts = async (req, res) => {
    try {
        const { text, lang = 'en' } = req.query;

        if (!text || !text.trim()) {
            return res.status(400).json({ success: false, msg: 'Text is required.' });
        }

        const targetLang = mapToVoiceServiceLang(lang);
        const cleanText = text.trim().replace(/\*\*(.+?)\*\*/g, '$1').replace(/\*(.+?)\*/g, '$1').replace(/[📋✅📸📝📦💰📍🎤🤖✨🔍📚🛒🐟✏️]/gu, '').trim();

        if (!cleanText) {
            return res.status(400).json({ success: false, msg: 'No text to synthesize.' });
        }

        const cacheKey = `${targetLang}:${cleanText}`;

        // ── Cache hit ────────────────────────────────────────────────────────
        const cached = ttsCache_get(cacheKey);
        if (cached) {
            console.log(`[TTS Cache] hit lang=${targetLang} bytes=${cached.audioBuffer.length}`);
            res.set({
                'Content-Type': cached.contentType,
                'Content-Length': cached.audioBuffer.length,
                'Cache-Control': 'public, max-age=3600',
                'X-TTS-Engine': 'Cache',
                'X-TTS-Language': targetLang,
            });
            return res.send(cached.audioBuffer);
        }

        const voiceServiceUrl = process.env.PYTHON_VOICE_SERVICE_URL || 'http://127.0.0.1:8000';
        console.log(`[Marketplace TTS] Requesting TTS synthesis from Python Voice Service at ${voiceServiceUrl} (lang=${targetLang})`);

        const response = await axios.post(
            `${voiceServiceUrl}/api/v1/tts/synthesize`,
            {
                text: cleanText,
                language: targetLang
            },
            {
                responseType: 'arraybuffer',
                timeout: 30000
            }
        );

        const mediaType = response.headers['content-type'] || (targetLang === 'or' ? 'audio/wav' : 'audio/mpeg');
        const audioBuffer = Buffer.from(response.data);

        ttsCache_set(cacheKey, audioBuffer, mediaType);

        res.set({
            'Content-Type': mediaType,
            'Content-Length': audioBuffer.length,
            'Cache-Control': 'public, max-age=3600',
            'X-TTS-Provider': response.headers['x-tts-provider'] || 'Python-Voice-Service',
            'X-TTS-Language': targetLang,
        });
        return res.send(audioBuffer);

    } catch (err) {
        console.error('[Marketplace TTS] Python Voice Service TTS Error:', err.response?.data ? String(err.response.data) : err.message);
        return res.status(500).json({
            success: false,
            msg: 'TTS synthesis error via Python Voice Service.',
            error: err.message
        });
    }
};




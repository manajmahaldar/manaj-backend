const axios = require('axios');

/**
 * Sarvam AI Text-to-Speech Service
 * Endpoint: POST https://api.sarvam.ai/text-to-speech
 * Model: bulbul:v3
 * Speaker: roopa
 * Supported Languages: en-IN, bn-IN, hi-IN, od-IN (Odia)
 */
async function synthesizeSpeechWithSarvam({ text, language }) {
    const apiKey = process.env.SARVAM_API_KEY;
    if (!apiKey) {
        throw new Error('SARVAM_API_KEY is missing from environment variables.');
    }

    if (!text || !text.trim()) {
        throw new Error('Text to synthesize is empty.');
    }

    // ── Clean formatted Markdown & Emojis before TTS ──────────────────────────
    const cleanText = text
        .trim()
        .replace(/\*\*(.+?)\*\*/g, '$1')
        .replace(/\*(.+?)\*/g, '$1')
        .replace(/[📋✅📸📝📦💰📍🎤🤖✨🔍📚🛒🐟✏️🎉⚠️👋]/gu, '')
        .trim();

    if (!cleanText) {
        throw new Error('No readable text after cleanup.');
    }

    // ── Language Mapping ───────────────────────────────────────────────────
    const SARVAM_TTS_LANG_MAP = {
        'en': 'en-IN',
        'bn': 'bn-IN',
        'hi': 'hi-IN',
        'or': 'od-IN',
        'od': 'od-IN',
        'en-IN': 'en-IN',
        'bn-IN': 'bn-IN',
        'hi-IN': 'hi-IN',
        'or-IN': 'od-IN',
        'od-IN': 'od-IN',
    };

    const targetLangCode = SARVAM_TTS_LANG_MAP[(language || 'en').toLowerCase()] || 'en-IN';

    // Split text into chunks of <=500 chars if text is long
    const MAX_LEN = 480;
    const textChunks = [];
    let remaining = cleanText;

    while (remaining.length > 0) {
        if (remaining.length <= MAX_LEN) {
            textChunks.push(remaining);
            break;
        }
        let splitIdx = remaining.lastIndexOf(' ', MAX_LEN);
        if (splitIdx < 100) splitIdx = MAX_LEN;
        textChunks.push(remaining.substring(0, splitIdx));
        remaining = remaining.substring(splitIdx).trim();
    }

    const audioBuffers = [];
    const startTime = Date.now();

    for (const chunk of textChunks) {
        try {
            const response = await axios.post(
                'https://api.sarvam.ai/text-to-speech',
                {
                    inputs: [chunk],
                    target_language_code: targetLangCode,
                    speaker: 'roopa',
                    model: 'bulbul:v3',
                    pitch: 0,
                    pace: 1.0,
                    loudness: 1.5,
                    speech_sample_rate: 22050,
                    enable_preprocessing: true,
                },
                {
                    headers: {
                        'api-subscription-key': apiKey,
                        'Content-Type': 'application/json',
                    },
                    timeout: 15000,
                }
            );

            const base64Audio = response.data?.audios?.[0];
            if (base64Audio) {
                audioBuffers.push(Buffer.from(base64Audio, 'base64'));
            }
        } catch (err) {
            const status = err.response?.status;
            const errMsg = err.response?.data?.error?.message || err.message;
            console.error(`[Sarvam TTS Chunk Error] lang=${targetLangCode} httpStatus=${status} err=${errMsg}`);
            // Retry once after a short delay if rate-limited (429)
            if (status === 429) {
                try {
                    await new Promise((r) => setTimeout(r, 1200));
                    const retry = await axios.post(
                        'https://api.sarvam.ai/text-to-speech',
                        { inputs: [chunk], target_language_code: targetLangCode, speaker: 'roopa', model: 'bulbul:v3', pitch: 0, pace: 1.0, loudness: 1.5, speech_sample_rate: 22050, enable_preprocessing: true },
                        { headers: { 'api-subscription-key': apiKey, 'Content-Type': 'application/json' }, timeout: 15000 }
                    );
                    const retryAudio = retry.data?.audios?.[0];
                    if (retryAudio) {
                        audioBuffers.push(Buffer.from(retryAudio, 'base64'));
                        console.log(`[Sarvam TTS Retry] success after 429 lang=${targetLangCode}`);
                    }
                } catch (retryErr) {
                    console.error(`[Sarvam TTS Retry] failed lang=${targetLangCode} err=${retryErr.message}`);
                }
            }
        }
    }

    const totalDuration = Date.now() - startTime;

    if (audioBuffers.length === 0) {
        throw new Error(`Sarvam TTS failed to generate audio for language ${targetLangCode}`);
    }

    const combinedAudio = Buffer.concat(audioBuffers);
    console.log(`[Sarvam TTS Success] durationMs=${totalDuration} lang=${targetLangCode} bytes=${combinedAudio.length}`);

    return {
        audioBuffer: combinedAudio,
        // Sarvam bulbul:v3 returns WAV (PCM) audio — use audio/wav so ExoPlayer decodes correctly
        contentType: 'audio/wav',
        language: targetLangCode,
    };
}

module.exports = { synthesizeSpeechWithSarvam };

const axios = require('axios');
const FormData = require('form-data');

/**
 * Sarvam AI Speech-to-Text Service
 * Endpoint: POST https://api.sarvam.ai/speech-to-text
 * Model: saarika:v2.5
 * Supported Languages: en-IN, bn-IN, hi-IN, od-IN (Odia)
 */
async function transcribeAudioWithSarvam({ fileBuffer, originalName, mimeType, language, langCode }) {
    const startTime = Date.now();
    const apiKey = process.env.SARVAM_API_KEY;
    if (!apiKey) {
        throw new Error('SARVAM_API_KEY is missing from environment variables.');
    }

    if (!fileBuffer || fileBuffer.length === 0) {
        throw new Error('Audio payload is empty.');
    }

    // ── Language Mapping ───────────────────────────────────────────────────
    // Sarvam STT requires BCP-47 locale codes. Note: Odia is 'od-IN' in Sarvam.
    const SARVAM_STT_LANG_MAP = {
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

    let targetLangCode = 'en-IN';
    if (langCode && SARVAM_STT_LANG_MAP[langCode]) {
        targetLangCode = SARVAM_STT_LANG_MAP[langCode];
    } else if (language && SARVAM_STT_LANG_MAP[language.toLowerCase()]) {
        targetLangCode = SARVAM_STT_LANG_MAP[language.toLowerCase()];
    }

    const filename = originalName || 'speech.m4a';
    let type = mimeType || 'audio/x-m4a';
    if (type === 'audio/m4a') {
        type = 'audio/x-m4a';
    }

    const form = new FormData();
    form.append('model', 'saarika:v2.5');
    form.append('language_code', targetLangCode);
    form.append('file', fileBuffer, {
        filename,
        contentType: type,
    });

    console.log(`[Sarvam STT Request] bytes=${fileBuffer.length} filename=${filename} mime=${type} targetLangCode=${targetLangCode}`);

    try {
        const response = await axios.post('https://api.sarvam.ai/speech-to-text', form, {
            headers: {
                'api-subscription-key': apiKey,
                ...form.getHeaders(),
            },
            timeout: 20000, // 20s timeout
        });

        const durationMs = Date.now() - startTime;
        const transcriptText = response.data?.transcript || '';

        console.log(`[Sarvam STT Success] durationMs=${durationMs} lang=${targetLangCode} chars=${transcriptText.length} text="${transcriptText}"`);

        return {
            success: true,
            text: transcriptText.trim(),
            language: targetLangCode,
        };
    } catch (err) {
        const durationMs = Date.now() - startTime;
        const status = err.response?.status;
        const errorData = JSON.stringify(err.response?.data || {});
        const errMsg = err.response?.data?.error?.message || err.message;
        console.error(`[Sarvam STT Error] durationMs=${durationMs} status=${status} data=${errorData} msg=${errMsg}`);
        throw new Error(`Sarvam STT transcription failed [HTTP ${status}]: ${errMsg}`);
    }
}

module.exports = { transcribeAudioWithSarvam };

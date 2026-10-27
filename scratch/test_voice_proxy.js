const axios = require('axios');
const FormData = require('form-data');
const fs = require('fs');

async function testVoiceIntegration() {
  try {
    console.log('--- 1. Testing Python Voice Service Direct Health Check ---');
    const health = await axios.get('http://127.0.0.1:8000/health');
    console.log('Health check:', health.data);

    console.log('\n--- 2. Testing Node Backend /api/ai/tts (Edge-TTS via Python Service) ---');
    const ttsRes = await axios.get('http://localhost:5000/api/ai/tts?text=Hello%20MatsyaLink&lang=en', { responseType: 'arraybuffer' });
    console.log('TTS Response status:', ttsRes.status, 'Content-Type:', ttsRes.headers['content-type'], 'Buffer length:', ttsRes.data.byteLength);

    console.log('\n--- Voice Integration Test Completed Successfully ---');
  } catch (err) {
    console.error('Test error:', err.response?.data ? String(err.response.data) : err.message);
  }
}

testVoiceIntegration();

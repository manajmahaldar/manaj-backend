const { WebSocketServer, WebSocket } = require('ws');

/**
 * Initializes Gemini 2.5 Live Bidirectional Realtime WebSocket Proxy
 * Route: /ws/gemini-live
 */
function initGeminiLiveWS(server) {
    const wss = new WebSocketServer({ server, path: '/ws/gemini-live' });

    wss.on('connection', (clientWs, req) => {
        console.log('[Gemini Live WS] Client connected');
        const apiKey = process.env.GEMINI_API_KEY;

        let geminiWs = null;

        if (apiKey) {
            const geminiLiveUrl = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContent?key=${apiKey}`;
            try {
                geminiWs = new WebSocket(geminiLiveUrl);

                geminiWs.on('open', () => {
                    console.log('[Gemini Live WS] Connected to Gemini 2.5 Live API');
                });

                geminiWs.on('message', (data) => {
                    if (clientWs.readyState === WebSocket.OPEN) {
                        try {
                            const parsed = JSON.parse(data.toString());
                            clientWs.send(JSON.stringify(parsed));
                        } catch (e) {
                            clientWs.send(data);
                        }
                    }
                });

                geminiWs.on('error', (err) => {
                    console.error('[Gemini Live WS] Gemini WebSocket error:', err.message);
                });

                geminiWs.on('close', () => {
                    console.log('[Gemini Live WS] Gemini WebSocket closed');
                });
            } catch (err) {
                console.error('[Gemini Live WS] Failed to initiate connection to Gemini:', err.message);
            }
        } else {
            console.warn('[Gemini Live WS] GEMINI_API_KEY not configured. Running in mock/local echo mode.');
        }

        clientWs.on('message', (message) => {
            try {
                const msgStr = message.toString();
                if (geminiWs && geminiWs.readyState === WebSocket.OPEN) {
                    geminiWs.send(msgStr);
                } else {
                    // Fallback / local handling if geminiWs is not active
                    const data = JSON.parse(msgStr);
                    if (data.setup) {
                        clientWs.send(JSON.stringify({ status: 'setup_ack', model: data.setup.model }));
                    }
                }
            } catch (err) {
                console.error('[Gemini Live WS] Message forwarding error:', err.message);
            }
        });

        clientWs.on('close', () => {
            console.log('[Gemini Live WS] Client disconnected');
            if (geminiWs && geminiWs.readyState === WebSocket.OPEN) {
                geminiWs.close();
            }
        });

        clientWs.on('error', (err) => {
            console.error('[Gemini Live WS] Client WS error:', err.message);
        });
    });

    return wss;
}

module.exports = { initGeminiLiveWS };

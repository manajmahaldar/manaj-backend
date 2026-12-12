const { client, isConnected } = require('../config/redisClient');

/**
 * Short server-side cache for public GET responses, keyed by URL.
 * Uses Redis when it is connected, otherwise a small in-memory store,
 * so it also works on a single server without Redis. Entries are cleared
 * as soon as a post is created, edited or deleted (see clearCache).
 * Browsers are told to revalidate, so people always see fresh data.
 */
const MAX_MEMORY_ENTRIES = 500;
const memory = new Map(); // key -> { expires, body }

const memoryGet = (key) => {
    const hit = memory.get(key);
    if (!hit) return null;
    if (hit.expires < Date.now()) { memory.delete(key); return null; }
    return hit.body;
};
const memorySet = (key, ttl, body) => {
    if (memory.size >= MAX_MEMORY_ENTRIES) memory.delete(memory.keys().next().value);
    memory.set(key, { expires: Date.now() + ttl * 1000, body });
};

const cache = (ttl = 60) => async (req, res, next) => {
    if (req.method !== 'GET') return next();
    // Never share responses that depend on who is asking
    if (req.header('x-auth-token') && !req.user) return next();

    const key = `cache:${req.originalUrl}`;
    const useRedis = isConnected();
    try {
        const cached = useRedis ? await client.get(key) : memoryGet(key);
        res.set('Cache-Control', 'no-cache');
        if (cached) {
            res.set('X-Cache', 'HIT');
            return res.type('application/json').send(cached);
        }
        const originalJson = res.json.bind(res);
        res.json = (body) => {
            if (res.statusCode === 200) {
                const text = JSON.stringify(body);
                if (useRedis) client.setEx(key, ttl, text).catch(() => {});
                else memorySet(key, ttl, text);
            }
            return originalJson(body);
        };
        next();
    } catch (err) {
        console.error('Cache error: ', err);
        next();
    }
};

// Listings and buying posts both feed the browse endpoint
const RELATED = { '/api/listings': ['/api/feed'], '/api/posts': ['/api/feed'] };

/**
 * Clear cached responses whose URL starts with prefix.
 * Examples: clearCache('/api/listings'), clearCache('/api/posts')
 */
const clearCache = async (prefix) => {
    const prefixes = [prefix, ...(RELATED[prefix] || [])];
    for (const key of [...memory.keys()]) {
        if (prefixes.some((p) => key.startsWith(`cache:${p}`))) memory.delete(key);
    }
    if (!isConnected()) return;
    try {
        for (const p of prefixes) {
            const keys = await client.keys(`cache:${p}*`);
            if (keys.length > 0) await client.del(keys);
        }
    } catch (err) {
        console.error('Redis clear cache error: ', err);
    }
};

module.exports = { cache, clearCache };

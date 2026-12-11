/**
 * OTP service
 * -----------
 * One place for sending and checking phone OTPs, so a real SMS provider
 * (MSG91, 2Factor, Twilio, ...) can be plugged into `deliver()` later.
 *
 * Until a provider is configured:
 *   - development: the code is always DEV_OTP_CODE (default "1234") and nothing is sent
 *   - production:  OTP login is disabled (isAvailable() === false → callers return 503)
 *
 * Codes are stored hashed, expire after OTP_TTL_SECONDS and allow MAX_VERIFY_ATTEMPTS
 * wrong guesses before the code is thrown away. Uses Redis when connected, else memory.
 */
const crypto = require('crypto');
const { client: redisClient, isConnected } = require('../config/redisClient');
const logger = require('../utils/logger');

const OTP_TTL_SECONDS     = 5 * 60;
const MAX_VERIFY_ATTEMPTS = 5;

const isProduction    = () => process.env.NODE_ENV === 'production';
const providerReady   = () => false; // set to true once an SMS provider is wired into deliver()
const isAvailable     = () => providerReady() || !isProduction();
const devCode         = () => process.env.DEV_OTP_CODE || '1234';
const OTP_LENGTH      = 4; // length of codes from the SMS provider (keep in step with sendOtp)
const otpLength       = () => (providerReady() ? OTP_LENGTH : devCode().length);

const hash = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');
const key  = (phone) => `otp:${phone}`;

// ── Storage (Redis when available, otherwise in-process memory) ──────────────
const memory = new Map();

const save = async (phone, record) => {
    if (isConnected()) {
        const ttl = Math.max(1, Math.ceil((record.expiresAt - Date.now()) / 1000));
        await redisClient.setEx(key(phone), ttl, JSON.stringify(record));
        return;
    }
    memory.set(key(phone), record);
};

const load = async (phone) => {
    if (isConnected()) {
        const raw = await redisClient.get(key(phone));
        return raw ? JSON.parse(raw) : null;
    }
    const record = memory.get(key(phone));
    if (record && record.expiresAt < Date.now()) {
        memory.delete(key(phone));
        return null;
    }
    return record || null;
};

const remove = async (phone) => {
    if (isConnected()) {
        await redisClient.del(key(phone));
        return;
    }
    memory.delete(key(phone));
};

// ── Delivery ──────────────────────────────────────────────────────────────────
const deliver = async (phone, code) => {
    if (!providerReady()) {
        logger.info(`[DEV OTP] OTP for ${phone.slice(0, 2)}******${phone.slice(-2)} is the dev code`);
        return;
    }
    // TODO: call the SMS provider here with `phone` and `code`.
};

/**
 * Create a code for `phone` and send it.
 * @returns {Promise<void>}
 */
const sendOtp = async (phone) => {
    const code = providerReady()
        ? String(crypto.randomInt(1000, 10000))
        : devCode();

    await save(phone, {
        codeHash:  hash(code),
        attempts:  0,
        expiresAt: Date.now() + OTP_TTL_SECONDS * 1000
    });
    await deliver(phone, code);
};

/**
 * Check `code` for `phone`. A correct code can be used once.
 * @returns {Promise<{ ok: boolean, reason?: 'expired' | 'invalid' | 'too_many_attempts' }>}
 */
const verifyOtp = async (phone, code) => {
    const record = await load(phone);
    if (!record) return { ok: false, reason: 'expired' };

    if (record.codeHash === hash(code)) {
        await remove(phone);
        return { ok: true };
    }

    record.attempts += 1;
    if (record.attempts >= MAX_VERIFY_ATTEMPTS) {
        await remove(phone);
        return { ok: false, reason: 'too_many_attempts' };
    }
    await save(phone, record);
    return { ok: false, reason: 'invalid' };
};

module.exports = { isAvailable, otpLength, sendOtp, verifyOtp };

const mongoose = require('mongoose');
const bcrypt   = require('bcryptjs');

const refreshTokenSchema = new mongoose.Schema({
    token:     { type: String, required: true }, // stored as SHA-256 hash
    createdAt: { type: Date, default: Date.now }
}, { _id: false });

const userSchema = new mongoose.Schema({
    // Phone-OTP users add their name in the onboarding step after login
    name:     { type: String, required: function () { return !this.phone; }, trim: true, default: '' },
    email:    { type: String, unique: true, sparse: true, lowercase: true, trim: true },
    googleId: { type: String, unique: true, sparse: true },
    phone:    { type: String, unique: true, sparse: true, trim: true },
    password: {
        type: String,
        // Not needed for Google or phone-OTP accounts
        required: function () { return !this.googleId && !this.phone; },
        select: false   // never returned in queries unless explicitly requested
    },
    district: { type: String, required: function () { return !this.googleId && !this.phone; }, default: '' }, // state
    localDistrict: { type: String, default: '' }, // district
    // Optional GPS position from onboarding, GeoJSON [lng, lat]
    location: {
        type: new mongoose.Schema({
            type:        { type: String, enum: ['Point'], required: true },
            coordinates: { type: [Number], required: true }
        }, { _id: false }),
        default: undefined
    },
    policeStation: { type: String, default: '' },
    role: {
        type: String,
        // 'user' = one account that can both buy and sell (phone OTP sign-ups)
        enum: ['user', 'farmer', 'seller', 'trader', 'hatchery', 'admin', 'delivery_partner'],
        default: 'farmer'
    },

    // --- Verification ---
    verifiedStatus:             { type: Boolean, default: false },
    isVerified:                 { type: Boolean, default: false },
    accountStatus:              { type: String, enum: ['active', 'suspended', 'pending'], default: 'pending' },
    aadhaarCard:                { type: String, default: '' },
    verificationVideo:          { type: String, default: '' },
    verificationRejectedReason: { type: String, default: '' },
    profilePicture:             { type: String, default: '' },

    // --- Verification Audit Trail ---
    verifiedBy:                 { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    verifiedAt:                 { type: Date, default: null },
    verificationHistory: [{
        status:    { type: String, enum: ['pending', 'verified', 'rejected', 'suspended'], required: true },
        changedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        changedAt: { type: Date, default: Date.now },
        reason:    { type: String, default: '' }
    }],

    // --- Password reset ---
    resetPasswordToken:   { type: String, select: false },
    resetPasswordExpires: { type: Date,   select: false },

    // --- Security / account lockout ---
    failedLoginAttempts: { type: Number,  default: 0 },
    lockUntil:           { type: Date,    default: null },
    lastLogin:           { type: Date },
    passwordChangedAt:   { type: Date },

    // --- Refresh tokens (hashed, rotate on use) ---
    refreshTokens: { type: [refreshTokenSchema], default: [] },

    // --- Fraud Detection ---
    trustScore:     { type: Number, default: 100 },
    isFlagged:      { type: Boolean, default: false },
    fraudReason:    { type: String, default: '' },
    registrationIp: { type: String, default: '' },
    lastLoginIp:    { type: String, default: '' },

    createdAt: { type: Date, default: Date.now }
});

// ── Indexes ──────────────────────────────────────────────────────────────────
// phone, email, googleId are already indexed via unique:true in schema
userSchema.index({ accountStatus: 1 });
userSchema.index({ role: 1 });
// Compound indexes for admin filtering & sorting
userSchema.index({ district: 1, localDistrict: 1, policeStation: 1 }); // location cascade
userSchema.index({ createdAt: -1 }); // date sorting
userSchema.index({ verifiedStatus: 1, accountStatus: 1 }); // verification filtering
userSchema.index({ name: 'text', phone: 'text' }); // text search
userSchema.index({ location: '2dsphere' }); // nearby search (only users with a location are indexed)

// ── Virtual: isLocked ─────────────────────────────────────────────────────────
userSchema.virtual('isLocked').get(function () {
    return !!(this.lockUntil && this.lockUntil > Date.now());
});

// ── Instance: has the user finished onboarding (name, state, district)? ──────
userSchema.methods.isProfileComplete = function () {
    return Boolean(this.name && this.name.trim() && this.district && this.localDistrict);
};

// ── toJSON: strip sensitive fields ────────────────────────────────────────────
userSchema.set('toJSON', {
    transform: function (_doc, ret) {
        delete ret.password;
        delete ret.resetPasswordToken;
        delete ret.resetPasswordExpires;
        delete ret.refreshTokens;
        delete ret.failedLoginAttempts;
        delete ret.lockUntil;
        return ret;
    }
});

// ── Pre-save: hash password (cost 12) ─────────────────────────────────────────
userSchema.pre('save', async function () {
    if (!this.password || !this.isModified('password')) return;
    this.password = await bcrypt.hash(this.password, 12);
    // Invalidate all refresh tokens whenever password changes
    if (!this.isNew) {
        this.refreshTokens     = [];
        this.passwordChangedAt = new Date();
    }
});

// ── Instance: compare password ────────────────────────────────────────────────
userSchema.methods.comparePassword = async function (candidatePassword) {
    if (!this.password) return false;
    return bcrypt.compare(candidatePassword, this.password);
};

// ── Instance: handle failed login attempt ─────────────────────────────────────
const MAX_ATTEMPTS = 1000;
const LOCK_TIME    = 1 * 1000; // 1 second (effectively removed)

userSchema.methods.incFailedAttempts = async function () {
    // If a previous lock has expired, restart the counter
    if (this.lockUntil && this.lockUntil < Date.now()) {
        return this.updateOne({
            $set:   { failedLoginAttempts: 1, lockUntil: null }
        });
    }

    const updates = { $inc: { failedLoginAttempts: 1 } };

    // Lock account on reaching MAX_ATTEMPTS
    if (this.failedLoginAttempts + 1 >= MAX_ATTEMPTS && !this.isLocked) {
        updates.$set = { lockUntil: new Date(Date.now() + LOCK_TIME) };
    }

    return this.updateOne(updates);
};

// ── Instance: reset failed attempts on successful login ───────────────────────
userSchema.methods.resetFailedAttempts = async function () {
    return this.updateOne({
        $set: { failedLoginAttempts: 0, lockUntil: null, lastLogin: new Date() }
    });
};

module.exports = mongoose.model('User', userSchema);

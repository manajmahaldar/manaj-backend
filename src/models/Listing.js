const mongoose = require('mongoose');
const { CATEGORIES, UNITS } = require('../utils/listingFields');

const pointSchema = new mongoose.Schema({
    type:        { type: String, enum: ['Point'], required: true },
    coordinates: { type: [Number], required: true } // [lng, lat]
}, { _id: false });

const listingSchema = new mongoose.Schema({
    sellerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },

    // What is being sold
    category:    { type: String, enum: CATEGORIES, required: true },
    subCategory: { type: String, default: '', trim: true },   // e.g. rohu, katla, fingerling
    productName: { type: String, required: true, trim: true },
    description: { type: String, default: '', trim: true },

    // Price per priceUnit, quantity available in quantityUnit
    price:        { type: Number, required: true, min: 0 },
    priceUnit:    { type: String, enum: UNITS, default: 'kg' },
    quantity:     { type: Number, min: 0, default: null },
    quantityUnit: { type: String, enum: UNITS, default: 'kg' },
    mrp:          { type: Number, min: 0, default: null },     // optional "was" price
    stock:        { type: Number, default: 0 },
    lastPriceUpdate: { type: Date, default: Date.now },

    // Bulk details
    size:          { type: String, default: '', trim: true },   // e.g. "2–3 inch", "500 g each"
    minOrder:      { type: Number, min: 0, default: null },      // smallest order, in quantityUnit
    availableFrom: { type: Date, default: null },

    // Where (defaults to the seller's profile)
    district:      { type: String, required: true },  // state
    localDistrict: { type: String, default: '' },     // district
    policeStation: { type: String, default: '' },
    village:       { type: String, default: '', trim: true },  // village / area
    location:      { type: pointSchema, default: undefined },

    photos:      [{ type: String }],  // Cloudinary URLs, first = cover
    video:       { type: String, default: '' },
    phoneNumber: { type: String, required: true },

    status: {
        type: String,
        enum: ['pending', 'approved', 'rejected'],
        default: 'pending'
    },

    // Original values the category migration could not convert
    legacy: { type: mongoose.Schema.Types.Mixed, default: undefined },

    // How the post is doing, shown to its owner on "My posts"
    views:       { type: Number, default: 0 },
    contactTaps: { type: Number, default: 0 },

    // --- Fraud Detection ---
    isFlagged:   { type: Boolean, default: false },
    fraudReason: { type: String, default: '' },
    fraudScore:  { type: Number, default: 0 },
    rejectionReason: { type: String, default: '' },

    createdAt: { type: Date, default: Date.now }
});

// Indexes for the main feed, filters and owner views
listingSchema.index({ status: 1, category: 1, createdAt: -1 });
listingSchema.index({ status: 1, district: 1, category: 1, createdAt: -1 });
listingSchema.index({ status: 1, category: 1, price: 1 });
listingSchema.index({ sellerId: 1, createdAt: -1 });
listingSchema.index({ createdAt: -1 });
listingSchema.index({ location: '2dsphere' });
listingSchema.index({ productName: 'text', description: 'text', district: 'text' });

module.exports = mongoose.model('Listing', listingSchema);

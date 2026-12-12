const mongoose = require('mongoose');

const contactClickSchema = new mongoose.Schema({
    userId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        required: false
    },
    type: {
        type: String,
        enum: ['call', 'whatsapp'],
        required: true
    },
    postId:   { type: mongoose.Schema.Types.ObjectId, default: null },
    postKind: { type: String, enum: ['sell', 'buy', null], default: null },
    targetPhone: {
        type: String,
        default: ''
    },
    createdAt: {
        type: Date,
        default: Date.now
    }
}, { timestamps: true });

contactClickSchema.index({ type: 1, createdAt: -1 });
contactClickSchema.index({ userId: 1 });

module.exports = mongoose.model('ContactClick', contactClickSchema);

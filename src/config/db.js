const mongoose = require('mongoose');
const User = require('../models/User');

// Seeds an admin only when ADMIN_EMAIL and ADMIN_PASSWORD are set in env.
// Never overwrites an existing account and never creates test users.
const seedAdminIfNeeded = async () => {
    const adminEmail = process.env.ADMIN_EMAIL;
    const adminPassword = process.env.ADMIN_PASSWORD;
    if (!adminEmail || !adminPassword) return;

    try {
        const email = adminEmail.toLowerCase().trim();
        if (await User.exists({ email })) return;

        await User.create({
            name: 'Super Admin',
            email,
            password: adminPassword,
            role: 'admin',
            district: 'System Admin',
            accountStatus: 'active',
            verifiedStatus: true,
            isVerified: true
        });
        console.log('Admin user created from ADMIN_EMAIL.');
    } catch (err) {
        console.error('Error seeding admin on startup:', err.message);
    }
};

const connectDB = async () => {
    try {
        const conn = await mongoose.connect(process.env.MONGODB_URI || 'mongodb://localhost:27017/fish-marketplace', { 
            family: 4,
            maxPoolSize: 100, // Enterprise scale connection pooling
            minPoolSize: 10,  // Keep some connections alive
            serverSelectionTimeoutMS: 5000,
            socketTimeoutMS: 45000 // Close idle sockets after 45s
        });
        console.log(`Connected to MongoDB: ${conn.connection.host}`);
        await seedAdminIfNeeded();
        // One-time data fix (units that don't fit the category); never blocks start-up
        require('../migrations/fixUnits').runOnce(conn.connection.db)
            .catch((e) => console.error(`[migration] fix-units failed: ${e.message}`));
    } catch (err) {
        console.error(`Error connecting to MongoDB: ${err.message}`);
        process.exit(1);
    }
};

module.exports = connectDB;

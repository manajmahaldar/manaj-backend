// Creates the admin account, or resets its password, from ADMIN_EMAIL and ADMIN_PASSWORD in .env.
// Usage: node create_admin.js
require('dotenv').config();
const mongoose = require('mongoose');
const User = require('./src/models/User');

const seedAdmin = async () => {
    const email = process.env.ADMIN_EMAIL && process.env.ADMIN_EMAIL.toLowerCase().trim();
    const password = process.env.ADMIN_PASSWORD;
    if (!email || !password) {
        console.error('Set ADMIN_EMAIL and ADMIN_PASSWORD in .env first.');
        process.exit(1);
    }
    if (!process.env.MONGODB_URI) {
        console.error('Set MONGODB_URI in .env first.');
        process.exit(1);
    }

    try {
        await mongoose.connect(process.env.MONGODB_URI);
        console.log('Connected to MongoDB.');

        let admin = await User.findOne({ email });
        if (admin) {
            admin.password = password;
            await admin.save();
            console.log('Admin password updated.');
        } else {
            admin = new User({
                name: 'Super Admin',
                email,
                password,
                role: 'admin',
                district: 'System Admin',
                accountStatus: 'active',
                verifiedStatus: true,
                isVerified: true
            });
            await admin.save();
            console.log('Admin created.');
        }
        await mongoose.connection.close();
    } catch (error) {
        console.error('Error seeding admin:', error.message);
        process.exit(1);
    }
};

seedAdmin();

const cloudinary = require('cloudinary').v2;
const multer = require('multer');
const { Readable } = require('stream');
const fs = require('fs');
const path = require('path');
const { promisify } = require('util');
const writeFileAsync = promisify(fs.writeFile);
const unlinkAsync = promisify(fs.unlink);

cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET
});

// Use memory storage — we stream the buffer directly to Cloudinary
const upload = multer({ 
    storage: multer.memoryStorage(),
    limits: { 
        fileSize: 200 * 1024 * 1024 // 200MB limit for admin video uploads
    },
    fileFilter: (req, file, cb) => {
        const allowedImageTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/jpg'];
        const allowedDocTypes   = ['application/pdf'];

        const isImage = allowedImageTypes.includes(file.mimetype);
        // Accept any video/* MIME type (handles video/webm, video/webm;codecs=vp9, video/mp4, etc.)
        const isVideo = file.mimetype.startsWith('video/');
        const isDoc   = allowedDocTypes.includes(file.mimetype);

        if (isImage || isVideo || isDoc) {
            cb(null, true);
        } else {
            cb(new Error('Invalid file type. Only JPG, PNG, WebP, video files, and PDF are allowed.'), false);
        }
    }
});

/**
 * Upload a file buffer to Cloudinary.
 * Uses chunked upload_large for videos/large files (>10MB) to prevent timeouts.
 */
const uploadToCloudinary = async (buffer, options = {}) => {
    const isVideo = options.resource_type === 'video' || (options.file && options.file.mimetype && options.file.mimetype.startsWith('video/'));
    const uploadOptions = {
        folder: options.folder || 'fish_marketplace/listings',
        resource_type: options.resource_type || 'auto',
        ...options
    };

    if (isVideo || buffer.length > 10 * 1024 * 1024) {
        // Use upload_large with a temp file for videos and large files to prevent timeouts
        const tempDir = path.join(__dirname, '../../temp');
        if (!fs.existsSync(tempDir)) {
            fs.mkdirSync(tempDir, { recursive: true });
        }
        const tempFilePath = path.join(tempDir, `upload_${Date.now()}_${Math.round(Math.random() * 1e9)}`);
        
        try {
            await writeFileAsync(tempFilePath, buffer);
            const result = await new Promise((resolve, reject) => {
                cloudinary.uploader.upload_large(tempFilePath, {
                    chunk_size: 6000000, // 6MB chunks
                    ...uploadOptions
                }, (error, uploadResult) => {
                    if (error) return reject(error);
                    resolve(uploadResult);
                });
            });
            return result;
        } finally {
            if (fs.existsSync(tempFilePath)) {
                await unlinkAsync(tempFilePath);
            }
        }
    } else {
        // Fallback to standard stream upload for normal/small files
        return new Promise((resolve, reject) => {
            const stream = cloudinary.uploader.upload_stream(uploadOptions, (error, result) => {
                if (error) return reject(error);
                resolve(result);
            });
            Readable.from(buffer).pipe(stream);
        });
    }
};

// ── Listing / buying-post photos ─────────────────────────────────────────────
const POST_IMAGE_TYPES = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];
const MAX_POST_PHOTOS = 5;
const MAX_POST_IMAGE_BYTES = 10 * 1024 * 1024;  // 10 MB per photo
const MAX_POST_VIDEO_BYTES = 50 * 1024 * 1024;  // video stays supported by the API, hidden in the UI

const postUploadMulter = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_POST_VIDEO_BYTES, files: MAX_POST_PHOTOS + 1 },
    fileFilter: (req, file, cb) => {
        if (POST_IMAGE_TYPES.includes(file.mimetype) || file.mimetype.startsWith('video/')) return cb(null, true);
        const err = new Error('Only photos are allowed (JPG, PNG, WebP or HEIC).');
        err.status = 400;
        cb(err, false);
    }
});

/** Middleware: parse up to 5 photos (+1 video) from the "photos" field with clear errors. */
const postUpload = (req, res, next) => {
    postUploadMulter.array('photos', MAX_POST_PHOTOS + 1)(req, res, (err) => {
        if (!err) return next();
        const msg = err.code === 'LIMIT_FILE_SIZE' ? 'A file is too large. Photos must be under 10 MB.'
            : (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE') ? `You can add up to ${MAX_POST_PHOTOS} photos.`
            : err.message || 'Upload failed.';
        return res.status(400).json({ msg });
    });
};

/**
 * Check and upload post files. Photos are resized to at most 1600px, stored
 * compressed, and their URLs ask Cloudinary for automatic format/quality. Returns { photos, video } or throws
 * an Error with .status = 400 for invalid input.
 */
const uploadPostFiles = async (files = []) => {
    const images = files.filter((f) => POST_IMAGE_TYPES.includes(f.mimetype));
    const videos = files.filter((f) => f.mimetype.startsWith('video/'));
    const fail = (msg) => { const e = new Error(msg); e.status = 400; throw e; };

    if (images.length > MAX_POST_PHOTOS) fail(`You can add up to ${MAX_POST_PHOTOS} photos.`);
    if (videos.length > 1) fail('You can add only one video.');
    if (images.some((f) => f.size > MAX_POST_IMAGE_BYTES)) fail('A photo is too large. Photos must be under 10 MB.');

    const [photos, videoUrls] = await Promise.all([
        Promise.all(images.map((f) => uploadToCloudinary(f.buffer, {
            resource_type: 'image',
            // stored copy: longest side ≤ 1600px, compressed
            transformation: [{ width: 1600, height: 1600, crop: 'limit', quality: 'auto:good' }]
        }).then((r) => r.secure_url.replace('/image/upload/', '/image/upload/f_auto,q_auto/')))), // served as WebP/AVIF where supported
        Promise.all(videos.map((f) => uploadToCloudinary(f.buffer, { resource_type: 'video' }).then((r) => r.secure_url)))
    ]);
    return { photos, video: videoUrls[0] || '' };
};

module.exports = { cloudinary, upload, uploadToCloudinary, postUpload, uploadPostFiles, MAX_POST_PHOTOS };

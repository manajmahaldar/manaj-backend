const Listing = require('../models/Listing');
const BuyingPost = require('../models/BuyingPost');
const User = require('../models/User');
const Order = require('../models/Order');
// Gemini integration (used for description generation fallback when needed)

// Learning Models if available
let Article, Video, Scheme;
try {
    Article = require('../models/Article');
    Video = require('../models/Video');
    Scheme = require('../models/Scheme');
} catch (err) {
    // Graceful fallback if any learning model is defined differently
}

// Districts data map for location extraction
const ALL_STATES = ["West Bengal", "Jharkhand", "Assam", "Odisha", "Bihar"];

const normalize = (text) => (text || '').toLowerCase().trim();

/**
 * Deterministic intent classifier — no external AI dependency.
 * Returns { intent, searchParams } matching the original Groq classifier output shape.
 * Intents: 'search' | 'learning' | 'marketplace_form'
 */
function classifyIntent(message) {
    const m = (message || '').toLowerCase().trim();

    // Search intent: explicit search / show / find / list keywords
    const searchKeywords = [
        'show', 'find', 'search', 'list', 'available', 'near', 'where',
        'দেখাও', 'খুঁজ', 'আছে কি', 'কোথায়',           // Bengali
        'दिखाओ', 'खोजो', 'उपलब्ध',                     // Hindi
        'ଦେଖାଅ', 'ଖୋଜ', 'ଉପଲବ୍ଧ',                     // Odia
    ];
    const isSearch = searchKeywords.some(kw => m.includes(kw));

    if (isSearch) {
        // Best-effort field extraction from the search phrase
        const FISH_NAMES = ['rohu', 'rui', 'katla', 'catla', 'mrigal', 'tilapia', 'pangasius', 'magur', 'singhi', 'koi', 'pabda', 'bhetki', 'hilsa', 'carp', 'রুই', 'কাতলা', 'মৃগেল'];
        const STATES = ['west bengal', 'jharkhand', 'assam', 'odisha', 'bihar'];
        const productName = FISH_NAMES.find(f => m.includes(f)) || null;
        const district = STATES.find(s => m.includes(s)) || null;
        const priceMatch = m.match(/(\d+)\s*(?:rs|₹|rupees?)?\s*(?:under|below|less)/i)
                       || m.match(/under\s*(?:₹|rs)?\s*(\d+)/i);
        const maxPrice = priceMatch ? parseFloat(priceMatch[1]) : null;
        return { intent: 'search', searchParams: { productName, category: null, district, maxPrice } };
    }

    // Learning intent handled by the existing isLearningQuery() function downstream
    return { intent: 'marketplace_form', searchParams: null };
}

/**
 * Main AI Engine Process Function
 */
async function processAIRequest({ message = '', context = {}, user = null, language = 'en' }) {
    const raw = message.trim();
    const norm = normalize(raw);

    // Deterministic intent classification (no external dependency)
    const classification = classifyIntent(raw);
    if (classification && classification.intent === 'search') {
        try {
            const params = classification.searchParams || {};
            const query = { status: 'approved' };
            if (params.productName) {
                query.productName = new RegExp(params.productName, 'i');
            }
            if (params.category) {
                query.category = new RegExp(params.category, 'i');
            }
            if (params.district) {
                const stateList = ["West Bengal", "Jharkhand", "Assam", "Odisha", "Bihar"];
                const matchedState = stateList.find(s => s.toLowerCase() === params.district.toLowerCase());
                if (matchedState) {
                    query.district = new RegExp(matchedState, 'i');
                } else {
                    query.localDistrict = new RegExp(params.district, 'i');
                }
            }
            const results = await Listing.find(query).limit(5);
            let filtered = results;
            if (params.maxPrice) {
                const maxVal = parseFloat(params.maxPrice);
                if (!isNaN(maxVal)) {
                    filtered = results.filter(item => {
                        const p = parseFloat(item.price);
                        return !isNaN(p) && p <= maxVal;
                    });
                }
            }

            const replyText = filtered.length > 0
                ? {
                    en: 'Here are some listings I found matching your search:',
                    bn: 'আপনার অনুসন্ধানের সাথে মিলে যাওয়া কিছু লিস্টিং এখানে দেওয়া হলো:',
                    hi: 'आपके खोज से मेल खाते कुछ लिस्टिंग यहाँ दिए गए हैं:',
                    or: 'ଆପଣଙ୍କ ସନ୍ଧାନ ସହିତ ମେଳ ଖାଉଥିବା କିଛି ଲିଷ୍ଟିଂ ଏଠାରେ ଦିଆଗଲା:'
                  }[language] || 'Here are some listings I found matching your search:'
                : {
                    en: "I couldn't find any matching listings in the marketplace right now.",
                    bn: 'এই মুহূর্তে বাজারে কোনো লিস্টিং খুঁজে পাওয়া যায়নি।',
                    hi: 'इस समय बाजार में कोई लिस्टिंग नहीं मिली।',
                    or: 'ଏହି ସମୟରେ ବଜାରରେ କୌଣସି ଲିଷ୍ଟିଂ ମିଳିଲା ନାହିଁ।'
                  }[language] || "I couldn't find any matching listings in the marketplace right now.";

            return {
                type: 'search_results',
                intent: 'search',
                reply: replyText,
                results: filtered.map(item => ({
                    id: String(item._id),
                    productName: item.productName,
                    localDistrict: item.localDistrict,
                    district: item.district,
                    quantity: item.quantity,
                    unit: item.unit,
                    price: item.price
                }))
            };
        } catch (err) {
            console.error('Marketplace search execution failed:', err.message);
        }
    }

    if (classification && classification.intent === 'learning') {
        return await handleLearningQA(norm, raw, language);
    }

    // 1. LEARNING / EDUCATIONAL QUERY (Fallback check)
    if (isLearningQuery(norm)) {
        return await handleLearningQA(norm, raw, language);
    }

    // 2. MARKETPLACE FORM ASSISTANT (selling / buying / guided creation)
    return await handleMarketplaceFormAssistant(norm, raw, context, user, language);
}


/**
 * Check if input is a learning query
 */
function isLearningQuery(norm) {
    const learnKeywords = ['how to', 'grow', 'feed amount', 'disease', 'treatment', 'biofloc', 'what is', 'recommend', 'video', 'article', 'scheme', 'government', 'blog', 'farming', 'kivabe', 'chash', 'rog', 'chikitsha', 'sarkari', 'kaise', 'kheti', 'palan', 'ilaj', 'upchar', 'yojana', 'kipari', 'chasa', 'roga', 'chikitsa', 'কিভাবে', 'কীভাবে', 'চাষ', 'রোগ', 'চিকিৎসা', 'বায়োফ্লক', 'ভিডিও', 'সরকারি', 'স্কিম', 'कैसे', 'खेती', 'पालन', 'इलाज', 'उपचार', 'योजना', 'କିପରି', 'ଚାଷ', 'ରୋଗ', 'ଚିକିତ୍ସା', 'ଯୋଜନା'];
    return learnKeywords.some(k => norm.includes(k));
}

/**
 * Handle Learning QA & Resource Recommendations
 */
async function handleLearningQA(norm, raw, language) {
    let answer = '';
    if (language === 'bn') {
        answer = "অনুকূল জলজ পালনের বৃদ্ধির জন্য, সঠিক জলের পিএইচ (৭.৫-৮.৫), দ্রবীভূত অক্সিজেনের মাত্রা (>৫ মিলিগ্রাম/লিটার) বজায় রাখুন এবং প্রতিদিন শরীরের ওজনের ২-৩% খাবার দিন।";
    } else if (language === 'hi') {
        answer = "इष्टतम जलीय कृषि विकास के लिए, उचित जल पीएच (7.5-8.5), घुलनशील ऑक्सीजन स्तर (>5 मिलीग्राम/लीटर) बनाए रखें और दैनिक रूप से शरीर के वजन का 2-3% चारा खिलाएं।";
    } else if (language === 'or') {
        answer = "ଉତ୍ତମ ମତ୍ସ୍ୟ ଚାଷ ବୃଦ୍ଧି ପାଇଁ, ଜଳର pH (୭.୫-୮.୫), ଦ୍ରବୀଭୂତ ଅମ୍ଳଜାନ ସ୍ତର (>୫ mg/L) ବଜାୟ ରଖନ୍ତୁ ଏବଂ ଦୈନିକ ଶରୀରର ଓଜନର ୨-୩% ଖାଦ୍ୟ ଦିଅନ୍ତୁ।";
    } else {
        answer = "For optimal aquaculture growth, maintain proper water pH (7.5-8.5), dissolved oxygen levels (>5 mg/L), and feed 2-3% of body weight daily.";
    }

    if (norm.includes('biofloc') || norm.includes('বায়োফ্লক') || norm.includes('बायोफ्लॉक') || norm.includes('ବାୟୋଫ୍ଲକ୍')) {
        if (language === 'bn') {
            answer = "**বায়োফ্লক প্রযুক্তি (BFT)** হল একটি পরিবেশ-বান্ধব মৎস্য চাষ পদ্ধতি যা উপকারী ব্যাকটেরিয়া এবং উচ্চ বায়ুচলাচল ব্যবহার করে ক্ষতিকারক নাইট্রোজেন ঘটিত বর্জ্যকে অণুজীব প্রোটিন খাদ্যে রূপান্তরিত করে।";
        } else if (language === 'hi') {
            answer = "**बायोफ्लॉक तकनीक (BFT)** एक पर्यावरण-अनुकूल जलीय कृषि तकनीक है जो लाभकारी बैक्टीरिया और उच्च वातन का उपयोग करके हानिकारक नाइट्रोजन युक्त कचरे को सूक्ष्मजीवी प्रोटीन फ़ीड में बदल देती।";
        } else if (language === 'or') {
            answer = "**ବାୟୋଫ୍ଲକ୍ ଟେକ୍ନୋଲୋଜି (BFT)** ହେଉଛି ଏକ ପରିବେଶ ଅନୁକୂଳ ମତ୍ସ୍ୟ ଚାଷ ପଦ୍ଧତି ଯାହା ଉପକାରୀ ବ୍ୟାକ୍ଟେରିଆ ଏବଂ ଉଚ୍ଚ ବାୟୁ ଚଳାଚଳ ବ୍ୟବହାର କରି କ୍ଷତିକାରକ ନାଇଟ୍ରୋଜେନ୍ ଆବର୍ଜନାକୁ ମାଇକ୍ରୋବିଆଲ୍ ପ୍ରୋଟିନ୍ ଖାଦ୍ୟରେ ପରିଣତ କରେ।";
        } else {
            answer = "**Biofloc Technology (BFT)** is an eco-friendly aquaculture technique that converts toxic nitrogenous waste into microbial protein feed using beneficial bacteria and high aeration.";
        }
    } else if (norm.includes('disease') || norm.includes('treatment') || norm.includes('রোগ') || norm.includes('চিকিৎসা') || norm.includes('ইলাজ') || norm.includes('उपचार') || norm.includes('ରୋଗ') || norm.includes('ଚିକିତ୍ସା')) {
        if (language === 'bn') {
            answer = "সাধারণ মাছের রোগগুলোর মধ্যে রয়েছে ক্ষত রোগ (EUS) এবং ফুলকা পচা। মৎস্য চাষের নির্দেশিকা অনুযায়ী পটাশিয়াম পারম্যাঙ্গানেট (২-৩ পিপিএম) বা সিফ্যাক্স (CIFAX) দিয়ে জল শোধন করুন।";
        } else if (language === 'hi') {
            answer = "मछली की आम बीमारियों में एपिजूटिक अल्सरेटिव सिंड्रोम (EUS) और गिल रॉट शामिल हैं। जलीय कृषि दिशानिर्देशों के अनुसार पोटेशियम परमैंगनेट (2-3 पीपीएम) या सीफैक्स (CIFAX) से पानी का उपचार करें।";
        } else if (language === 'or') {
            answer = "ସାଧାରଣ ମାଛ ରୋଗଗୁଡିକ ମଧ୍ୟରେ ଏପିଜୁଟିକ୍ ଅଲସରେଟିଭ୍ ସିଣ୍ଡ୍ରୋମ୍ (EUS) ଏବଂ ଗିଲ୍ ରଟ୍ (କାତି ପଚା) ଅନ୍ତର୍ଭୁକ୍ତ। ମତ୍ସ୍ୟ ଚାଷ ନିର୍ଦ୍ଦେଶାବଳୀ ଅନୁଯାୟୀ ପୋଟାସିୟମ୍ ପରମାଙ୍ଗାନେଟ୍ (୨-୩ ppm) କିମ୍ବା ସିଫାକ୍ସ (CIFAX) ସହିତ ଜଳ ଚିକିତ୍ସା କରନ୍ତୁ।";
        } else {
            answer = "Common fish diseases include Epizootic Ulcerative Syndrome (EUS) and Gill Rot. Treat water with Potassium Permanganate (2-3 ppm) or CIFAX as per aquaculture guidelines.";
        }
    }

    return {
        type: 'learning_qa',
        intent: 'learning',
        reply: answer
    };
}

function convertIndicDigitsToAscii(str = '') {
    return (str || '')
        .replace(/[০-৯]/g, d => String('০১২৩৪৫৬৭৮৯'.indexOf(d)))
        .replace(/[०-९]/g, d => String('०१२३४५६७८९'.indexOf(d)))
        .replace(/[୦-୯]/g, d => String('୦୧୨୩୪୫୬୭୮୯'.indexOf(d)));
}

// ─────────────────────────────────────────────────────────────────────────────
// MULTILINGUAL NUMBER WORD PARSERS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Parse Bengali number words to a numeric value.
 * Supports: units (শূন্য–নয়), teens (এগারো–উনিশ), tens (বিশ–নব্বই),
 * hundreds (একশ, দুইশ, ..., নয়শ) and হাজার (thousand).
 * Also handles compound forms like "পঞ্চাশ দুই" = 52.
 * @param {string} text  Lowercased Bengali text
 * @returns {number|null}
 */
function parseBengaliNumberWords(text) {
    if (!text) return null;
    const t = text.trim();

    // Exact-match lookup (covers all named numbers)
    const BN_WORDS = {
        'শূন্য': 0,
        'এক': 1,    'দুই': 2,    'তিন': 3,    'চার': 4,
        'পাঁচ': 5,  'ছয়': 6,   'সাত': 7,    'আট': 8,    'নয়': 9,
        'দশ': 10,
        'এগারো': 11, 'বারো': 12,  'তেরো': 13,  'চৌদ্দ': 14,
        'পনেরো': 15, 'ষোল': 16,  'সতেরো': 17, 'আঠারো': 18, 'উনিশ': 19,
        'বিশ': 20,
        'একুশ': 21,  'বাইশ': 22,  'তেইশ': 23,  'চব্বিশ': 24,
        'পঁচিশ': 25, 'ছাব্বিশ': 26, 'সাতাশ': 27, 'আঠাশ': 28, 'উনত্রিশ': 29,
        'ত্রিশ': 30,
        'একত্রিশ': 31, 'বত্রিশ': 32, 'তেত্রিশ': 33, 'চৌত্রিশ': 34,
        'পঁয়ত্রিশ': 35, 'ছত্রিশ': 36, 'সাতত্রিশ': 37, 'আটত্রিশ': 38, 'উনচল্লিশ': 39,
        'চল্লিশ': 40,
        'একচল্লিশ': 41, 'বিয়াল্লিশ': 42, 'তেতাল্লিশ': 43, 'চুয়াল্লিশ': 44,
        'পঁয়তাল্লিশ': 45, 'ছেচল্লিশ': 46, 'সাতচল্লিশ': 47, 'আটচল্লিশ': 48, 'উনপঞ্চাশ': 49,
        'পঞ্চাশ': 50,
        'একান্ন': 51, 'বায়ান্ন': 52, 'তিপান্ন': 53, 'চৌয়ান্ন': 54,
        'পঞ্চান্ন': 55, 'ছাপান্ন': 56, 'সাতান্ন': 57, 'আটান্ন': 58, 'উনষাট': 59,
        'ষাট': 60,
        'একষট্টি': 61, 'বাষট্টি': 62, 'তেষট্টি': 63, 'চৌষট্টি': 64,
        'পঁয়ষট্টি': 65, 'ছেষট্টি': 66, 'সাতষট্টি': 67, 'আটষট্টি': 68, 'উনসত্তর': 69,
        'সত্তর': 70,
        'একাত্তর': 71, 'বাহাত্তর': 72, 'তেহাত্তর': 73, 'চুয়াত্তর': 74,
        'পঁচাত্তর': 75, 'ছিয়াত্তর': 76, 'সাতাত্তর': 77, 'আটাত্তর': 78, 'উনআশি': 79,
        'আশি': 80,
        'একাশি': 81, 'বিরাশি': 82, 'তিরাশি': 83, 'চুরাশি': 84,
        'পঁচাশি': 85, 'ছিয়াশি': 86, 'সাতাশি': 87, 'আটাশি': 88, 'উননব্বই': 89,
        'নব্বই': 90,
        'একানব্বই': 91, 'বিরানব্বই': 92, 'তিরানব্বই': 93, 'চুরানব্বই': 94,
        'পঁচানব্বই': 95, 'ছিয়ানব্বই': 96, 'সাতানব্বই': 97, 'আটানব্বই': 98, 'নিরানব্বই': 99,
        'দেড়শো': 150, 'দেড়শ': 150,
        'একশ': 100,   'একশো': 100,
        'দুইশ': 200,  'দুইশো': 200,  'দুশো': 200,  'দুশ': 200,
        'তিনশ': 300,  'তিনশো': 300,
        'চারশ': 400,  'চারশো': 400,
        'পাঁচশ': 500, 'পাঁচশো': 500,
        'ছয়শ': 600,  'ছয়শো': 600,
        'সাতশ': 700,  'সাতশো': 700,
        'আটশ': 800,   'আটশো': 800,
        'নয়শ': 900,  'নয়শো': 900,
        'হাজার': 1000, 'এক হাজার': 1000,
        'দুই হাজার': 2000, 'তিন হাজার': 3000,
        'পাঁচ হাজার': 5000, 'দশ হাজার': 10000,
    };

    // Direct match
    if (t in BN_WORDS) return BN_WORDS[t];

    // Compound: try to split and accumulate
    // Sort keys by length descending so longer keys match first
    const keys = Object.keys(BN_WORDS).sort((a, b) => b.length - a.length);
    let remaining = t;
    let total = 0;
    let matched = false;
    while (remaining.length > 0) {
        let found = false;
        for (const k of keys) {
            if (remaining.startsWith(k)) {
                total += BN_WORDS[k];
                remaining = remaining.slice(k.length).trimStart();
                found = true;
                matched = true;
                break;
            }
        }
        if (!found) break;
    }
    if (matched && remaining.length === 0) return total;
    return null;
}

/**
 * Parse Hindi number words to a numeric value.
 * @param {string} text  Lowercased Hindi text
 * @returns {number|null}
 */
function parseHindiNumberWords(text) {
    if (!text) return null;
    const t = text.trim();
    const HI_WORDS = {
        'शून्य': 0,
        'एक': 1,      'दो': 2,      'तीन': 3,     'चार': 4,
        'पाँच': 5,    'पांच': 5,    'छह': 6,      'सात': 7,    'आठ': 8,    'नौ': 9,
        'दस': 10,
        'ग्यारह': 11, 'बारह': 12,   'तेरह': 13,   'चौदह': 14,  'पंद्रह': 15,
        'सोलह': 16,   'सत्रह': 17,  'अठारह': 18,  'उन्नीस': 19,
        'बीस': 20,
        // 21–29
        'इक्कीस': 21,  'बाईस': 22,   'तेईस': 23,   'चौबीस': 24, 'पच्चीस': 25,
        'छब्बीस': 26,  'सत्ताईस': 27,'अट्ठाईस': 28,'उनतीस': 29,
        'तीस': 30,
        // 31–39
        'इकतीस': 31,  'बत्तीस': 32,  'तैंतीस': 33, 'चौंतीस': 34,'पैंतीस': 35,
        'छत्तीस': 36, 'सैंतीस': 37, 'अड़तीस': 38, 'उनतालीस': 39,
        'चालीस': 40,
        // 41–49
        'इकतालीस': 41,'बयालीस': 42, 'तैंतालीस': 43,'चवालीस': 44,'पैंतालीस': 45,
        'छियालीस': 46,'सैंतालीस': 47,'अड़तालीस': 48,'उनचास': 49,
        'पचास': 50,
        // 51–59
        'इक्यावन': 51, 'बावन': 52,   'तिरपन': 53,  'चौवन': 54,  'पचपन': 55,
        'छप्पन': 56,  'सत्तावन': 57, 'अट्ठावन': 58,'उनसठ': 59,
        'साठ': 60,
        // 61–69
        'इकसठ': 61,   'बासठ': 62,   'तिरसठ': 63,  'चौंसठ': 64, 'पैंसठ': 65,
        'छियासठ': 66, 'सड़सठ': 67,  'अड़सठ': 68,  'उनहत्तर': 69,
        'सत्तर': 70,
        // 71–79
        'इकहत्तर': 71,'बहत्तर': 72,  'तिहत्तर': 73,'चौहत्तर': 74,'पचहत्तर': 75,
        'छिहत्तर': 76,'सतहत्तर': 77,'अठहत्तर': 78,'उन्यासी': 79,
        'अस्सी': 80,
        // 81–89
        'इक्यासी': 81, 'बयासी': 82,  'तिरासी': 83, 'चौरासी': 84,'पचासी': 85,
        'छियासी': 86, 'सत्तासी': 87,'अट्ठासी': 88,'नवासी': 89,
        'नब्बे': 90,
        // 91–99
        'इक्यानवे': 91,'बानवे': 92,  'तिरानवे': 93,'चौरानवे': 94,'पचानवे': 95,
        'छियानवे': 96,'सत्तानवे': 97,'अट्ठानवे': 98,'निन्यानवे': 99,
        // Hundreds
        'डेढ़ सौ': 150, 'डेढ़सौ': 150,
        'सौ': 100,     'एक सौ': 100,
        'दो सौ': 200,  'तीन सौ': 300,  'चार सौ': 400,
        'पांच सौ': 500,'पाँच सौ': 500,
        'छह सौ': 600,  'सात सौ': 700,  'आठ सौ': 800,  'नौ सौ': 900,
        // Thousands
        'हजार': 1000,    'एक हजार': 1000,  'दो हजार': 2000,
        'तीन हजार': 3000,'चार हजार': 4000,
        'पांच हजार': 5000,'पाँच हजार': 5000,
        'दस हजार': 10000,
        // ── STT phonetic variants: English numbers spoken/transcribed in Devanagari ──
        // Common when users say English number words while using Hindi STT
        'वन': 1,       'टू': 2,        'थ्री': 3,     'फोर': 4,     'फाइव': 5,
        'सिक्स': 6,    'सेवन': 7,      'एट': 8,       'नाइन': 9,    'टेन': 10,
        'ट्वेंटी': 20, 'थर्टी': 30,   'फोर्टी': 40,  'फिफ्टी': 50,
        'सिक्सटी': 60, 'सेवेंटी': 70, 'एट्टी': 80,   'नाइनटी': 90,
        'हंड्रेड': 100,'थाउजेंड': 1000,
        // Alternate STT spellings (common IndicConformer / Sarvam output variations)
        'ट्वेन्टी': 20,'थार्टी': 30,   'फोर्टी': 40,  'फिफटी': 50,
        'सिक्स्टी': 60,'सेवेन्टी': 70,'एट्टी': 80,   'नाइन्टी': 90,
        // Extra STT variants seen in production
        'पच्चास': 50,   // alt spelling of पचास (50)
        'पन्दरह': 15,  // alt of पंद्रह
        'पच्चीस': 25,  // already in dict, duplicate safe
    };
    if (t in HI_WORDS) return HI_WORDS[t];

    const keys = Object.keys(HI_WORDS).sort((a, b) => b.length - a.length);
    let remaining = t;
    let total = 0;
    let matched = false;
    while (remaining.length > 0) {
        let found = false;
        for (const k of keys) {
            if (remaining.startsWith(k)) {
                total += HI_WORDS[k];
                remaining = remaining.slice(k.length).trimStart();
                found = true;
                matched = true;
                break;
            }
        }
        if (!found) break;
    }
    if (matched && remaining.length === 0) return total;
    return null;
}

/**
 * English number words
 * @param {string} text
 * @returns {number|null}
 */
function parseEnglishNumberWords(text) {
    if (!text) return null;
    const EN_WORDS = {
        'zero': 0, 'one': 1, 'two': 2, 'three': 3, 'four': 4,
        'five': 5, 'six': 6, 'seven': 7, 'eight': 8, 'nine': 9,
        'ten': 10, 'eleven': 11, 'twelve': 12, 'thirteen': 13, 'fourteen': 14,
        'fifteen': 15, 'sixteen': 16, 'seventeen': 17, 'eighteen': 18, 'nineteen': 19,
        'twenty': 20, 'thirty': 30, 'forty': 40, 'fifty': 50,
        'sixty': 60, 'seventy': 70, 'eighty': 80, 'ninety': 90,
        'one hundred': 100, 'two hundred': 200, 'three hundred': 300, 'four hundred': 400, 'five hundred': 500,
        'one thousand': 1000, 'two thousand': 2000, 'five thousand': 5000,
        'hundred': 100, 'thousand': 1000,
    };
    const t = text.trim().toLowerCase();
    if (t in EN_WORDS) return EN_WORDS[t];

    const parts = t.split(/\s+/);
    let total = 0;
    let current = 0;
    let matched = false;
    for (const p of parts) {
        if (p in EN_WORDS) {
            const val = EN_WORDS[p];
            matched = true;
            if (val === 100 || val === 1000) {
                current = (current === 0 ? 1 : current) * val;
                total += current;
                current = 0;
            } else {
                current += val;
            }
        }
    }
    total += current;
    if (matched && total > 0) return total;
    return null;
}

/**
 * Deterministic multilingual quantity+unit extractor.
 * Must run BEFORE Groq when context.nextField === 'quantity'.
 *
 * Handles:
 *  - Arabic digits + any unit ("20 kg", "50 bags")
 *  - Bengali digits (০-৯) + any unit ("২০ কেজি", "৫০ বস্তা")
 *  - Bengali number words + Bengali/English units ("দুই বস্তা", "পঞ্চাশ বস্তা", "দশ কেজি")
 *  - Hindi number words + Hindi/English units ("दस किलो")
 *  - Odia digits (୦-୯) + any unit ("୧୦ କେଜି")
 *  - Bare number (only quantity, no unit) in all scripts
 *
 * @param {string} rawText  Original message (preserves script)
 * @param {string} language  'en'|'bn'|'hi'|'or'
 * @returns {{ quantity: string|null, unit: string|null }}
 */
function extractMultilingualQuantityUnit(rawText, language) {
    if (!rawText) return { quantity: null, unit: null };

    // Step 1: Normalise Indic digits to ASCII in a copy
    const asciiText = convertIndicDigitsToAscii(rawText);
    const lower = asciiText.toLowerCase().trim();
    const rawLower = rawText.toLowerCase().trim();

    // ── Comprehensive unit pattern (canonical + multilingual tokens) ──
    // Order matters: longer tokens first to avoid partial match
    const UNIT_TOKENS = [
        // Bengali
        'কিলোগ্রাম', 'কিলো', 'কেজি',
        'গ্রাম',
        'বস্তা',
        'ব্যাগ',
        'প্যাকেট', 'প্যাক',
        'পিস',
        'লিটার',
        'মিলিলিটার', 'মিলি',
        'বোতল',
        'টন',
        'মন',
        // Hindi
        'किलोग्राम', 'किलो',
        'ग्राम',
        'बस्ता', 'बोरा',
        'पैकेट', 'पैक',
        'पीस',
        'लीटर', 'लिटर',
        'मिलीलिटर', 'मिली',
        'बोतल',
        'टन',
        'मन',
        // Odia
        'କିଲୋଗ୍ରାମ', 'କିଲୋ', 'କେଜି',
        'ଗ୍ରାମ',
        'ବସ୍ତା',
        'ପ୍ୟାକ',
        'ଲିଟର',
        'ଟନ',
        // English canonical
        'kilograms', 'kilogram', 'kilos', 'kilo', 'kg',
        'grams', 'gram', 'gm',
        'pieces', 'piece', 'pcs', 'pc',
        'mounds', 'mound', 'maund', 'mon',
        'quintal',
        'tons', 'ton',
        'bags', 'bag',
        'packs', 'pack', 'packets', 'packet',
        'liters', 'liter', 'litres', 'litre',
        'milliliters', 'milliliter', 'ml',
        'bottles', 'bottle',
        // STT phonetic variants for units (common in IndicConformer output)
        'बैस', 'बैग्स',  // बैस / बैग्स = bags (STT)
        'किलो', 'किलोग्राम', // already in Hindi section, duplicate safe
    ];

    // Escape for regex
    const escapedTokens = UNIT_TOKENS.map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));

    // ── Pattern A: Arabic/Indic digit + optional space + unit ──
    const digitUnitRe = new RegExp(
        `^(\\d+(?:\\.\\d+)?)\\s*(${escapedTokens.join('|')})`,
        'i'
    );
    const digitUnitMatch = lower.match(digitUnitRe);
    if (digitUnitMatch) {
        return {
            quantity: digitUnitMatch[1],
            unit: normalizeUnit(digitUnitMatch[2])
        };
    }

    // ── Pattern B: Bengali/Hindi number word + optional space + unit ──
    // Try to match a number word prefix then a unit suffix
    // Build a regex that matches known number words from beginning of string
    const BN_NUMBER_WORDS = [
        // longest first
        'পঁচানব্বই','ছিয়ানব্বই','সাতানব্বই','আটানব্বই','নিরানব্বই',
        'একানব্বই','বিরানব্বই','তিরানব্বই','চুরানব্বই',
        'একাশি','বিরাশি','তিরাশি','চুরাশি','পঁচাশি','ছিয়াশি','সাতাশি','আটাশি','উননব্বই',
        'একত্রিশ','বত্রিশ','তেত্রিশ','চৌত্রিশ','পঁয়ত্রিশ','ছত্রিশ','সাতত্রিশ','আটত্রিশ','উনচল্লিশ',
        'একচল্লিশ','বিয়াল্লিশ','তেতাল্লিশ','চুয়াল্লিশ','পঁয়তাল্লিশ','ছেচল্লিশ','সাতচল্লিশ','আটচল্লিশ','উনপঞ্চাশ',
        'একান্ন','বায়ান্ন','তিপান্ন','চৌয়ান্ন','পঞ্চান্ন','ছাপান্ন','সাতান্ন','আটান্ন','উনষাট',
        'একষট্টি','বাষট্টি','তেষট্টি','চৌষট্টি','পঁয়ষট্টি','ছেষট্টি','সাতষট্টি','আটষট্টি','উনসত্তর',
        'একাত্তর','বাহাত্তর','তেহাত্তর','চুয়াত্তর','পঁচাত্তর','ছিয়াত্তর','সাতাত্তর','আটাত্তর','উনআশি',
        'পঁচাত্তর','ছিয়াত্তর',
        'নব্বই','আশি','সত্তর','ষাট','পঞ্চাশ','চল্লিশ','ত্রিশ','বিশ',
        'উনিশ','আঠারো','সতেরো','ষোল','পনেরো','চৌদ্দ','তেরো','বারো','এগারো',
        'পাঁচশো','পাঁচশ','দুইশো','দুইশ','দুশো','দুশ','তিনশো','তিনশ',
        'চারশো','চারশ','ছয়শো','ছয়শ','সাতশো','সাতশ','আটশো','আটশ','নয়শো','নয়শ',
        'একশো','একশ',
        'হাজার',
        'শূন্য','দশ','নয়','আট','সাত','ছয়','পাঁচ','চার','তিন','দুই','এক',
        'উনিশ','আঠারো','সতেরো','ষোল','পনেরো',
    ];
    const HI_NUMBER_WORDS = [
        // Two-word hundreds/thousands first (longest, to avoid partial match)
        'एक हजार','दो हजार','तीन हजार','चार हजार','पांच हजार','पाँच हजार','दस हजार',
        'एक सौ','दो सौ','तीन सौ','चार सौ','पांच सौ','पाँच सौ','छह सौ','सात सौ','आठ सौ','नौ सौ',
        'डेढ़ सौ',
        // teens / tens
        'उन्नीस','अठारह','सत्रह','सोलह','पंद्रह','चौदह','तेरह','बारह','ग्यारह',
        'नब्बे','अस्सी','सत्तर','साठ','पचास','चालीस','तीस','बीस',
        // 21–29
        'इक्कीस','बाईस','तेईस','चौबीस','पच्चीस','छब्बीस','सत्ताईस','अट्ठाईस','उनतीस',
        // 31–39
        'इकतीस','बत्तीस','तैंतीस','चौंतीस','पैंतीस','छत्तीस','सैंतीस','अड़तीस','उनतालीस',
        // 41–49
        'इकतालीस','बयालीस','तैंतालीस','चवालीस','पैंतालीस','छियालीस','सैंतालीस','अड़तालीस','उनचास',
        // 51–59
        'इक्यावन','बावन','तिरपन','चौवन','पचपन','छप्पन','सत्तावन','अट्ठावन','उनसठ',
        // 61–69
        'इकसठ','बासठ','तिरसठ','चौंसठ','पैंसठ','छियासठ','सड़सठ','अड़सठ','उनहत्तर',
        // 71–79
        'इकहत्तर','बहत्तर','तिहत्तर','चौहत्तर','पचहत्तर','छिहत्तर','सतहत्तर','अठहत्तर','उन्यासी',
        // 81–89
        'इक्यासी','बयासी','तिरासी','चौरासी','पचासी','छियासी','सत्तासी','अट्ठासी','नवासी',
        // 91–99
        'इक्यानवे','बानवे','तिरानवे','चौरानवे','पचानवे','छियानवे','सत्तानवे','अट्ठानवे','निन्यानवे',
        // units
        'पाँच','पांच','नौ','आठ','सात','छह','चार','तीन','दो','एक','शून्य','दस',
        'हजार','सौ',
        // STT phonetic variants (English numbers spoken in Devanagari script)
        'ट्वेंटी','ट्वेन्टी','थर्टी','थार्टी','फोर्टी','फिफ्टी','फियती','फिफटी',
        'सिक्सटी','सिक्स्टी','सेवेंटी','सेवेन्टी','एट्टी','नाइनटी','नाइन्टी',
        'वन','टू','थ्री','फोर','फाइव','सिक्स','सेवन','एट','नाइन','टेन',
        'हंड्रेड','थाउजेंड',
        // Extra production STT variants
        'पच्चास','पन्दरह',
    ];

    // Try Bengali number word match against rawLower
    const bnWordEsc = BN_NUMBER_WORDS.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const unitEsc = escapedTokens;
    const bnWordUnitRe = new RegExp(
        `^(${bnWordEsc.join('|')})\\s*(${unitEsc.join('|')})?$`,
        'u'
    );
    const bnWordMatch = rawLower.match(bnWordUnitRe);
    if (bnWordMatch) {
        const qty = parseBengaliNumberWords(bnWordMatch[1]);
        if (qty !== null) {
            return {
                quantity: String(qty),
                unit: bnWordMatch[2] ? normalizeUnit(bnWordMatch[2]) : null
            };
        }
    }

    // Try Hindi number word match against rawLower
    const hiWordEsc = HI_NUMBER_WORDS.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const hiWordUnitRe = new RegExp(
        `^(${hiWordEsc.join('|')})\\s*(${unitEsc.join('|')})?$`,
        'u'
    );
    const hiWordMatch = rawLower.match(hiWordUnitRe);
    if (hiWordMatch) {
        const qty = parseHindiNumberWords(hiWordMatch[1]);
        if (qty !== null) {
            return {
                quantity: String(qty),
                unit: hiWordMatch[2] ? normalizeUnit(hiWordMatch[2]) : null
            };
        }
    }

    // ── Pattern C: Bare digit (no unit) ──
    const bareDigitMatch = lower.match(/^(\d+(?:\.\d+)?)$/);
    if (bareDigitMatch) {
        return { quantity: bareDigitMatch[1], unit: null };
    }

    // ── Pattern D: English number word alone ──
    const enNum = parseEnglishNumberWords(lower);
    if (enNum !== null) {
        return { quantity: String(enNum), unit: null };
    }

    return { quantity: null, unit: null };
}

/**
 * Odia number words → numeric value.
 * @param {string} text  Lowercased Odia text
 * @returns {number|null}
 */
function parseOdiaNumberWords(text) {
    if (!text) return null;
    const t = text.trim();
    const OR_WORDS = {
        'ଶୂନ୍ୟ': 0,
        'ଏକ': 1,    'ଦୁଇ': 2,    'ତିନ': 3,   'ଚାରି': 4,
        'ପାଞ୍ଚ': 5, 'ଛଅ': 6,    'ସାତ': 7,   'ଆଠ': 8,   'ନଅ': 9,
        'ଦଶ': 10,
        'ଏଗାର': 11, 'ବାର': 12,  'ତେର': 13,  'ଚଉଦ': 14,
        'ପନ୍ଦର': 15,'ଷୋଳ': 16,  'ସତର': 17,  'ଅଠାର': 18,'ଉଣିଶ': 19,
        'କୋଡ଼ିଏ': 20, 'ବିଶ': 20,
        'ତିରିଶ': 30,'ଚାଳିଶ': 40,'ପଚାଶ': 50,
        'ଷାଠ': 60, 'ସତୁରି': 70,'ଅଶୀ': 80,  'ନବେ': 90,
        'ଶହ': 100,  'ଏକ ଶହ': 100, 'ଦୁଇ ଶହ': 200, 'ତିନ ଶହ': 300,
        'ଚାରି ଶହ': 400, 'ପାଞ୍ଚ ଶହ': 500,
        'ହଜାର': 1000, 'ଏକ ହଜାର': 1000, 'ଦୁଇ ହଜାର': 2000,
    };
    if (t in OR_WORDS) return OR_WORDS[t];
    // Compound: accumulate
    const keys = Object.keys(OR_WORDS).sort((a, b) => b.length - a.length);
    let remaining = t, total = 0, matched = false;
    while (remaining.length > 0) {
        let found = false;
        for (const k of keys) {
            if (remaining.startsWith(k)) {
                total += OR_WORDS[k];
                remaining = remaining.slice(k.length).trimStart();
                found = true; matched = true; break;
            }
        }
        if (!found) break;
    }
    if (matched && remaining.length === 0) return total;
    return null;
}

/**
 * Deterministic price & MRP extractor supporting:
 * - Indian formatted numbers (1,00,000)
 * - Currency symbols/words in EN/BN/HI/OR
 * - Multilingual number words
 * - Price-context phrases ("price is", "দাম", "रेट", etc.)
 * - Decimal amounts (200.50)
 * - STT homophone variants (rupay, taaka, rupiya, etc.)
 *
 * IMPORTANT: This function extracts an amount ONLY.
 * The CALLER decides what field (price/mrp/budget) it maps to based on activeField.
 *
 * @param {string} rawText
 * @param {string} language
 * @param {string} activeField  e.g. 'price' | 'mrp' | 'budget' (used for confidence only)
 * @returns {{ success: boolean, amount: string|null, currency: string, confidence: number, method: string }}
 */
function extractPriceAmount(rawText, language, activeField) {
    const FAIL = { success: false, amount: null, currency: 'INR', confidence: 0, method: 'none' };
    if (!rawText) return FAIL;

    // ── Step 1: Clean Indian-formatted numbers (e.g. 1,00,000 → 100000, 2,500 → 2500) ──
    // We must strip commas BEFORE the ASCII conversion so that Indic-digit
    // formatted numbers like ২,৫০০ (Bengali) or ५,०० (Hindi) are handled.
    // The Unicode decimal-digit pattern \p{Nd} covers all script digit ranges.
    // We apply three passes to collapse nested groups like 1,00,000.
    let cleanedText = rawText
        .replace(/(\p{Nd}),(\p{Nd})/gu, '$1$2')
        .replace(/(\p{Nd}),(\p{Nd})/gu, '$1$2')
        .replace(/(\p{Nd}),(\p{Nd})/gu, '$1$2');

    const asciiText = convertIndicDigitsToAscii(cleanedText);
    const lower = asciiText.toLowerCase().trim();
    // rawLower keeps original script for number-word matching
    const rawLower = rawText.toLowerCase().trim();

    // ── Currency token list (regex alternation, order: longest first) ──
    // ALL known STT variants are listed here. Adding a variant here is enough
    // to make it recognised — no other code change is needed.
    const currencyTokens = [
        '₹',                                                      // symbol
        'rupees', 'rupee', 'rupiya', 'rupaye', 'rupay', 'rupaiye', // English / STT variants
        'rs\.', 'rs',                                             // abbreviations (rs. before rs)
        'inr',                                                    // ISO code
        // Bengali script (longer forms first to avoid partial match)
        'টাকায়', 'টাকাতে', 'টাকা',
        'taka', 'taaka',                                          // Bengali romanised
        'রুপি',                                                   // Bengali rupee word
        // Hindi script
        'रुपया', 'रुपये', 'रुपए', 'रूपया', 'रूपये',
        // Odia script
        'ଟଙ୍କା',
    ];
    const currPattern = currencyTokens.join('|');

    // ── Price-context words (appear BEFORE or AROUND the number) ──
    // These signal "the next number is a price" but are stripped before number parsing.
    const priceContextTokens = [
        'selling price', 'sell price', 'sell rate',  // longer phrases first
        'price', 'rate', 'cost', 'budget', 'mrp',
        // Bengali
        'বিক্রয় মূল্য', 'দামটা', 'দামে', 'দাম', 'দর', 'মূল্য',
        // Hindi
        'बिक्री मूल्य', 'रेट', 'कीमत', 'भाव', 'दाम',
        // Odia
        'ରେଟ', 'ଦର', 'ମୂଲ୍ୟ',
    ];
    const ctxPattern = priceContextTokens.join('|');

    // ── Helper: detect if currency word is present in the (lower-cased, ascii) text ──
    const hasCurrencyWord = new RegExp(currPattern, 'i').test(lower) ||
        // also check rawLower for Indic script tokens
        new RegExp(currencyTokens.slice(4).join('|'), 'iu').test(rawLower);
    const hasPriceContext = new RegExp(ctxPattern, 'i').test(lower) ||
        new RegExp(priceContextTokens.slice(5).join('|'), 'iu').test(rawLower);

    // ── 1. Numeric extraction (ASCII digits, handles Indic converted to ASCII) ──
    // Pattern: [optional currency/context prefix] NUMBER [optional currency/unit suffix]
    const numericRe = new RegExp(
        // Optional leading currency symbol or context word
        `(?:(?:${currPattern}|${ctxPattern})\\s*[:=is]*\\s*)?` +
        // The number (with optional decimal)
        `(\\d+(?:\.\\d+)?)` +
        // Optional trailing currency word or "per <unit>" suffix — captured but not returned
        `(?:\\s*(?:${currPattern}|per\\s+\\w+|\\/))?`,
        'i'
    );
    const numMatch = lower.match(numericRe);
    if (numMatch && numMatch[1]) {
        const amount = numMatch[1];
        // Confidence is highest when we have an activeField (stage-aware call)
        const confidence = activeField ? 0.99 : (hasCurrencyWord || hasPriceContext ? 0.95 : 0.80);
        const method = hasCurrencyWord
            ? 'numeric-with-currency'
            : (hasPriceContext ? 'numeric-with-context' : 'numeric-bare');
        return { success: true, amount, currency: 'INR', confidence, method };
    }

    // ── Unit words to strip before number-word parsing ──
    // Users often say "দুইশো টাকা কেজি" or "दो सौ रुपये किलो" — strip the unit suffix
    // so the number-word parser sees only the word form of the number.
    // IMPORTANT: escape each token for use in a RegExp.
    const unitStripTokens = [
        // Bengali units (longer phrases first)
        'প্রতি কেজি', 'প্রতি বস্তা', 'প্রতি',
        'কিলোগ্রাম', 'কিলো', 'কেজি', 'বস্তা', 'প্যাকেট', 'প্যাক', 'পিস', 'গ্রাম', 'টন', 'লিটার', 'মিলি',
        // Hindi units
        'प्रति किलो', 'प्रति',
        'किलोग्राम', 'किलो', 'बस्ता', 'बोरा', 'पैकेट', 'पैक', 'ग्राम', 'टन', 'लिटर', 'मिली',
        // Odia units
        'ପ୍ରତି', 'କିଲୋ', 'କେଜି', 'ବସ୍ତା', 'ଗ୍ରାମ', 'ଟନ',
        // English units
        'per kilogram', 'per kg', 'per bag', 'per pack', 'per piece', 'per liter', 'per unit',
        'kilogram', 'kilograms', 'kilo', 'kilos', 'kg', 'gram', 'grams', 'gm',
        'bag', 'bags', 'pack', 'packs', 'packet', 'packets',
        'piece', 'pieces', 'pcs', 'pc',
        'ton', 'tons', 'liter', 'litre', 'litres', 'liters', 'ml', 'bottle', 'bottles',
    ];
    const escapedUnitTokens = unitStripTokens.map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const unitStripPattern = escapedUnitTokens.join('|');

    // ── Helper: strip currency, context, AND unit words, plus common sentence fillers ──
    // Note: \b does NOT work for Indic scripts, so we strip tokens as plain substrings.
    const copulaPattern = '(?:^|\\s)(?:h[ae]i|hai|h[ae]|it\'?s|\\bis\\b|the|\\ba\\b|\\ban\\b|\u0939\u0948|\u0939\u094b|\u09b9\u09af\u09bc|\u09b9\u09af\u09bc\u09c7|\u09b9\u09cb|\u0b05\u0b1b\u0b3f|\u0b05\u0b1b\u0b47)(?:\\s|$)';
    // Build a single big alternation: currency | context | units
    const escapedCurrTokens = currencyTokens.map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const escapedCtxTokens  = priceContextTokens.map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const noisePattern = [...escapedCurrTokens, ...escapedCtxTokens, ...escapedUnitTokens].join('|');
    const stripNoise = (s) => s
        .replace(new RegExp(noisePattern, 'giu'), '')
        .replace(new RegExp(copulaPattern, 'gi'), ' ')
        .replace(/\s+/g, ' ').trim();

    // ── 2. Bengali Number Words (e.g. "দুইশো টাকা", "পাঁচশো") ──
    const bnStripped = stripNoise(rawLower);
    const bnNum = parseBengaliNumberWords(bnStripped);
    if (bnNum !== null) {
        return { success: true, amount: String(bnNum), currency: 'INR', confidence: 0.95, method: 'bengali-number-word' };
    }

    // ── 3. Hindi Number Words (e.g. "दो सौ रुपये", "पांच सौ") ──
    // hiStripped and bnStripped use the same stripNoise — both work on rawLower
    const hiStripped = bnStripped; // same result since stripNoise is idempotent here
    const hiNum = parseHindiNumberWords(hiStripped);
    if (hiNum !== null) {
        return { success: true, amount: String(hiNum), currency: 'INR', confidence: 0.95, method: 'hindi-number-word' };
    }

    // ── 4. Odia Number Words ──
    const orStripped = stripNoise(rawLower);
    const orNum = parseOdiaNumberWords(orStripped);
    if (orNum !== null) {
        return { success: true, amount: String(orNum), currency: 'INR', confidence: 0.93, method: 'odia-number-word' };
    }

    // ── 5. English Number Words (e.g. "two hundred rupees") ──
    const enStripped = stripNoise(lower);
    const enNum = parseEnglishNumberWords(enStripped);
    if (enNum !== null) {
        return { success: true, amount: String(enNum), currency: 'INR', confidence: 0.95, method: 'english-number-word' };
    }

    return FAIL;
}

// ─────────────────────────────────────────────────────────────────────────────
// GUIDED FIELD SEQUENCES — category-aware flow
// ─────────────────────────────────────────────────────────────────────────────

// The 6 supported categories for AI-guided listing
const SUPPORTED_CATEGORIES = ['Fish', 'Spawn', 'Fingerling', 'Feed', 'Medicine', 'Equipment'];

// Simplified flow for Fish, Spawn, Fingerling, Feed - Sell
const GUIDED_FIELDS_SIMPLE_SELL = [
    'actionType', 'category', 'productName', 'quantity', 'unit', 'price', 'mrp',
    'district', 'localDistrict', 'policeStation', 'phoneNumber'
];

// Simplified flow for Fish, Spawn, Fingerling, Feed - Buy (NO MRP, budget only)
const GUIDED_FIELDS_SIMPLE_BUY = [
    'actionType', 'category', 'productName', 'quantity', 'unit', 'price',
    'district', 'localDistrict', 'policeStation', 'phoneNumber'
];

// Legacy full sell flow (kept for other categories if ever re-enabled)
const GUIDED_FIELDS_SELL = [
    'actionType', 'category', 'productName', 'quantity', 'unit', 'price', 'mrp',
    'district', 'localDistrict', 'policeStation', 'phoneNumber'
];

// Equipment has no quantity/unit — sold as a whole item
const GUIDED_FIELDS_SELL_EQUIPMENT = [
    'actionType', 'category', 'productName', 'price', 'mrp',
    'district', 'localDistrict', 'policeStation', 'phoneNumber'
];

const GUIDED_FIELDS_BUY_FISH = [
    'actionType', 'category', 'productName', 'fishSize', 'quantity', 'unit',
    'price', 'district', 'localDistrict', 'policeStation', 'phoneNumber', 'additionalRequirement'
];

const GUIDED_FIELDS_BUY_FEED = [
    'actionType', 'category', 'productName', 'feedType', 'packingSize', 'quantity', 'unit',
    'price', 'district', 'localDistrict', 'policeStation', 'phoneNumber', 'additionalRequirement'
];

const GUIDED_FIELDS_BUY_MEDICINE = [
    'actionType', 'category', 'productName', 'packingSize', 'quantity', 'unit',
    'price', 'district', 'localDistrict', 'policeStation', 'phoneNumber', 'additionalRequirement'
];

function isSimpleCategory(category) {
    const cat = (category || '').toLowerCase();
    return cat === 'fish' || cat === 'spawn' || cat === 'fingerling' || cat === 'feed';
}

function getGuidedFields(actionType, category) {
    if (isSimpleCategory(category)) {
        return actionType === 'buying' ? GUIDED_FIELDS_SIMPLE_BUY : GUIDED_FIELDS_SIMPLE_SELL;
    }
    if (actionType !== 'buying') {
        if ((category || '').toLowerCase() === 'equipment') return GUIDED_FIELDS_SELL_EQUIPMENT;
        return GUIDED_FIELDS_SELL;
    }
    const cat = (category || '').toLowerCase();
    if (cat === 'feed') return GUIDED_FIELDS_BUY_FEED;
    if (cat === 'medicine') return GUIDED_FIELDS_BUY_MEDICINE;
    return GUIDED_FIELDS_SIMPLE_BUY;
}

// ─────────────────────────────────────────────────────────────────────────────
// Questions per field, per language
// ─────────────────────────────────────────────────────────────────────────────

function getQuestion(field, language, result) {
    const isSelling = result.actionType !== 'buying';
    const cat = (result.category || '').toLowerCase();
    const isEquipment = cat === 'equipment';

    // ── Unit default: match CreateListingModal.jsx rules ──────────────────────
    // Equipment has no weight — default to 'piece'.
    // All weight-based categories default to 'kg' (form default is 'kg').
    // If the user has already specified a unit, use that.
    const unit = result.unit ||
        (isEquipment ? 'piece' : 'kg');

    const Q = {
        actionType: {
            en: '🛒 Do you want to **sell** or **buy**?',
            bn: '🛒 আপনি কি **বিক্রি** করতে চান নাকি **কিনতে** চান?',
            hi: '🛒 आप **बेचना** चाहते हैं या **खरीदना**?',
            or: '🛒 ଆପଣ **ବିକ୍ରି** କରିବାକୁ ଚାହାଁନ୍ତି କି **କିଣିବାକୁ**?'
        },
        category: {
            en: `🐟 Which category do you want to ${isSelling ? 'sell' : 'buy'}?\n1️⃣ **Fish** (e.g. Rohu, Catla)\n2️⃣ **Spawn / Renu** (fish eggs / spawn)\n3️⃣ **Fingerling / Chara** (young fish seed)\n4️⃣ **Feed** (e.g. Floating Feed, Starter Feed)\n5️⃣ **Medicine** (e.g. Probiotics, Sanitizers)\n6️⃣ **Equipment** (e.g. Aerators, Nets, Pumps)`,
            bn: `🐟 আপনি কোন বিভাগে ${isSelling ? 'বিক্রি' : 'কিনতে'} চান?\n1️⃣ **মাছ** (যেমন: রুই, কাতলা)\n2️⃣ **রেণু পোনা** (মাছের ডিম/রেণু)\n3️⃣ **পোনা / চারা** (ছোট পোনা মাছ)\n4️⃣ **খাবার** (যেমন: ফ্লোটিং ফিড, স্টার্টার ফিড)\n5️⃣ **ওষুধ** (যেমন: প্রোবায়োটিক, স্যানিটাইজার)\n6️⃣ **যন্ত্রপাতি** (যেমন: এরেটর, জাল, পাম্প)`,
            hi: `🐟 आप किस श्रेणी में ${isSelling ? 'बेचना' : 'खरीदना'} चाहते हैं?\n1️⃣ **मछली** (जैसे: रोहू, कतला)\n2️⃣ **रेणु / स्पॉन** (मछली के अंडे)\n3️⃣ **फिंगरलिंग / चारा** (छोटी मछली)\n4️⃣ **चारा** (जैसे: फ्लोटिंग फ़ीड, स्टार्टर फ़ीड)\n5️⃣ **दवा** (जैसे: प्रोबायोटिक्स, सैनिटाइज़र)\n6️⃣ **उपकरण** (जैसे: एरेटर, जाल, पंप)`,
            or: `🐟 ଆପଣ କେଉଁ ବର୍ଗରେ ${isSelling ? 'ବିକ୍ରି' : 'କିଣିବାକୁ'} ଚାହୁଁଛନ୍ତି?\n1️⃣ **ମାଛ** (ଯଥା: ରୋହୁ, କଟ୍ଲା)\n2️⃣ **ରେଣୁ ପୋନା** (ମାଛ ଅଣ୍ଡା/ରେଣୁ)\n3️⃣ **ଫିଙ୍ଗର୍ଲିଂ / ଚାରା** (ଛୋଟ ମାଛ ଚାରା)\n4️⃣ **ଖାଦ୍ୟ** (ଯଥା: ଫ୍ଲୋଟିଂ ଫିଡ, ଷ୍ଟାର୍ଟର ଫିଡ)\n5️⃣ **ଔଷଧ** (ଯଥା: ପ୍ରୋବାୟୋଟିକ୍ସ, ସାନିଟାଇଜର)\n6️⃣ **ଉପକରଣ** (ଯଥା: ଏରେଟର, ଜାଲ, ପମ୍ପ)`
        },
        productName: {
            en: cat === 'feed'
                ? '✏️ What type of feed do you want to sell? (e.g. Pre-Starter Fish Feed)'
                : cat === 'medicine'
                    ? '✏️ What medicine or product do you want to sell? (e.g. C-Pack)'
                    : cat === 'equipment'
                        ? '✏️ What equipment do you want to sell? (e.g. Aerator, Fish Feed Pump, Net)'
                        : cat === 'spawn'
                            ? '✏️ What is the spawn / renu product name? (e.g. Rohu Spawn, Catla Renu)'
                            : cat === 'fingerling'
                                ? '✏️ What type of fingerling / chara? (e.g. Rohu Chara, Catla Fingerling)'
                                : '✏️ What type of fish? (e.g. Rohu, Catla, Mrigal)',
            bn: cat === 'feed'
                ? '✏️ কী ধরনের খাবার বিক্রি করতে চান? (যেমন: প্রি-স্টার্টার মাছের খাবার)'
                : cat === 'medicine'
                    ? '✏️ কোন ওষুধ বিক্রি করতে চান? (যেমন: সি-প্যাক)'
                    : cat === 'equipment'
                        ? '✏️ কী যন্ত্রপাতি বিক্রি করতে চান? (যেমন: এরেটর, পাম্প, জাল)'
                        : cat === 'spawn'
                            ? '✏️ রেণু পোনার নাম কী? (যেমন: রুই রেণু, কাতলা রেণু)'
                            : cat === 'fingerling'
                                ? '✏️ চারা পোনার ধরন কী? (যেমন: রুই চারা, কাতলা পোনা)'
                                : '✏️ কোন মাছ? (যেমন: রুই, কাতলা, মৃগেল)',
            hi: cat === 'feed'
                ? '✏️ किस प्रकार का चारा बेचना है? (जैसे: प्री-स्टार्टर मछली चारा)'
                : cat === 'medicine'
                    ? '✏️ कौन सी दवा बेचनी है? (जैसे: C-Pack)'
                    : cat === 'equipment'
                        ? '✏️ कौन सा उपकरण बेचना है? (जैसे: एरेटर, पंप, जाल)'
                        : '✏️ कौन सी मछली बेचनी है? (जैसे: रोहू, कतला)',
            or: cat === 'feed'
                ? '✏️ ଆପଣ କେଉଁ ଖାଦ୍ୟ ବିକ୍ରି କରିବାକୁ ଚାହୁଁଛନ୍ତି? (ଯଥା: ପ୍ରି-ଷ୍ଟାର୍ଟର ମାଛ ଖାଦ୍ୟ)'
                : cat === 'medicine'
                    ? '✏️ ଆପଣ କେଉଁ ଔଷଧ ବିକ୍ରି କରିବାକୁ ଚାହୁଁଛନ୍ତି? (ଯଥା: C-Pack)'
                    : cat === 'equipment'
                        ? '✏️ ଆପଣ କେଉଁ ଉପକରଣ ବିକ୍ରି କରିବାକୁ ଚାହୁଁଛନ୍ତି? (ଯଥା: ଏରେଟର, ପମ୍ପ, ଜାଲ)'
                        : '✏️ ଆପଣ କେଉଁ ମାଛ ବିକ୍ରି କରିବାକୁ ଚାହୁଁଛନ୍ତି? (ଯଥା: ରୋହୁ, କଟ୍ଲା)'
        },
        fishSize: {
            en: '📏 What size fish do you need? (e.g. 2-3 kg per piece, 500g each)',
            bn: '📏 মাছের আকার কত? (যেমন: প্রতিটি ২-৩ কেজি, ৫০০ গ্রাম করে)',
            hi: '📏 आपको कितने आकार की मछली चाहिए? (जैसे: 2-3 किग्रा प्रति पीस)',
            or: '📏 ଆପଣ କେତେ ଆକାରର ମାଛ ଚାହୁଁଛନ୍ତି? (ଯଥା: 2-3 kg/ଟି)'
        },
        feedType: {
            en: '🌾 What type of feed is it? (e.g. Pre-Starter, Starter, Grower, Finisher)',
            bn: '🌾 খাবারের ধরন কী? (যেমন: প্রি-স্টার্টার, স্টার্টার, গ্রোয়ার, ফিনিশার)',
            hi: '🌾 चारे का प्रकार क्या है? (जैसे: प्री-स्टार्टर, स्टार्टर, ग्रोअर, फिनिशर)',
            or: '🌾 ଖାଦ୍ୟର ପ୍ରକାର କ\'ଣ? (ଯଥା: ପ୍ରି-ଷ୍ଟାର୍ଟର, ଷ୍ଟାର୍ଟର, ଗ୍ରୋୟର, ଫିନିଶର)'
        },
        packingSize: {
            en: cat === 'medicine'
                ? '📦 What packing or size do you need? (e.g. 1 kg pack, 500 ml bottle)'
                : '📦 What packing size do you need? (e.g. 50 kg bag, 25 kg bag)',
            bn: cat === 'medicine'
                ? '📦 কী পরিমাণের প্যাক দরকার? (যেমন: ১ কেজি প্যাক, ৫০০ মিলি বোতল)'
                : '📦 প্যাকিং সাইজ কত? (যেমন: ৫০ কেজি বস্তা, ২৫ কেজি বস্তা)',
            hi: cat === 'medicine'
                ? '📦 आपको कितने पैक की जरूरत है? (जैसे: 1 kg पैक, 500 ml बोतल)'
                : '📦 पैकिंग साइज क्या है? (जैसे: 50 kg बैग, 25 kg बैग)',
            or: cat === 'medicine'
                ? '📦 ଆପଣ କେତେ ପ୍ୟାକ ଚାହୁଁଛନ୍ତି? (ଯଥା: 1 kg ପ୍ୟାକ, 500 ml ବୋତଲ)'
                : '📦 ପ୍ୟାକିଂ ସାଇଜ କ\'ଣ? (ଯଥା: 50 kg ବ୍ୟାଗ, 25 kg ବ୍ୟାଗ)'
        },
        quantity: {
            en: `📦 How much quantity do you want to ${isSelling ? 'sell' : 'buy'}? You can use: kg, gm, piece, mound, ton, bags (e.g. 1000 kg, 5 mound, 50 pieces, 2 ton)`,
            bn: `📦 কত পরিমাণ ${isSelling ? 'বিক্রি' : 'কিনতে'} চান? আপনি বলতে পারেন: কেজি, গ্রাম, পিস, মন, টন, বস্তা (যেমন: ১০০০ কেজি, ৫ মন, ৫০ পিস, ২ টন)`,
            hi: `📦 आप कितनी मात्रा ${isSelling ? 'बेचना' : 'खरीदना'} चाहते हैं? आप बता सकते हैं: kg, gm, piece, मन, ton, bags (जैसे: 1000 kg, 5 मन, 50 piece, 2 ton)`,
            or: `📦 ଆପଣ କେତେ ପରିମାଣ ${isSelling ? 'ବିକ୍ରି' : 'କିଣିବାକୁ'} ଚାହୁଁଛନ୍ତି? ଆପଣ କୁହନ୍ତୁ: kg, gm, piece, ମଣ, ton, bags (ଯଥା: 1000 kg, 5 ମଣ, 50 piece, 2 ton)`
        },
        unit: {
            en: cat === 'medicine'
                ? '⚖️ What unit? (kg, gm, liter, ml, packs, pieces, bottles)'
                : '⚖️ What unit? Choose from: kg, gm, piece, mound, ton, bags, packs',
            bn: cat === 'medicine'
                ? '⚖️ কোন ইউনিট? (কেজি, গ্রাম, লিটার, মিলি, প্যাক, পিস, বোতল)'
                : '⚖️ কোন ইউনিট? বেছে নিন: কেজি, গ্রাম, পিস, মন, টন, বস্তা, প্যাক',
            hi: cat === 'medicine'
                ? '⚖️ कौन सी इकाई? (kg, gm, लीटर, ml, packs, pieces, बोतल)'
                : '⚖️ कौन सी इकाई? चुनें: kg, gm, piece, मन, ton, bags, packs',
            or: cat === 'medicine'
                ? '⚖️ କେଉଁ ୟୁନିଟ? (kg, gm, liter, ml, packs, pieces, ବୋତଲ)'
                : '⚖️ କେଉଁ ୟୁନିଟ? ବାଛନ୍ତୁ: kg, gm, piece, ମଣ, ton, bags, packs'
        },
        price: {
            // ── SELL flow ──
            // Equipment: generic price (no per-unit wording at all — matches frontend form label t.priceCurrency)
            // Medicine:  generic selling price (no weight unit)
            // Others:    "price per <unit>" (unit = kg by default, or whatever user selected)
            //
            // ── BUY flow ──
            // Equipment: generic budget question (no "per kg")
            // Medicine:  generic budget (no weight unit)
            // Others:    "budget per <unit>"
            en: isSelling
                ? isEquipment
                    ? '💰 What is your selling price? (e.g. ₹5000, ₹12000)'
                    : cat === 'medicine'
                        ? '💰 What is your selling price? (e.g. ₹200, ₹500)'
                        : `💰 What is your price per ${unit}? (e.g. ₹220/${unit}, ₹5000/ton)`
                : isEquipment
                    ? '💰 What is your budget? (e.g. ₹5000, ₹20000)'
                    : cat === 'medicine'
                        ? '💰 What is your budget / price? (e.g. ₹200, ₹500)'
                        : `💰 What is your budget per ${unit}? (e.g. ₹220/kg, ₹2500/bag)`,
            bn: isSelling
                ? isEquipment
                    ? '💰 বিক্রয় মূল্য কত? (যেমন: ₹৫০০০, ₹১২০০০)'
                    : cat === 'medicine'
                        ? '💰 বিক্রয় মূল্য কত? (যেমন: ₹২০০, ₹৫০০)'
                        : `💰 প্রতি ${unit} মূল্য কত? (যেমন: ₹২২০/${unit === 'kg' ? 'কেজি' : unit})`
                : isEquipment
                    ? '💰 আপনার বাজেট কত? (যেমন: ₹৫০০০, ₹২০০০০)'
                    : cat === 'medicine'
                        ? '💰 বাজেট/মূল্য কত? (যেমন: ₹২০০, ₹৫০০)'
                        : `💰 প্রতি ${unit} বাজেট কত? (যেমন: ₹২২০/${unit === 'kg' ? 'কেজি' : unit}, ₹২৫০০/বস্তা)`,
            hi: isSelling
                ? isEquipment
                    ? '💰 विक्रय मूल्य क्या है? (जैसे: ₹5000, ₹12000)'
                    : cat === 'medicine'
                        ? '💰 बिक्री मूल्य कितना है? (जैसे: ₹200, ₹500)'
                        : `💰 प्रति ${unit} कीमत कितनी है? (जैसे: ₹220/${unit})`
                : isEquipment
                    ? '💰 आपका बजट कितना है? (जैसे: ₹5000, ₹20000)'
                    : cat === 'medicine'
                        ? '💰 बजट/मूल्य कितना? (जैसे: ₹200, ₹500)'
                        : `💰 प्रति ${unit} बजट कितना है? (जैसे: ₹220/kg, ₹2500/bag)`,
            or: isSelling
                ? isEquipment
                    ? '💰 ବିକ୍ରୟ ମୂଲ୍ୟ କେତେ? (ଯଥା: ₹5000, ₹12000)'
                    : cat === 'medicine'
                        ? '💰 ବିକ୍ରୀ ମୂଲ୍ୟ କେତେ? (ଯଥା: ₹200, ₹500)'
                        : `💰 ପ୍ରତି ${unit} ମୂଲ୍ୟ କେତେ? (ଯଥା: ₹220/${unit})`
                : isEquipment
                    ? '💰 ଆପଣଙ୍କ ବଜେଟ୍ କେତେ? (ଯଥା: ₹5000, ₹20000)'
                    : cat === 'medicine'
                        ? '💰 ବଜେଟ/ମୂଲ୍ୟ କେତେ? (ଯଥା: ₹200, ₹500)'
                        : `💰 ପ୍ରତି ${unit} ବଜେଟ୍ କେତେ? (ଯଥା: ₹220/kg, ₹2500/bag)`
        },
        mrp: {
            // MRP is always a simple total/unit price — never "per kg" for equipment.
            // Frontend form shows plain "MRP / Original Price" label for all categories.
            en: isEquipment
                ? '🏷️ What is the MRP / Original Price? (e.g. ₹6000, ₹15000) — buyers will see the discount'
                : '🏷️ What is the MRP / Original Price? (e.g. ₹8000) — buyers will see the discount',
            bn: isEquipment
                ? '🏷️ MRP / আসল মূল্য কত? (যেমন: ₹৬০০০, ₹১৫০০০) — ক্রেতারা ছাড় দেখতে পাবেন'
                : '🏷️ MRP / আসল মূল্য কত? (যেমন: ₹৮০০০) — ক্রেতারা ছাড় দেখতে পাবেন',
            hi: isEquipment
                ? '🏷️ MRP / मूल मूल्य क्या है? (जैसे: ₹6000, ₹15000) — खरीदारों को छूट दिखेगी'
                : '🏷️ MRP / मूल मूल्य क्या है? (जैसे: ₹8000) — खरीदारों को छूट दिखेगी',
            or: isEquipment
                ? '🏷️ MRP / ମୂଳ ମୂଲ୍ୟ କେତେ? (ଯଥା: ₹6000, ₹15000) — କ୍ରେତାମାନେ ଛାଡ ଦେଖିବେ'
                : '🏷️ MRP / ମୂଳ ମୂଲ୍ୟ କେତେ? (ଯଥା: ₹8000) — କ୍ରେତାମାନେ ଛାଡ ଦେଖିବେ'
        },
        district: {
            en: `📍 Which state are you ${isSelling ? 'selling' : 'buying'} in? (e.g. West Bengal, Jharkhand, Odisha, Assam, Bihar)`,
            bn: `📍 আপনি কোন রাজ্যে ${isSelling ? 'বিক্রি' : 'কিনতে'} চান? (যেমন: পশ্চিমবঙ্গ, ঝাড়খণ্ড, ওড়িশা)`,
            hi: `📍 आप किस राज्य में ${isSelling ? 'बेचना' : 'खरीदना'} चाहते हैं? (जैसे: पश्चिम बंगाल, झारखंड, ओडिशा)`,
            or: `📍 ଆପଣ କେଉଁ ରାଜ୍ୟରେ ${isSelling ? 'ବିକ୍ରି' : 'କିଣିବାକୁ'} ଚାହୁଁଛନ୍ତି? (ଯଥା: ପଶ୍ଚିମ ବଙ୍ଗ, ଝାଡ଼ଖଣ୍ଡ, ଓଡ଼ିଶା)`
        },
        localDistrict: {
            en: '🗺️ Which district? (e.g. Malda, Purba Medinipur, Cuttack)',
            bn: '🗺️ কোন জেলা? (যেমন: মালদা, পূর্ব মেদিনীপুর, কটক)',
            hi: '🗺️ कौन सा जिला? (जैसे: मालदा, पूर्व मेदिनीपुर, कटक)',
            or: '🗺️ କେଉଁ ଜିଲ୍ଲା? (ଯଥା: ମାଲଦା, ପୂର୍ବ ମେଦିନୀପୁର, କଟକ)'
        },
        policeStation: {
            en: '🏛️ Which police station / block? (e.g. Harishchandrapur, Tamluk)',
            bn: '🏛️ কোন থানা / ব্লক? (যেমন: হরিশ্চন্দ্রপুর, তমলুক)',
            hi: '🏛️ कौन सा थाना / ब्लॉक? (जैसे: हरिश्चंद्रपुर, तमलुक)',
            or: '🏛️ କେଉଁ ଥାନା / ବ୍ଲକ? (ଯଥା: ହରିଶ୍ଚନ୍ଦ୍ରପୁର, ତମଲୁକ)'
        },
        phoneNumber: {
            en: '📱 What is your contact number? (10-digit mobile number)',
            bn: '📱 আপনার যোগাযোগের নম্বর কত? (১০ সংখ্যার মোবাইল নম্বর)',
            hi: '📱 आपका संपर्क नंबर क्या है? (10-अंकीय मोबाइल नंबर)',
            or: '📱 ଆପଣଙ୍କ ଯୋଗାଯୋଗ ନମ୍ବର କ\'ଣ? (10 ଅଙ୍କ ବିଶିଷ୍ଟ ମୋବାଇଲ ନମ୍ବର)'
        },
        additionalRequirement: {
            en: '📝 Any additional requirements? (e.g. fresh only, delivery needed, preferred brand) — or say "no" to skip.',
            bn: '📝 অতিরিক্ত কোনো চাহিদা আছে? (যেমন: তাজা মাছ, ডেলিভারি দরকার) — না থাকলে "না" বলুন।',
            hi: '📝 कोई अतिरिक्त आवश्यकता है? (जैसे: ताजा मछली, डिलीवरी चाहिए) — नहीं हो तो "नहीं" कहें।',
            or: '📝 ଅତିରିକ୍ତ କୌଣସି ଆବଶ୍ୟକତା ଅଛି? (ଯଥା: ତାଜା ମାଛ, ଡେଲିଭରି ଦରକାର) — ନ ଥିଲେ "ନା" କୁହନ୍ତୁ।'
        }
    };

    return (Q[field] || {})[language] || (Q[field] || {}).en || '';
}

/**
 * Handle Marketplace Form Assistant (Creation & Auto-fill)
 */
async function handleMarketplaceFormAssistant(norm, raw, context = {}, user = {}, language = 'en') {
    const normAscii = convertIndicDigitsToAscii(norm);

    // ── Initial state — preserve all context fields ────────────────────────
    const result = {
        actionType: context.actionType || null,
        category: context.category || null,
        productName: context.productName || '',
        // Category-specific
        fishSize: context.fishSize || '',
        feedType: context.feedType || '',
        packingSize: context.packingSize || '',
        medicineType: context.medicineType || '',
        strength: context.strength || '',
        // Common
        quantity: context.quantity || '',
        unit: context.unit || '',
        price: context.price || '',
        mrp: context.mrp || '',
        district: context.district || user?.district || '',
        localDistrict: context.localDistrict || user?.localDistrict || '',
        policeStation: context.policeStation || user?.policeStation || '',
        phoneNumber: context.phoneNumber || user?.phone || '',
        additionalRequirement: context.additionalRequirement || '',
        title: context.title || '',
        description: context.description || '',
        isComplete: false,
        missingFields: [],
        nextQuestion: null,
        nextField: null
    };

    if (!norm) return await formatFormResponse(result, user, language);

    const activeField = context.nextField;

    // Define unitPattern at function scope for reuse across extraction sections
    const unitPattern = '(kg|kilo|kilogram|kilograms|gm|gram|grams|piece|pieces|pcs|pc|mound|mounds|mon|maund|ton|tons|bag|bags|pack|packs|quintal|liter|litre|liters|litres|ml|milliliter|millilitre|bottle|bottles|কেজি|গ্রাম|পিস|টা|টি|টন|বস্তা|মন|লিটার|মিলি|বোতল|কিলো|কিলোগ্রাম|প্যাক|প্যাকেট|ব্যাগ)';

    // ─── 00. (Groq removed — deterministic extraction handles all fields below) ──

    // ─── 0. CORRECTION HANDLING ───────────────────────────────────────────
    let isCorrection = false;

    // Correcting Quantity
    const qtyChangeMatch = normAscii.match(/(?:change|set|update|actually\b|modify)?\s*(?:qty|quantity|amount)\s*(?:to|is|=)?\s*(\d+(?:\.\d+)?)\s*(kg|kilo|kilogram|kilograms|gm|gram|grams|piece|pieces|pcs|pc|mound|mounds|mon|maund|ton|tons|bag|bags|pack|packs|quintal|কেজি|গ্রাম|পিস|টন|বস্তা|মন)?/i);
    if (qtyChangeMatch) {
        result.quantity = qtyChangeMatch[1];
        if (qtyChangeMatch[2]) result.unit = normalizeUnit(qtyChangeMatch[2]);
        isCorrection = true;
    }

    // Correcting Price / Budget
    const priceChangeMatch = normAscii.match(/(?:change|set|update|actually\b|modify)?\s*(?:price|budget|rate|selling\s+price)\s*(?:to|is|=)?\s*(?:rs\.?|₹|taka|inr|rupees?|rupiya|rupay|টাকা|रुपये)?\s*(\d+(?:\.\d+)?)/i) ||
                             normAscii.match(/^(?:₹|rs\.?)?\s*(\d+(?:\.\d+)?)\s*(?:rs\.?|₹|rupees?|taka|টাকা|रुपये)?$/i) ||
                             normAscii.match(/^(?:price|budget)\s+(?:is\s+)?(\d+(?:\.\d+)?)$/i);
    if (priceChangeMatch && activeField === 'price') {
        const digitsOnly = normAscii.replace(/\s+/g, '');
        const looksLikePhone = /^(?:\+91)?[6-9]\d{9}$/.test(digitsOnly);
        if (!looksLikePhone) {
            result.price = priceChangeMatch[1];
            isCorrection = true;
        }
    }

    // Direct state correction
    const stateList = ["West Bengal", "Jharkhand", "Assam", "Odisha", "Bihar"];
    for (const st of stateList) {
        if (norm.includes(`state is ${st.toLowerCase()}`) || norm.includes(`state to ${st.toLowerCase()}`)) {
            result.district = st;
            isCorrection = true;
        }
    }

    // ─── 1. ACTION TYPE ───────────────────────────────────────────────────
    const buyingKw = [
        'buy', 'buying', 'need', 'require', 'requirement', 'purchase', 'kinte', 'kinbo', 'lagbe', 'chai', 'dorkar', 'khared', 'khareed',
        'ক্রয়', 'কিনতে', 'কিনব', 'ক্রয় পোস্ট', 'দরকার', 'লাগবে', 'চাই', 'কেনা',
        'खरीदना', 'खरीद', 'चाहिए', 'क्रय', 'खरीदना है', 'खरीदूंगा', 'खरीदनी',
        'କିଣିବା', 'କ୍ରୟ', 'ଦରକାର'
    ];
    const sellingKw = [
        'sell', 'selling', 'sale', 'sales', 'offer', 'listing', 'list', 'bechna', 'bechbo', 'bikri', 'bikroy', 'bechne', 'bechunga',
        'sail', 'sailing', // STT homophone for sell/selling
        'বিক্রয়', 'বিক্রি', 'বেচবো', 'বিক্রয় তালিকা', 'বেচা', 'বিক্রি করতে', 'তালিকা', 'বেচব', 'তালিকা তৈরি', 'বেচতে',
        'बेचना', 'बिक्री', 'विक्रय', 'बिक्री सूची', 'बेचना है', 'बेचूंगा',
        'ବିକ୍ରୟ', 'ବିକ୍ରି', 'ବିକ୍ରି ତାଲିକା'
    ];

    if (!result.actionType) {
        let isBuying = buyingKw.some(k => norm.includes(k));
        let isSelling = sellingKw.some(k => norm.includes(k));

        let detectedMode = null;
        let confidence = 0;
        let classificationMethod = 'none';

        if (isBuying && !isSelling) {
            detectedMode = 'buying';
            confidence = 0.98;
            classificationMethod = 'keyword-buying';
        } else if (isSelling && !isBuying) {
            detectedMode = 'selling';
            confidence = norm.includes('sail') ? 0.95 : 0.98;
            classificationMethod = norm.includes('sail') ? 'context-aware-homophone' : 'keyword-selling';
        } else if (isBuying && isSelling) {
            const firstBuyIdx = Math.min(...buyingKw.map(k => norm.indexOf(k)).filter(i => i !== -1));
            const firstSellIdx = Math.min(...sellingKw.map(k => norm.indexOf(k)).filter(i => i !== -1));
            detectedMode = firstBuyIdx < firstSellIdx ? 'buying' : 'selling';
            confidence = 0.90;
            classificationMethod = 'keyword-positional';
        }

        if (detectedMode) {
            result.actionType = detectedMode;
            console.log('[Marketplace Mode Detection]', {
                rawTranscript: raw,
                normalizedTranscript: norm,
                detectedMode,
                confidence,
                classificationMethod
            });
        } else if (activeField === 'actionType') {
            console.log('[Marketplace Mode Detection]', {
                rawTranscript: raw,
                normalizedTranscript: norm,
                detectedMode: null,
                confidence: 0.25,
                classificationMethod: 'unrecognized'
            });
        }
    }

    // ─── 2. CATEGORY ──────────────────────────────────────────────────────
    const categoryKeywords = {
        Equipment: ['equipment', 'aerator', 'pump', 'net', 'feeder', 'generator', 'blower', 'paddle', 'motor', 'tester', 'meter', 'machine', 'tank', 'যন্ত্রপাতি', 'উপকরণ', 'পাম্প', 'জাল', 'মোটর', 'মেশিন', 'उपकरण', 'पंप', 'जाल', 'मोटर', 'मशीन', 'ଉପକରଣ', 'ଯନ୍ତ୍ରପାତି', 'ପମ୍ପ', 'ଜାଲ', 'ମୋଟର', 'ମେସିନ୍'],
        Feed: ['feed', 'khabar', 'dana', 'pre-starter', 'prestarter', 'starter', 'grower', 'finisher', 'pellet', 'খাবার', 'চারা', 'চারাখাবার', 'खाना', 'चारा', 'ଖାଦ୍ୟ'],
        Medicine: ['medicine', 'dawa', 'probiotic', 'antibiotic', 'c-pack', 'cpack', 'cifax', 'potassium', 'powder', 'liquid', 'tablet', 'capsule', 'ওষুধ', 'দাওয়া', 'দবাই', 'दवा', 'ঔষধ', 'ଔଷଧ'],
        Spawn: ['spawn', 'renu', 'রেণু', 'पिला', 'ରେଣୁ'],
        Fingerling: ['fingerling', 'chara', 'seed', 'পোনা', 'बीज', 'ପୋନା'],
        Fish: ['rohu', 'rui', 'katla', 'catla', 'fish', 'mach', 'মাছ', 'মাচ', 'মাছের', 'मछली', 'ମାଛ', 'mrigal', 'pangas', 'pangash', 'tilapia', 'koi', 'singhi', 'magur', 'silver carp', 'grass carp', 'common carp', 'shrimp', 'prawn']
    };

    if (!result.category) {
        for (const [cat, kws] of Object.entries(categoryKeywords)) {
            if (kws.some(k => norm.includes(k))) {
                // Only allow the 6 supported categories
                if (cat === 'Fish' || cat === 'Spawn' || cat === 'Fingerling' || cat === 'Feed' || cat === 'Medicine' || cat === 'Equipment') {
                    result.category = cat;
                } else {
                    // Unsupported category — ignore, will re-ask
                }
                break;
            }
        }
        if (!result.category && activeField === 'category') {
            const catMap = {
                'fish': 'Fish', 'মাছ': 'Fish', 'मछली': 'Fish', 'ମାଛ': 'Fish',
                '1': 'Fish', 'one': 'Fish',
                'spawn': 'Spawn', 'renu': 'Spawn', 'রেণু': 'Spawn', 'রেণু পোনা': 'Spawn', 'ରେଣୁ': 'Spawn',
                '2': 'Spawn', 'two': 'Spawn',
                'fingerling': 'Fingerling', 'chara': 'Fingerling', 'চারা': 'Fingerling', 'পোনা': 'Fingerling', 'ପୋନା': 'Fingerling',
                '3': 'Fingerling', 'three': 'Fingerling',
                'feed': 'Feed', 'khabar': 'Feed', 'dana': 'Feed', 'খাবার': 'Feed', 'খাদ্য': 'Feed', 'चारा': 'Feed', 'খাদ्य': 'Feed', 'ଖାଦ୍ୟ': 'Feed',
                '4': 'Feed', 'four': 'Feed',
                'medicine': 'Medicine', 'dawa': 'Medicine', 'ঔষধ': 'Medicine', 'दवा': 'Medicine', 'ଔଷଧ': 'Medicine',
                '5': 'Medicine', 'five': 'Medicine',
                'equipment': 'Equipment', 'machinery': 'Equipment', 'যন্ত্রপাতি': 'Equipment', 'उपकरण': 'Equipment', 'ଉପକରଣ': 'Equipment',
                '6': 'Equipment', 'six': 'Equipment'
            };
            for (const [k, v] of Object.entries(catMap)) {
                if (norm.includes(k)) { result.category = v; break; }
            }
            // Default to Fish if still not matched
            if (!result.category) result.category = 'Fish';
        }
    }

    const catLower = (result.category || '').toLowerCase();

    // ─── 3. PRODUCT NAME ──────────────────────────────────────────────────
    if (!result.productName) {
        if (activeField === 'productName') {
            // Capture the full answer as product name
            result.productName = raw.charAt(0).toUpperCase() + raw.slice(1);
        } else {
            // Try to find known fish names
            const fishNames = ['rohu', 'rui', 'katla', 'catla', 'mrigal', 'pangas', 'pangash', 'tilapia', 'koi', 'singhi', 'magur', 'silver carp', 'grass carp', 'common carp', 'shrimp', 'prawn'];
            for (const f of fishNames) {
                if (norm.includes(f)) {
                    result.productName = f.charAt(0).toUpperCase() + f.slice(1);
                    if (!result.category) result.category = 'Fish';
                    break;
                }
            }
            // Equipment names — don't use generic intent phrases as product names
            if (!result.productName && catLower === 'equipment') {
                const equipNames = ['aerator', 'pump', 'net', 'feeder', 'generator', 'blower', 'paddle wheel', 'motor', 'water tester', 'ph meter', 'do meter', 'machine', 'tank', 'filter'];
                for (const eq of equipNames) {
                    if (norm.includes(eq)) {
                        result.productName = eq.replace(/\b\w/g, c => c.toUpperCase());
                        break;
                    }
                }
            }
            // Feed type names that double as product name
            if (!result.productName && catLower === 'feed') {
                const feedTypeMatch = norm.match(/\b(pre-?starter|starter|grower|finisher)\b/i);
                if (feedTypeMatch) {
                    const ft = feedTypeMatch[1].charAt(0).toUpperCase() + feedTypeMatch[1].slice(1).replace('-', '-');
                    result.feedType = result.feedType || ft;
                    result.productName = result.productName || `${ft} Fish Feed`;
                }
            }
            // Medicine names
            if (!result.productName && catLower === 'medicine') {
                const medMatch = norm.match(/\b(c-?pack|cifax|potassium permanganate|probiotic|antibiotic)\b/i);
                if (medMatch) {
                    result.productName = medMatch[1].toUpperCase().replace(/\b\w/g, c => c.toUpperCase());
                }
            }
        }
    }

    // ─── 4. FISH SIZE (fish category only) ───────────────────────────────
    if (catLower === 'fish' && !result.fishSize) {
        // Patterns: "2-3 kg", "2 to 3 kg per piece", "500g each", "2kg each"
        const fishSizeMatch = normAscii.match(/(\d+(?:\.\d+)?)\s*(?:to|-)\s*(\d+(?:\.\d+)?)\s*(kg|gm|g|gram)\s*(?:per\s*)?(?:piece|pcs|pc|each|টি|piece)?/i);
        if (fishSizeMatch) {
            result.fishSize = `${fishSizeMatch[1]}-${fishSizeMatch[2]} ${normalizeUnit(fishSizeMatch[3])}/piece`;
        } else {
            const singleSizeMatch = normAscii.match(/(\d+(?:\.\d+)?)\s*(kg|gm|g|gram)\s*(?:per\s*)?(?:piece|pcs|pc|each|টি)?/i);
            if (singleSizeMatch && !normAscii.match(/\d+\s*(kg|gm)\s*(bags?|packs?|pieces?)/i)) {
                result.fishSize = `${singleSizeMatch[1]} ${normalizeUnit(singleSizeMatch[2])}/piece`;
            }
        }
        if (!result.fishSize && activeField === 'fishSize') {
            result.fishSize = raw.trim();
        }
    }

    // ─── 5. FEED TYPE (feed category only) ───────────────────────────────
    if (catLower === 'feed' && !result.feedType) {
        const feedTypeMatch = norm.match(/\b(pre-?starter|prestarter|starter|grower|finisher)\b/i);
        if (feedTypeMatch) {
            const ft = feedTypeMatch[1].replace('-', '-').replace(/\b\w/g, c => c.toUpperCase());
            result.feedType = ft;
        } else if (activeField === 'feedType') {
            result.feedType = raw.trim();
        }
    }

    // ─── 6. PACKING SIZE (feed & medicine) ───────────────────────────────
    if ((catLower === 'feed' || catLower === 'medicine') && !result.packingSize) {
        // Patterns: "50 kg bag", "1 kg pack", "500 ml bottle", "50kg/bag"
        const packMatch = normAscii.match(/(\d+(?:\.\d+)?)\s*(kg|gm|g|ml|liter|litre|l)\s*(?:per\s*)?(?:bag|bags|pack|packs|bottle|packet|বস্তা|প্যাক)/i);
        if (packMatch) {
            const packUnit = packMatch[3] || packMatch[4] || 'bag';
            result.packingSize = `${packMatch[1]} ${packMatch[2]}/${packUnit.replace(/s$/, '')}`;
        } else if (activeField === 'packingSize') {
            result.packingSize = raw.trim();
        }
    }

    // ─── 7. MEDICINE TYPE (medicine category) ────────────────────────────
    if (catLower === 'medicine' && !result.medicineType) {
        const medTypeMatch = norm.match(/\b(powder|liquid|tablet|tablets|capsule|capsules|gel|suspension)\b/i);
        if (medTypeMatch) {
            result.medicineType = medTypeMatch[1].charAt(0).toUpperCase() + medTypeMatch[1].slice(1);
        } else if (activeField === 'medicineType') {
            result.medicineType = raw.trim();
        }
    }

    // ─── 8. STRENGTH (medicine, optional) ────────────────────────────────
    if (catLower === 'medicine' && !result.strength) {
        const strengthMatch = normAscii.match(/(\d+(?:\.\d+)?)\s*(mg|ml|mcg|iu|%)/i);
        if (strengthMatch) {
            result.strength = `${strengthMatch[1]} ${strengthMatch[2]}`;
        } else if (activeField === 'strength') {
            result.strength = raw.trim();
        }
    }

    // ─── 9. QUANTITY & UNIT ───────────────────────────────────────────────
    //
    // STAGE-AWARE PRIORITY:
    //  • When activeField === 'quantity'  → run quantity extractor, write to quantity/unit.
    //  • When activeField is a PRICE field ('price'|'mrp')  → do NOT run the quantity
    //    extractor at all.  A bare "200" means price, not quantity.
    //  • Outside any specific stage  → only extract quantity if a UNIT word is present,
    //    so that a bare number isn't stolen from the price field.
    //
    const PRICE_FIELDS = new Set(['price', 'mrp']);

    if (activeField === 'quantity') {
        // Stage is explicitly quantity — multilingual extractor has full authority
        const mqResult = extractMultilingualQuantityUnit(raw, language);
        if (mqResult.quantity !== null) {
            result.quantity = mqResult.quantity;
            if (mqResult.unit) result.unit = mqResult.unit;
        }
    } else if (!PRICE_FIELDS.has(activeField)) {
        // Not a price stage — safe to attempt quantity extraction
        // General extraction from ASCII text (requires an explicit unit token)
        const qtyMatchExt = new RegExp(`(\\d+(?:\\.\\d+)?)\\s*${unitPattern}`, 'i').exec(normAscii);
        if (qtyMatchExt) {
            if (!result.quantity) result.quantity = qtyMatchExt[1];
            if (!result.unit)     result.unit     = normalizeUnit(qtyMatchExt[2]);
        } else if (!result.quantity) {
            // Multilingual fallback — only accept if a unit was also found
            // (prevents bare numbers from being claimed as quantity)
            const mqFallback = extractMultilingualQuantityUnit(raw, language);
            if (mqFallback.quantity !== null && mqFallback.unit) {
                result.quantity = mqFallback.quantity;
                result.unit     = mqFallback.unit;
            }
        }
    }

    // Unit if asked explicitly
    if (!result.unit && activeField === 'unit') {
        const u = normalizeUnit(norm) || normalizeUnit(raw.toLowerCase().trim());
        if (u) result.unit = u;
    }

    // ─── 10. PRICE / BUDGET & MRP EXTRACTION ─────────────────────────────────
    //
    // STAGE-AWARE PRIORITY:
    //   activeField === 'price' → write ONLY to result.price  (sellingPrice / budget)
    //   activeField === 'mrp'   → write ONLY to result.mrp
    //   No stage               → only match when an explicit price-context keyword is present
    //
    // The two fields MUST NEVER overwrite each other.
    //
    // Multi-value sentences ("200 selling price and 300 MRP") are handled first so that
    // both fields can be captured in a single turn regardless of the active field.
    //

    // ── Multi-field: explicit selling-price + MRP in same utterance ──
    const multiPriceRe = /(?:sell(?:ing)?\s*(?:price|rate)|price|दाम|দাম|मूल्य|মূল্য)\s*[:=is]*\s*(?:₹|rs\.?|inr|টাকা|रुपये|rupees?|rupiya|rupaye)?\s*(\d+(?:\.\d+)?).*?(?:mrp|original price|market price|list price|আসল মূল্য|MRP)\s*[:=is]*\s*(?:₹|rs\.?|inr|টাকা|रुपये|rupees?|rupiya|rupaye)?\s*(\d+(?:\.\d+)?)/i;
    const multiPriceMatch = normAscii.match(multiPriceRe);
    if (multiPriceMatch) {
        if (!result.price) result.price = multiPriceMatch[1];
        if (!result.mrp)   result.mrp   = multiPriceMatch[2];
        console.log('[Marketplace Price Extraction] rawTranscript=%j activeField=multi-field extractedPrice=%s extractedMRP=%s method=multi-field-regex',
            raw, result.price, result.mrp);
    }

    // ── Multi-field reverse order: MRP first, then selling price ──
    const multiPriceRe2 = /(?:mrp|original price|market price|list price|আসল মূল্য)\s*[:=is]*\s*(?:₹|rs\.?|inr|টাকা|रुपये|rupees?|rupiya|rupaye)?\s*(\d+(?:\.\d+)?).*?(?:sell(?:ing)?\s*(?:price|rate)|price|দাম|দাম|मूल्य|মূল্য)\s*[:=is]*\s*(?:₹|rs\.?|inr|টাকা|रुपये|rupees?|rupiya|rupaye)?\s*(\d+(?:\.\d+)?)/i;
    const multiPriceMatch2 = normAscii.match(multiPriceRe2);
    if (multiPriceMatch2) {
        if (!result.mrp)   result.mrp   = multiPriceMatch2[1];
        if (!result.price) result.price = multiPriceMatch2[2];
        console.log('[Marketplace Price Extraction] rawTranscript=%j activeField=multi-field-reverse extractedPrice=%s extractedMRP=%s method=multi-field-reverse-regex',
            raw, result.price, result.mrp);
    }

    const hasMultiPriceMatch = Boolean(multiPriceMatch || multiPriceMatch2);

    // ── Stage-aware: PRICE / BUDGET (activeField === 'price') ──
    // This runs BEFORE the MRP block so that a bare "200" in the price stage
    // is never accidentally absorbed by the MRP extractor.
    if (activeField === 'price' && !hasMultiPriceMatch) {
        const digitsOnlyForPhone = normAscii.replace(/\s+/g, '');
        const looksLikePhone = /^(?:\+91)?[6-9]\d{9}$/.test(digitsOnlyForPhone);
        if (!looksLikePhone) {
            const priceExt = extractPriceAmount(raw, language, 'price');
            if (priceExt.success && priceExt.amount) {
                result.price = priceExt.amount;
                console.log(
                    '[Marketplace Price Extraction]\n' +
                    '  rawTranscript=%j\n' +
                    '  normalizedTranscript=%j\n' +
                    '  activeField=price\n' +
                    '  extractedAmount=%s\n' +
                    '  currencyDetected=%s\n' +
                    '  confidence=%s\n' +
                    '  method=%s',
                    raw, norm,
                    priceExt.amount, priceExt.currency,
                    priceExt.confidence, priceExt.method
                );
            } else {
                console.log('[Marketplace Price Extraction] activeField=price extraction_failed rawTranscript=%j', raw);
            }
        }
    }

    // ── Stage-aware: MRP (activeField === 'mrp') ──
    if (activeField === 'mrp' && !hasMultiPriceMatch) {
        const digitsOnlyForPhone = normAscii.replace(/\s+/g, '');
        const looksLikePhone = /^(?:\+91)?[6-9]\d{9}$/.test(digitsOnlyForPhone);
        if (!looksLikePhone) {
            const mrpExt = extractPriceAmount(raw, language, 'mrp');
            if (mrpExt.success && mrpExt.amount) {
                result.mrp = mrpExt.amount;
                console.log(
                    '[Marketplace Price Extraction]\n' +
                    '  rawTranscript=%j\n' +
                    '  normalizedTranscript=%j\n' +
                    '  activeField=mrp\n' +
                    '  extractedAmount=%s\n' +
                    '  currencyDetected=%s\n' +
                    '  confidence=%s\n' +
                    '  method=%s',
                    raw, norm,
                    mrpExt.amount, mrpExt.currency,
                    mrpExt.confidence, mrpExt.method
                );
            } else {
                console.log('[Marketplace Price Extraction] activeField=mrp extraction_failed rawTranscript=%j', raw);
            }
        }
    }

    // ── Non-stage MRP fallback: only when MRP keyword is explicit ──
    if (!result.mrp && activeField !== 'mrp') {
        const mrpRegex = /(?:mrp|original price|market price|list price)\s*(?:is|to|:|=)?\s*(?:rs\.?|₹|taka|inr|টাকা|रुपये|ଟଙ୍କା)?\s*(\d+(?:\.\d+)?)/i;
        const mrpMatchExt = normAscii.match(mrpRegex);
        if (mrpMatchExt) {
            result.mrp = mrpMatchExt[1];
        }
    }

    // ── Non-stage price fallback: only when a price-context keyword is present ──
    if (!result.price && activeField !== 'price') {
        const hasPriceCtxWord = /(?:price|rate|cost|budget|দাম|দর|মূল্য|রেট|রেট|रेट|कीमत|भाव|₹|rs\.?|rupees?|rupiya|rupay|টাকা|रुपये)/iu.test(raw);
        if (hasPriceCtxWord) {
            // Strip any already-extracted MRP portion to avoid bleeding
            let normAsciiForPrice = normAscii;
            const mrpPortion = normAscii.match(/(?:mrp|original price)\s*[:=]?\s*\d+(?:\.\d+)?/i);
            if (mrpPortion) normAsciiForPrice = normAscii.replace(mrpPortion[0], '');
            const priceExtFallback = extractPriceAmount(normAsciiForPrice, language, null);
            if (priceExtFallback.success && priceExtFallback.amount) {
                result.price = priceExtFallback.amount;
            }
        }
    }

    // ─── 11. PHONE NUMBER ─────────────────────────────────────────────────
    const phoneMatchExt = normAscii.replace(/\s+/g, '').match(/(?:\+91)?([6-9]\d{9})/);
    if (phoneMatchExt) {
        result.phoneNumber = phoneMatchExt[1];
    } else if (activeField === 'phoneNumber') {
        const digitsOnly = normAscii.replace(/\D/g, '');
        if (digitsOnly.length === 10) result.phoneNumber = digitsOnly;
    }

    // ─── 12. LOCATION ─────────────────────────────────────────────────────
    for (const state of ALL_STATES) {
        if (norm.includes(normalize(state))) { result.district = state; break; }
    }
    if (norm.includes('west bengal') || norm.includes('পশ্চিমবঙ্গ') || norm.includes('पश्चिम बंगाल')) result.district = 'West Bengal';
    else if (norm.includes('odisha') || norm.includes('ଓଡ଼ିଶା') || norm.includes('ओडिशा')) result.district = 'Odisha';
    else if (norm.includes('assam') || norm.includes('আসাম') || norm.includes('असम')) result.district = 'Assam';
    else if (norm.includes('bihar') || norm.includes('বিহার') || norm.includes('बिहार')) result.district = 'Bihar';
    else if (norm.includes('jharkhand') || norm.includes('ঝাড়খণ্ড') || norm.includes('झारखंड')) result.district = 'Jharkhand';

    if (!result.district && activeField === 'district') {
        for (const state of ALL_STATES) {
            if (norm.includes(state.toLowerCase()) || state.toLowerCase().includes(norm)) {
                result.district = state; break;
            }
        }
    }

    if (!result.localDistrict && activeField === 'localDistrict') {
        result.localDistrict = raw.replace(/district/i, '').trim();
    }

    if (!result.policeStation && activeField === 'policeStation') {
        result.policeStation = raw.trim();
    }

    // ─── 13. ADDITIONAL REQUIREMENT ───────────────────────────────────────
    if (activeField === 'additionalRequirement') {
        // "no", "none", "skip", "নেই" etc. → set empty string to mark as answered
        const skipPhrases = ['no', 'none', 'skip', 'nope', 'nothing', 'না', 'নেই', 'নাহ', 'नहीं', 'ନାହିଁ'];
        if (skipPhrases.some(s => norm === s || norm.includes(s))) {
            result.additionalRequirement = '';
        } else {
            result.additionalRequirement = raw.trim();
        }
        // Mark as explicitly answered by setting a sentinel if empty
        result._additionalRequirementAnswered = true;
    }

    // ─── 14. FALLBACK PRODUCT NAME ─────────────────────────────────────────
    // NOTE: Do NOT apply fallback when activeField is 'category' or 'actionType'.
    // Those steps collect category/intent keywords (e.g. "मछली" = fish, "বিক্রি" = sell)
    // which would otherwise be mistaken as the product name.
    const _categoryAnsweringFields = new Set(['actionType', 'category']);
    if (!result.productName && result.category && activeField !== 'productName' && !_categoryAnsweringFields.has(activeField)) {
        let cleaned = norm
            .replace(/(?:\+91[\s-]?)?[6-9]\d{9}/g, '')
            .replace(new RegExp(`\\d+(?:\\.\\d+)?\\s*${unitPattern}`, 'gi'), '')
            .replace(/(?:rs\.?|₹|taka|inr|price|budget|rate|mullo|dam|টাকা|रुपये|ଟଙ୍କା|মূল্য|দাম)\s*[:=]?\s*\d+(?:\.\d+)?/gi, '')
            .replace(/\s+/g, ' ')
            .trim();
        if (cleaned.length > 2 && !cleaned.match(/^\d/)) {
            result.productName = cleaned.split(' ').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
        }
    }

    // ─── 15. VALIDATION FEEDBACK ──────────────────────────────────────────
    if (activeField === 'quantity' && norm && !result.quantity) {
        // Do NOT repeat the quantity error if the user gave a number word without a unit.
        // (The multilingual extractor already ran above; if it failed it's truly unrecognised.)
        const fb = {
            en: 'Please specify a valid quantity with a unit. You can use: kg, gm, piece, mound, ton, bags (e.g. 1000 kg, 5 mound, 50 pieces, 2 ton)',
            bn: 'দয়া করে পরিমাণ ও একক বলুন। আপনি বলতে পারেন: কেজি, গ্রাম, পিস, মন, টন, বস্তা (যেমন: ১০০০ কেজি, ৫ মন, ৫০ পিস)',
            hi: 'कृपया सही मात्रा और इकाई बताएं। आप बता सकते हैं: kg, gm, piece, मन, ton, bags (जैसे: 1000 kg, 5 मन, 50 piece)',
            or: 'ଦୟାକରି ସଠିକ ପରିମାଣ ଓ ୟୁନିଟ କୁହନ୍ତୁ। ଆପଣ କୁହନ୍ତୁ: kg, gm, piece, ମଣ, ton, bags (ଯଥା: 1000 kg, 5 ମଣ, 50 piece)'
        }[language];
        return { type: 'guided_creation', intent: 'marketplace_form', reply: fb, extractedData: { ...result, nextField: activeField } };
    }

    // If quantity was captured but unit is still missing — ask only for unit, do NOT repeat quantity question
    if (activeField === 'quantity' && result.quantity && !result.unit) {
        // Advance nextField to 'unit' so the next question is unit-specific
        // (formatFormResponse will pick it up via getNextMissingField)
        // No action needed here; the flow continues to formatFormResponse naturally.
    }

    if (activeField === 'price' && norm && !result.price) {
        const fb = {
            en: 'Please specify a price/budget amount. (e.g. 220, 2500)',
            bn: 'দয়া করে মূল্য/বাজেট বলুন। (যেমন: ২২০, ২৫০০)',
            hi: 'कृपया मूल्य/बजट बताएं। (जैसे: 220, 2500)',
            or: 'ଦୟାକରି ମୂଲ୍ୟ/ବଜେଟ ଉଲ୍ଲେଖ କରନ୍ତୁ। (ଯଥା: 220, 2500)'
        }[language];
        return { type: 'guided_creation', intent: 'marketplace_form', reply: fb, extractedData: { ...result, nextField: activeField } };
    }

    if (activeField === 'phoneNumber' && norm) {
        const digitsOnly = normAscii.replace(/\D/g, '');
        if (digitsOnly.length > 0 && digitsOnly.length !== 10) {
            const fb = {
                en: 'Please provide a valid 10-digit mobile number.',
                bn: 'দয়া করে সঠিক ১০ সংখ্যার মোবাইল নম্বর দিন।',
                hi: 'कृपया सही 10-अंकीय मोबाइल नंबर दें।',
                or: 'ଦୟାକରି ସଠିକ 10-ଅଙ୍କ ବିଶିଷ୍ଟ ମୋବାଇଲ ନମ୍ବର ଦିଅନ୍ତୁ।'
            }[language];
            return { type: 'guided_creation', intent: 'marketplace_form', reply: fb, extractedData: { ...result, nextField: activeField } };
        }
    }

    return formatFormResponse(result, user, language);
}

function normalizeUnit(unitStr) {
    if (!unitStr) return '';
    const u = unitStr.toLowerCase().trim();
    // ── kg ──
    if ([
        'kg', 'kilo', 'kilogram', 'kilograms', 'kilos',
        'কেজি', 'কিলো', 'কিলোগ্রাম',           // Bengali
        'किलो', 'किलोग्राम', 'किलोग्रॅम',        // Hindi
        'କେଜି', 'କିଲୋ', 'କିଲୋଗ୍ରାମ'             // Odia
    ].includes(u)) return 'kg';
    // ── gm ──
    if ([
        'gm', 'gram', 'grams', 'g',
        'গ্রাম', 'গ্রামের',                        // Bengali
        'ग्राम',                                   // Hindi
        'ଗ୍ରାମ'                                    // Odia
    ].includes(u)) return 'gm';
    // ── pieces ──
    if ([
        'piece', 'pieces', 'pc', 'pcs',
        'টি', 'টা', 'পিস',                        // Bengali
        'पीस', 'टुकड़ा',                           // Hindi
        'ପିସ', 'ଟି'                               // Odia
    ].includes(u)) return 'pieces';
    // ── mound ──
    if ([
        'mound', 'mounds', 'mon', 'maund',
        'মন',                                      // Bengali
        'मन',                                      // Hindi
        'ମଣ'                                       // Odia
    ].includes(u)) return 'mound';
    // ── ton ──
    if ([
        'ton', 'tons',
        'টন',                                      // Bengali
        'टन',                                      // Hindi
        'ଟନ', 'ଟନ୍'                               // Odia
    ].includes(u)) return 'ton';
    // ── bags ──
    if ([
        'bag', 'bags',
        'বস্তা', 'ব্যাগ',                          // Bengali
        'बस्ता', 'बोरा', 'बैग',                    // Hindi
        'बैस', 'बैग्स',                             // STT phonetic variants (बैस = bags, बैग्स = bags)
        'ବସ୍ତା', 'ବ୍ୟାଗ'                           // Odia
    ].includes(u)) return 'bags';
    // ── packs ──
    if ([
        'pack', 'packs', 'packet', 'packets',
        'প্যাক', 'প্যাকেট',                        // Bengali
        'पैक', 'पैकेट',                            // Hindi
        'ପ୍ୟାକ'                                    // Odia
    ].includes(u)) return 'packs';
    // ── quintal ──
    if (['quintal', 'quintals', 'কুইন্টাল', 'क्विंटल'].includes(u)) return 'quintal';
    // ── liter ──
    if ([
        'liter', 'litre', 'liters', 'litres', 'l',
        'লিটার',                                   // Bengali
        'लीटर', 'लिटर',                            // Hindi
        'ଲିଟର'                                     // Odia
    ].includes(u)) return 'liter';
    // ── ml ──
    if ([
        'ml', 'milliliter', 'millilitre', 'milliliters', 'millilitres', 'milli',
        'মিলি', 'মিলিলিটার',                       // Bengali
        'मिली', 'मिलीलिटर',                        // Hindi
        'ମିଲି'                                     // Odia
    ].includes(u)) return 'ml';
    // ── bottles ──
    if ([
        'bottle', 'bottles',
        'বোতল', 'বোতলে',                           // Bengali
        'बोतल',                                    // Hindi
        'ବୋତଲ'                                     // Odia
    ].includes(u)) return 'bottles';
    return u;
}

/**
 * Determine which guided field sequence to use based on action + category
 */
function getNextMissingField(result) {
    const actionType = result.actionType;
    const catLower = (result.category || '').toLowerCase();
    const isEquipmentSelling = actionType === 'selling' && catLower === 'equipment';

    if (!actionType) return 'actionType';
    if (!result.category) return 'category';
    if (!result.productName) return 'productName';

    // ── Simplified flow for Fish, Spawn, Fingerling, Feed ──
    if (isSimpleCategory(catLower)) {
        if (!result.quantity) return 'quantity';
        if (!result.unit) return 'unit';
        if (!result.price) return 'price';
        // MRP is only collected for SELLING, not buying
        if (actionType !== 'buying' && !result.mrp) return 'mrp';
        if (!result.district) return 'district';
        if (!result.localDistrict) return 'localDistrict';
        if (!result.policeStation) return 'policeStation';
        if (!result.phoneNumber) return 'phoneNumber';
        return null; // Done
    }

    if (actionType === 'buying') {
        // Fish-specific
        if (catLower === 'fish') {
            if (!result.fishSize) return 'fishSize';
        }
        // Feed-specific
        if (catLower === 'feed') {
            if (!result.feedType) return 'feedType';
            if (!result.packingSize) return 'packingSize';
        }
        // Medicine-specific
        if (catLower === 'medicine') {
            if (!result.packingSize) return 'packingSize';
        }
    }

    // Equipment selling: skip quantity/unit — go straight to price then mrp
    if (!isEquipmentSelling) {
        if (!result.quantity) return 'quantity';
        if (!result.unit) return 'unit';
    }
    if (!result.price) return 'price';
    // MRP required for all selling flows
    if (actionType === 'selling' && !result.mrp) return 'mrp';
    if (!result.district) return 'district';
    if (!result.localDistrict) return 'localDistrict';
    if (!result.policeStation) return 'policeStation';
    if (!result.phoneNumber) return 'phoneNumber';

    // Additional requirement — only for buying flow
    if (actionType === 'buying' && !result._additionalRequirementAnswered) return 'additionalRequirement';

    return null; // All done
}

async function formatFormResponse(result, user, language) {
    // Determine missing fields for display
    const missing = [];
    if (!result.actionType) missing.push('actionType');
    if (!result.category) missing.push('category');
    if (!result.productName) missing.push('productName');

    const catLower = (result.category || '').toLowerCase();

    // Simplified flow for Fish, Spawn, Fingerling, Feed — includes location + phone
    if (isSimpleCategory(catLower)) {
        if (!result.quantity) missing.push('quantity');
        if (!result.unit) missing.push('unit');
        if (!result.price) missing.push('price');
        // MRP is only required for selling, not buying
        if (result.actionType !== 'buying' && !result.mrp) missing.push('mrp');
        if (!result.district) missing.push('district');
        if (!result.localDistrict) missing.push('localDistrict');
        if (!result.policeStation) missing.push('policeStation');
        if (!result.phoneNumber) missing.push('phoneNumber');
    } else {
        if (result.actionType === 'buying') {
            if (catLower === 'fish' && !result.fishSize) missing.push('fishSize');
            if (catLower === 'feed' && !result.feedType) missing.push('feedType');
            if ((catLower === 'feed' || catLower === 'medicine') && !result.packingSize) missing.push('packingSize');
        }

        const isEquipmentSelling = result.actionType === 'selling' && catLower === 'equipment';
        if (!isEquipmentSelling) {
            if (!result.quantity) missing.push('quantity');
            if (!result.unit) missing.push('unit');
        }
        if (!result.price) missing.push('price');
        if (!result.district) missing.push('district');
        if (!result.localDistrict) missing.push('localDistrict');
        if (!result.policeStation) missing.push('policeStation');
        if (!result.phoneNumber) missing.push('phoneNumber');
    }

    result.missingFields = missing;

    // Required check (additionalRequirement is always optional)
    const requiredMissing = missing;
    result.isComplete = requiredMissing.length === 0;

    // Step tracking (for progress bar)
    const guidedFields = getGuidedFields(result.actionType, result.category);
    const completedSteps = guidedFields.filter(f => {
        if (f === 'additionalRequirement') return !!result._additionalRequirementAnswered;
        return !!result[f];
    }).length;
    result.currentStep = completedSteps;
    result.totalSteps = guidedFields.length;

    // Determine next field
    const nextField = getNextMissingField(result);
    result.nextField = nextField;

    let nextQuestion = null;

    if (nextField) {
        nextQuestion = getQuestion(nextField, language, result);
    } else {
        const isBuying = result.actionType === 'buying';
        // All fields collected — generate summary
        // Simple categories (Fish/Spawn/Fingerling) sell goes to 'media', buy/other go to 'review'
        result.nextField = (!isBuying && isSimpleCategory(catLower)) ? 'media' : (isBuying ? 'review' : 'media');
        result.isComplete = true;

        const isEquipment = catLower === 'equipment';
        const locationText = [result.policeStation, result.localDistrict, result.district].filter(Boolean).join(', ');
        const qtyText = (!isEquipment && result.quantity) ? `${result.quantity} ${result.unit || ''}`.trim() : '';
        const priceText = result.price ? (isEquipment ? `₹${result.price}` : `₹${result.price}/${result.unit || 'unit'}`) : '';
        const mrpText = result.mrp ? `₹${result.mrp}` : '';


        if (isBuying) {
            // Build a nice buying summary
            let summaryLines = [];
            if (result.category) summaryLines.push(`📦 **Category:** ${result.category}`);
            if (result.productName) summaryLines.push(`🏷️ **Product:** ${result.productName}`);
            if (catLower === 'fish' && result.fishSize) summaryLines.push(`📏 **Fish Size:** ${result.fishSize}`);
            if (catLower === 'feed' && result.feedType) summaryLines.push(`🌾 **Feed Type:** ${result.feedType}`);
            if ((catLower === 'feed' || catLower === 'medicine') && result.packingSize) summaryLines.push(`📦 **Packing:** ${result.packingSize}`);
            if (qtyText) summaryLines.push(`📊 **Quantity:** ${qtyText}`);
            if (priceText) summaryLines.push(`💰 **Budget:** ${priceText}`);
            if (locationText) summaryLines.push(`📍 **Location:** ${locationText}`);
            if (result.phoneNumber) summaryLines.push(`📱 **Contact:** ${result.phoneNumber}`);
            if (result.additionalRequirement) summaryLines.push(`📝 **Additional:** ${result.additionalRequirement}`);

            const summary = summaryLines.join('\n');

            const confirmQuestion = {
                en: `✅ Here is your **Buying Requirement**:\n\n${summary}\n\nWould you like me to create this? Say **"Yes"** to auto-fill the form, or **"Edit"** to change anything.`,
                bn: `✅ আপনার **ক্রয় চাহিদা**:\n\n${summary}\n\nআমি কি এটি তৈরি করব? **"হ্যাঁ"** বললে ফর্ম অটোফিল হবে।`,
                hi: `✅ आपकी **खरीद आवश्यकता**:\n\n${summary}\n\nक्या मैं यह तैयार करूं? **"हां"** कहें तो फॉर्म ऑटोफिल हो जाएगा।`,
                or: `✅ ଆପଣଙ୍କ **କ୍ରୟ ଆବଶ୍ୟକତା**:\n\n${summary}\n\nଏହା ତିଆରି କରିବ? **"ହଁ"** କୁହନ୍ତୁ ଫର୍ମ ଅଟୋଫିଲ ହୋଇଯିବ।`
            }[language] || '';
            nextQuestion = confirmQuestion;
        } else if (isSimpleCategory(catLower)) {
            // ── Simplified sell flow: Fish / Spawn / Fingerling / Feed ──
            // Deterministic description (no external AI dependency)
            let desc;
            if (language === 'bn') {
                desc = `বিক্রয়ের জন্য উপলব্ধ: ${result.productName} (${result.category})${qtyText ? `, পরিমাণ: ${qtyText}` : ''}${priceText ? `, মূল্য: ${priceText}` : ''}${mrpText ? `, MRP: ${mrpText}` : ''}${locationText ? `, স্থান: ${locationText}` : ''}। আগ্রহী ক্রেতারা যোগাযোগ করুন।`;
            } else if (language === 'hi') {
                desc = `बिक्री के लिए उपलब्ध: ${result.productName} (${result.category})${qtyText ? `, मात्रा: ${qtyText}` : ''}${priceText ? `, मूल्य: ${priceText}` : ''}${mrpText ? `, MRP: ${mrpText}` : ''}${locationText ? `, स्थान: ${locationText}` : ''}। संपर्क करें।`;
            } else if (language === 'or') {
                desc = `ବିକ୍ରୟ ପାଇଁ: ${result.productName} (${result.category})${qtyText ? `, ପରିମାଣ: ${qtyText}` : ''}${priceText ? `, ମୂଲ୍ୟ: ${priceText}` : ''}${mrpText ? `, MRP: ${mrpText}` : ''}${locationText ? `, ସ୍ଥାନ: ${locationText}` : ''}। ଯୋଗାଯୋଗ କରନ୍ତୁ।`;
            } else {
                desc = `Fresh stock for sale: ${result.productName} (${result.category})${qtyText ? `, Qty: ${qtyText}` : ''}${priceText ? `, Price: ${priceText}` : ''}${mrpText ? `, MRP: ${mrpText}` : ''}${locationText ? `. Location: ${locationText}` : ''}. Contact for details.`;
            }
            result.description = desc;

            const simSummaryLines = [];
            if (result.category) simSummaryLines.push(`📦 **Category:** ${result.category}`);
            if (result.productName) simSummaryLines.push(`🏷️ **Product:** ${result.productName}`);
            if (qtyText) simSummaryLines.push(`📊 **Quantity:** ${qtyText}`);
            if (priceText) simSummaryLines.push(`💰 **Price:** ${priceText}`);
            if (mrpText) simSummaryLines.push(`🏷️ **MRP / Original Price:** ${mrpText}`);
            if (locationText) simSummaryLines.push(`📍 **Location:** ${locationText}`);
            if (result.phoneNumber) simSummaryLines.push(`📱 **Contact:** ${result.phoneNumber}`);
            const simSummary = simSummaryLines.join('\n');

            nextQuestion = {
                en: `✅ Great! Here is your listing summary:\n\n${simSummary}\n\n📝 Description (by AI): "${desc}"\n\n📸 Please upload images or a video of the product to complete the listing.`,
                bn: `✅ চমৎকার! আপনার লিস্টিং সারসংক্ষেপ:\n\n${simSummary}\n\n📝 বিবরণ (AI দ্বারা): "${desc}"\n\n📸 এখন পণ্যের ছবি বা ভিডিও আপলোড করুন।`,
                hi: `✅ बढ़िया! आपकी लिस्टिंग सारांश:\n\n${simSummary}\n\n📝 विवरण (AI द्वारा): "${desc}"\n\n📸 अब उत्पाद की फ़ोटो या वीडियो अपलोड करें।`,
                or: `✅ ବହୁତ ଭଲ! ଆପଣଙ୍କ ଲିଷ୍ଟିଂ ସାରାଂଶ:\n\n${simSummary}\n\n📝 ବିବରଣୀ (AI ଦ୍ୱାରା): "${desc}"\n\n📸 ଏବେ ଉତ୍ପାଦର ଫୋଟୋ ବା ଭିଡିଓ ଅପଲୋଡ କରନ୍ତୁ।`
            }[language] || '';

        } else {
            // Sell flow — deterministic description
            if (false) {
                // placeholder to preserve else-if chain below
            } else if (isEquipment) {
                if (language === 'bn') {
                    result.description = `বিক্রয়ের জন্য সরঞ্জাম: ${result.productName}${priceText ? `, মূল্য: ${priceText}` : ''}${mrpText ? `, আসল মূল্য: ${mrpText}` : ''}${locationText ? `, স্থান: ${locationText}` : ''}। আগ্রহী ক্রেতারা যোগাযোগ করুন।`;
                } else if (language === 'hi') {
                    result.description = `बिक्री के लिए उपकरण: ${result.productName}${priceText ? `, मूल्य: ${priceText}` : ''}${mrpText ? `, मूल मूल्य: ${mrpText}` : ''}${locationText ? `, स्थान: ${locationText}` : ''}। इच्छुक व्यक्ति संपर्क करें।`;
                } else {
                    result.description = `Equipment for sale: ${result.productName}.${priceText ? ` Price: ${priceText}.` : ''}${mrpText ? ` Original MRP: ${mrpText}.` : ''}${locationText ? ` Location: ${locationText}.` : ''} Contact for details.`;
                }
            } else {
                if (language === 'bn') {
                    result.description = `বিক্রয়ের জন্য উপলব্ধ: ${result.productName} (${result.category || 'মৎস্য বিষয়'})${qtyText ? `, পরিমাণ: ${qtyText}` : ''}${priceText ? `, মূল্য: ${priceText}` : ''}${mrpText ? `, আসল মূল্য: ${mrpText}` : ''}${locationText ? `, স্থান: ${locationText}` : ''}। আগ্রহী ক্রেতারা যোগাযোগ করুন।`;
                } else if (language === 'hi') {
                    result.description = `बिक्री के लिए उपलब्ध: ${result.productName} (${result.category || 'मत्स्य पालन'})${qtyText ? `, मात्रा: ${qtyText}` : ''}${priceText ? `, मूल्य: ${priceText}` : ''}${mrpText ? `, मूल मूल्य: ${mrpText}` : ''}${locationText ? `, स्थान: ${locationText}` : ''}। इच्छुक व्यक्ति संपर्क करें।`;
                } else {
                    result.description = `Fresh stock for sale: ${result.productName} (${result.category || 'Aquaculture'}).${qtyText ? ` Qty: ${qtyText}.` : ''}${priceText ? ` Price: ${priceText}.` : ''}${mrpText ? ` Original MRP: ${mrpText}.` : ''}${locationText ? ` Location: ${locationText}.` : ''} Contact for details.`;
                }
            }
            nextQuestion = {
                en: `✅ I've generated your listing details!\n\n📝 "${result.description}"\n\n📸 Please upload images or a video of the product to complete the listing.`,
                bn: `✅ লিস্টিং বিবরণ তৈরি হয়েছে!\n\n📝 "${result.description}"\n\n📸 এখন ছবি বা ভিডিও আপলোড করুন।`,
                hi: `✅ लिस्टिंग विवरण तैयार!\n\n📝 "${result.description}"\n\n📸 अब फ़ोटो या वीडियो अपलोड करें।`,
                or: `✅ ଲିଷ୍ଟିଂ ବିବରଣୀ ତିଆରି!\n\n📝 "${result.description}"\n\n📸 ଏବେ ଫୋଟୋ ବା ଭିଡିଓ ଅପଲୋଡ କରନ୍ତୁ।`
            }[language] || '';
        }
    }

    result.nextQuestion = nextQuestion;

    return {
        type: 'guided_creation',
        intent: 'marketplace_form',
        reply: nextQuestion,
        extractedData: result
    };
}

module.exports = { processAIRequest };

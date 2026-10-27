/**
 * test_price_mrp.js
 * Self-contained deterministic unit tests for extractPriceAmount + handleMarketplaceFormAssistant
 * price/MRP extraction. No MongoDB connection required.
 *
 * Run:  node backend/test_price_mrp.js
 */
'use strict';

/* ── Stub heavy dependencies so we can test without MongoDB ── */
process.env.NODE_ENV = 'test';


// Stub mongoose models used in aiAgentEngine
const Module = require('module');
const origLoad = Module._load.bind(Module);
Module._load = function (request, parent, isMain) {
    if (request === '../models/Listing' || request.endsWith('/Listing')) {
        return { find: async () => [] };
    }
    if (request === '../models/BuyingPost' || request.endsWith('/BuyingPost')) {
        return { find: async () => [] };
    }
    if (request === '../models/User' || request.endsWith('/User')) {
        return { find: async () => [] };
    }
    if (request === '../models/Order' || request.endsWith('/Order')) {
        return { find: async () => [] };
    }
    if (request.endsWith('/Article')) return {};
    if (request.endsWith('/Video'))   return {};
    if (request.endsWith('/Scheme'))  return {};
    return origLoad(request, parent, isMain);
};

const { processAIRequest } = require('./src/services/aiAgentEngine');

// ─── Tiny assertion helper ────────────────────────────────────────────────────
let PASS = 0, FAIL = 0;
async function check(label, fn) {
    try {
        await fn();
        console.log('  OK  ' + label);
        PASS++;
    } catch (e) {
        console.error('  FAIL  ' + label + '\n     ' + e.message);
        FAIL++;
    }
}
function assert(cond, msg) {
    if (!cond) throw new Error(msg || 'assertion failed');
}
function assertEqual(a, b, msg) {
    if (String(a) !== String(b)) throw new Error(msg || 'expected ' + JSON.stringify(b) + ' got ' + JSON.stringify(a));
}

// ─── Helper: build a process call with active price/MRP context ──────────────
async function priceCall(transcript, lang, nextField, existingContext) {
    existingContext = existingContext || {};
    const ctx = Object.assign({
        actionType: 'selling',
        category: 'Fish',
        productName: 'Rohu',
        quantity: '500',
        unit: 'kg',
    }, existingContext, { nextField });
    const res = await processAIRequest({ message: transcript, context: ctx, language: lang });
    return res.extractedData;
}
async function mrpCall(transcript, lang, existingContext) {
    return priceCall(transcript, lang, 'mrp', existingContext);
}

async function main() {

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1: Selling-price extraction (activeField === 'price')
// ─────────────────────────────────────────────────────────────────────────────
console.log('\n== Section 1: Selling price extraction ==\n');

await check('EN bare digit', async function() {
    const d = await priceCall('200', 'en', 'price');
    assertEqual(d.price, '200');
    assert(!d.mrp, 'mrp should be empty');
});

await check('EN rupee symbol', async function() {
    const d = await priceCall('220', 'en', 'price');
    assertEqual(d.price, '220');
});

await check('EN rupees word', async function() {
    const d = await priceCall('200 rupees', 'en', 'price');
    assertEqual(d.price, '200');
});

await check('EN rupiya STT variant', async function() {
    const d = await priceCall('220 rupiya', 'en', 'price');
    assertEqual(d.price, '220');
});

await check('EN per-unit phrase', async function() {
    const d = await priceCall('200 rupees per kg', 'en', 'price');
    assertEqual(d.price, '200');
});

await check('EN two hundred (number word)', async function() {
    const d = await priceCall('two hundred rupees', 'en', 'price');
    assertEqual(d.price, '200');
});

await check('EN decimal 200.50', async function() {
    const d = await priceCall('200.50', 'en', 'price');
    assertEqual(d.price, '200.50');
});

await check('EN Indian comma 2,500', async function() {
    const d = await priceCall('2,500', 'en', 'price');
    assertEqual(d.price, '2500');
});

await check('BN bare Indic digits', async function() {
    const d = await priceCall('\u09E8\u09E6\u09E6', 'bn', 'price');
    assertEqual(d.price, '200');
});

await check('BN taka currency word', async function() {
    const d = await priceCall('\u09E8\u09E6\u09E6 \u099F\u09BE\u0995\u09BE', 'bn', 'price');
    assertEqual(d.price, '200');
});

await check('BN number word duisho', async function() {
    const d = await priceCall('\u09A6\u09C1\u0987\u09B6\u09CB', 'bn', 'price');
    assertEqual(d.price, '200');
});

await check('BN dusho taka', async function() {
    const d = await priceCall('\u09A6\u09C1\u09B6\u09CB \u099F\u09BE\u0995\u09BE', 'bn', 'price');
    assertEqual(d.price, '200');
});

await check('BN per-kg phrase', async function() {
    const d = await priceCall('\u09E8\u09E6\u09E6 \u099F\u09BE\u0995\u09BE \u09AA\u09CD\u09B0\u09A4\u09BF \u0995\u09C7\u099C\u09BF', 'bn', 'price');
    assertEqual(d.price, '200');
});

await check('HI bare digit 200', async function() {
    const d = await priceCall('200', 'hi', 'price');
    assertEqual(d.price, '200');
});

await check('HI do sau rupaye', async function() {
    const d = await priceCall('\u0926\u094B \u0938\u094C \u0930\u0941\u092A\u092F\u0947', 'hi', 'price');
    assertEqual(d.price, '200');
});

await check('HI bare word do sau', async function() {
    const d = await priceCall('\u0926\u094B \u0938\u094C', 'hi', 'price');
    assertEqual(d.price, '200');
});

await check('OR bare digit 200', async function() {
    const d = await priceCall('200', 'or', 'price');
    assertEqual(d.price, '200');
});

await check('OR tanka currency word', async function() {
    const d = await priceCall('200 \u0B1F\u0B19\u0B4D\u0B15\u0B3E', 'or', 'price');
    assertEqual(d.price, '200');
});

await check('OR dui saha tanka', async function() {
    const d = await priceCall('\u0B26\u0B41\u0B07 \u0B36\u0B39 \u0B1F\u0B19\u0B4D\u0B15\u0B3E', 'or', 'price');
    assertEqual(d.price, '200');
});

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 2: MRP extraction (activeField === 'mrp')
// ─────────────────────────────────────────────────────────────────────────────
console.log('\n== Section 2: MRP extraction ==\n');

await check('MRP EN bare digit 300', async function() {
    const d = await mrpCall('300', 'en', { price: '200' });
    assertEqual(d.mrp, '300');
    assertEqual(d.price, '200', 'price must not change when setting MRP');
});

await check('MRP EN 300 rupees', async function() {
    const d = await mrpCall('300 rupees', 'en', { price: '200' });
    assertEqual(d.mrp, '300');
    assertEqual(d.price, '200');
});

await check('MRP BN Indic digit', async function() {
    const d = await mrpCall('\u09E9\u09E6\u09E6', 'bn', { price: '200' });
    assertEqual(d.mrp, '300');
    assertEqual(d.price, '200');
});

await check('MRP BN tinsho taka', async function() {
    const d = await mrpCall('\u09A4\u09BF\u09A8\u09B6\u09CB \u099F\u09BE\u0995\u09BE', 'bn', { price: '200' });
    assertEqual(d.mrp, '300');
    assertEqual(d.price, '200');
});

await check('MRP HI 300', async function() {
    const d = await mrpCall('300', 'hi', { price: '200' });
    assertEqual(d.mrp, '300');
});

await check('MRP HI teen sau rupaye', async function() {
    const d = await mrpCall('\u0924\u0940\u0928 \u0938\u094C \u0930\u0941\u092A\u092F\u0947', 'hi', { price: '200' });
    assertEqual(d.mrp, '300');
    assertEqual(d.price, '200');
});

await check('MRP OR 300', async function() {
    const d = await mrpCall('300', 'or', { price: '200' });
    assertEqual(d.mrp, '300');
});

await check('MRP must never overwrite existing price', async function() {
    const d = await mrpCall('300 rupees', 'en', { price: '150' });
    assertEqual(d.price, '150');
    assertEqual(d.mrp, '300');
});

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 3: Dual-field utterances
// ─────────────────────────────────────────────────────────────────────────────
console.log('\n== Section 3: Dual-field utterances ==\n');

await check('EN price+MRP in one utterance', async function() {
    const d = await priceCall('selling price is 200 rupees and MRP is 300 rupees', 'en', 'price');
    assertEqual(d.price, '200');
    assertEqual(d.mrp, '300');
});

await check('EN MRP first then selling price', async function() {
    const ctx = { actionType: 'selling', category: 'Fish', productName: 'Rohu', quantity: '500', unit: 'kg' };
    const res = await processAIRequest({
        message: 'MRP is 300 and selling price is 200',
        context: Object.assign({}, ctx, { nextField: 'price' }),
        language: 'en'
    });
    const d = res.extractedData;
    assertEqual(d.price, '200');
    assertEqual(d.mrp, '300');
});

await check('HI both in one utterance', async function() {
    const d = await priceCall(
        '\u092C\u093F\u0915\u094D\u0930\u0940 \u0915\u0940 \u0915\u0940\u092E\u0924 200 \u0930\u0941\u092A\u092F\u0947 \u0939\u0948 \u0914\u0930 MRP 300 \u0930\u0941\u092A\u092F\u0947 \u0939\u0948',
        'hi', 'price'
    );
    assertEqual(d.price, '200');
    assertEqual(d.mrp, '300');
});

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 4: BUY flow — no MRP
// ─────────────────────────────────────────────────────────────────────────────
console.log('\n== Section 4: BUY flow - no MRP ==\n');

await check('BUY: price set, nextField must not be mrp', async function() {
    const ctx = {
        actionType: 'buying',
        category: 'Fish',
        productName: 'Rohu',
        quantity: '100',
        unit: 'kg',
        price: '',
        nextField: 'price',
    };
    const res = await processAIRequest({ message: '220', context: ctx, language: 'en' });
    assertEqual(res.extractedData.price, '220');
    assert(res.extractedData.nextField !== 'mrp',
        'nextField must not be mrp for buying, got: ' + res.extractedData.nextField);
});

await check('BUY budget BN duisho bish', async function() {
    const ctx = {
        actionType: 'buying',
        category: 'Fish',
        productName: 'Rohu',
        quantity: '100',
        unit: 'kg',
        price: '',
        nextField: 'price',
    };
    const res = await processAIRequest({ message: '\u09A6\u09C1\u0987\u09B6\u09CB \u09AC\u09BF\u09B6', context: ctx, language: 'bn' });
    assertEqual(res.extractedData.price, '220');
    assert(res.extractedData.nextField !== 'mrp');
});

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 5: Quantity vs price disambiguation
// ─────────────────────────────────────────────────────────────────────────────
console.log('\n== Section 5: Qty vs price disambiguation ==\n');

await check('500 kg in qty stage does NOT bleed into price', async function() {
    const ctx = {
        actionType: 'selling',
        category: 'Fish',
        productName: 'Rohu',
        nextField: 'quantity',
        price: '',
    };
    const res = await processAIRequest({ message: '500 kg', context: ctx, language: 'en' });
    assertEqual(res.extractedData.quantity, '500');
    assert(res.extractedData.price !== '500',
        'price must not become 500, got ' + res.extractedData.price);
});

await check('Bare 200 in price stage goes to price', async function() {
    const ctx = {
        actionType: 'selling',
        category: 'Fish',
        productName: 'Rohu',
        quantity: '500',
        unit: 'kg',
        nextField: 'price',
    };
    const res = await processAIRequest({ message: '200', context: ctx, language: 'en' });
    assertEqual(res.extractedData.price, '200');
    assertEqual(res.extractedData.quantity, '500');
});

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 6: Correction
// ─────────────────────────────────────────────────────────────────────────────
console.log('\n== Section 6: Correction ==\n');

await check('Correct price, MRP unchanged', async function() {
    const ctx = {
        actionType: 'selling', category: 'Fish', productName: 'Rohu',
        quantity: '500', unit: 'kg',
        price: '150', mrp: '300', nextField: 'price',
    };
    const res = await processAIRequest({ message: '180', context: ctx, language: 'en' });
    assertEqual(res.extractedData.price, '180');
    assertEqual(res.extractedData.mrp, '300');
});

await check('Correct MRP, price unchanged', async function() {
    const ctx = {
        actionType: 'selling', category: 'Fish', productName: 'Rohu',
        quantity: '500', unit: 'kg',
        price: '180', mrp: '300', nextField: 'mrp',
    };
    const res = await processAIRequest({ message: '350', context: ctx, language: 'en' });
    assertEqual(res.extractedData.mrp, '350');
    assertEqual(res.extractedData.price, '180');
});

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 7: Edge cases
// ─────────────────────────────────────────────────────────────────────────────
console.log('\n== Section 7: Edge cases ==\n');

await check('Empty transcript does not crash', async function() {
    const ctx = { actionType: 'selling', category: 'Fish', productName: 'Rohu',
        quantity: '500', unit: 'kg', nextField: 'price' };
    const res = await processAIRequest({ message: '', context: ctx, language: 'en' });
    assert(res && res.type, 'should return valid response');
});

await check('Phone number not stored as price', async function() {
    const ctx = {
        actionType: 'selling', category: 'Fish', productName: 'Rohu',
        quantity: '500', unit: 'kg', price: '', nextField: 'price',
    };
    const res = await processAIRequest({ message: '9876543210', context: ctx, language: 'en' });
    const price = res.extractedData && res.extractedData.price;
    assert(price !== '9876543210',
        'Phone number 9876543210 should not be stored as price, got: ' + price);
});

await check('Full context preserved on passthrough', async function() {
    const ctx = {
        actionType: 'selling', category: 'Fish', productName: 'Rohu',
        quantity: '500', unit: 'kg', price: '200', mrp: '300',
        district: 'West Bengal', localDistrict: 'Malda',
        policeStation: 'Harishchandrapur', phoneNumber: '9876543210',
        nextField: null,
    };
    const res = await processAIRequest({ message: 'yes', context: ctx, language: 'en' });
    assertEqual(res.extractedData.price, '200');
    assertEqual(res.extractedData.mrp, '300');
    assertEqual(res.extractedData.quantity, '500');
});

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 8: Native script digits
// ─────────────────────────────────────────────────────────────────────────────
console.log('\n== Section 8: Native script digits ==\n');

await check('BN Indic digits 220', async function() {
    const d = await priceCall('\u09E8\u09E8\u09E6', 'bn', 'price');
    assertEqual(d.price, '220');
});

await check('HI Devanagari digits 200', async function() {
    const d = await priceCall('\u09E8\u09E6\u09E6 \u0930\u0941\u092A\u092F\u0947', 'hi', 'price');
    // Devanagari: २०० rupaye
    const d2 = await priceCall('\u0968\u0966\u0966 \u0930\u0941\u092A\u092F\u0947', 'hi', 'price');
    assertEqual(d2.price, '200');
});

await check('OR Odia digits 200', async function() {
    const d = await priceCall('\u0B68\u0B66\u0B66', 'or', 'price');
    assertEqual(d.price, '200');
});

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 9: Field sequencing
// ─────────────────────────────────────────────────────────────────────────────
console.log('\n== Section 9: Field sequencing ==\n');

await check('SELL: after mrp comes district', async function() {
    const ctx = {
        actionType: 'selling', category: 'Fish', productName: 'Rohu',
        quantity: '500', unit: 'kg', price: '200', mrp: '', nextField: 'mrp',
    };
    const res = await processAIRequest({ message: '300', context: ctx, language: 'en' });
    assertEqual(res.extractedData.mrp, '300');
    assertEqual(res.extractedData.nextField, 'district');
});

await check('BUY: after price comes district (no mrp)', async function() {
    const ctx = {
        actionType: 'buying', category: 'Fish', productName: 'Rohu',
        quantity: '100', unit: 'kg', price: '220', nextField: 'district',
    };
    const res = await processAIRequest({ message: 'West Bengal', context: ctx, language: 'en' });
    assert(res.extractedData.nextField !== 'mrp',
        'nextField should not be mrp for buying, got: ' + res.extractedData.nextField);
});

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 10: Response latency benchmark
// ─────────────────────────────────────────────────────────────────────────────
console.log('\n== Section 10: Latency benchmark ==\n');

{
    const ctx = {
        actionType: 'selling', category: 'Fish', productName: 'Rohu',
        quantity: '500', unit: 'kg', nextField: 'price',
    };
    const N = 10;
    const times = [];
    for (let i = 0; i < N; i++) {
        const t0 = Date.now();
        await processAIRequest({ message: '220 rupees', context: Object.assign({}, ctx), language: 'en' });
        times.push(Date.now() - t0);
    }
    const avg = (times.reduce(function(a, b) { return a + b; }, 0) / times.length).toFixed(1);
    const max = Math.max.apply(null, times);
    const min = Math.min.apply(null, times);
    console.log('  Latency (' + N + ' runs): avg=' + avg + 'ms  min=' + min + 'ms  max=' + max + 'ms');
    const TARGET = 200;
    if (parseFloat(avg) <= TARGET) {
        console.log('  OK  avg ' + avg + 'ms <= ' + TARGET + 'ms target');
        PASS++;
    } else {
        console.error('  FAIL  avg ' + avg + 'ms exceeds ' + TARGET + 'ms target');
        FAIL++;
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Final summary
// ─────────────────────────────────────────────────────────────────────────────
console.log('\n============================================================');
console.log('  Results: ' + PASS + ' passed, ' + FAIL + ' failed  (total ' + (PASS + FAIL) + ')');
console.log('============================================================');
if (FAIL > 0) process.exit(1);

} // end main()

main().catch(function(err) { console.error('FATAL:', err); process.exit(1); });

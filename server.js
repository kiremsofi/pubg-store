require('dotenv').config();
const express = require('express');
const axios = require('axios');
const crypto = require('crypto');
const sqlite3 = require('sqlite3').verbose();
const path = require('path');

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const db = new sqlite3.Database('./store.db');

// الباقات الرسمية المعتمدة + حقل productId لربط كل باقة برمز المنتج في SEAGM
const DEFAULT_PACKAGES = [
    { id: 'uc_30', uc: 30, bonus: '', tryPrice: 24.99, tag: 'باقة سريعة', seagmProductId: '' },
    { id: 'uc_60', uc: 60, bonus: '', tryPrice: 49.99, tag: '', seagmProductId: '' },
    { id: 'uc_300', uc: 300, bonus: '+25 مجاناً', tryPrice: 249.99, tag: 'الأكثر طلباً', seagmProductId: '' },
    { id: 'uc_600', uc: 600, bonus: '+60 مجاناً', tryPrice: 499.99, tag: '', seagmProductId: '' },
    { id: 'uc_1500', uc: 1500, bonus: '+300 مجاناً', tryPrice: 1249.99, tag: 'توفير ممتاز', seagmProductId: '' },
    { id: 'uc_3000', uc: 3000, bonus: '+850 مجاناً', tryPrice: 2499.99, tag: '', seagmProductId: '' },
    { id: 'uc_6000', uc: 6000, bonus: '+2100 مجاناً', tryPrice: 4999.99, tag: 'VIP', seagmProductId: '' },
    { id: 'uc_12000', uc: 12000, bonus: '+4200 مجاناً', tryPrice: 9999.99, tag: '', seagmProductId: '' },
    { id: 'uc_18000', uc: 18000, bonus: '+6300 مجاناً', tryPrice: 14999.99, tag: '', seagmProductId: '' },
    { id: 'uc_24000', uc: 24000, bonus: '+8400 مجاناً', tryPrice: 19999.99, tag: '', seagmProductId: '' },
    { id: 'uc_30000', uc: 30000, bonus: '+10500 مجاناً', tryPrice: 24999.99, tag: '', seagmProductId: '' },
    { id: 'uc_36000', uc: 36000, bonus: '+12600 مجاناً', tryPrice: 29999.99, tag: '', seagmProductId: '' },
    { id: 'uc_60000', uc: 60000, bonus: '+21000 مجاناً', tryPrice: 49999.99, tag: 'أكبر باقة', seagmProductId: '' }
];

db.serialize(() => {
    db.run(`CREATE TABLE IF NOT EXISTS orders (
        id TEXT PRIMARY KEY,
        player_id TEXT,
        uc_amount INTEGER,
        bonus TEXT,
        price_try REAL,
        currency TEXT,
        local_price REAL,
        status TEXT DEFAULT 'PENDING_PAYMENT',
        seagm_order_id TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`);

    db.run(`CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT
    )`);

    db.get(`SELECT value FROM settings WHERE key = 'packages'`, (err, row) => {
        if (!row) {
            db.run(`INSERT INTO settings (key, value) VALUES ('packages', ?)`, [JSON.stringify(DEFAULT_PACKAGES)]);
        }
    });

    db.get(`SELECT value FROM settings WHERE key = 'config'`, (err, row) => {
        if (!row) {
            const initialConfig = {
                paymentApiKey: process.env.PAYMENT_API_KEY || '',
                seagmApiUrl: process.env.SEAGM_API_URL || 'https://openapi.seagm.com',
                seagmUid: process.env.SEAGM_UID || '',
                seagmSecretKey: process.env.SEAGM_SECRET_KEY || '',
                whatsappNumber: '905000000000',
                adminPassword: process.env.ADMIN_PASSWORD || '1234'
            };
            db.run(`INSERT INTO settings (key, value) VALUES ('config', ?)`, [JSON.stringify(initialConfig)]);
        }
    });
});

function getSettings(callback) {
    db.all(`SELECT key, value FROM settings`, (err, rows) => {
        const result = { packages: DEFAULT_PACKAGES, config: {} };
        if (rows) {
            rows.forEach(r => {
                result[r.key] = JSON.parse(r.value);
            });
        }
        if (process.env.PAYMENT_API_KEY) result.config.paymentApiKey = process.env.PAYMENT_API_KEY;
        if (process.env.ADMIN_PASSWORD) result.config.adminPassword = process.env.ADMIN_PASSWORD;
        if (process.env.SEAGM_UID) result.config.seagmUid = process.env.SEAGM_UID;
        if (process.env.SEAGM_SECRET_KEY) result.config.seagmSecretKey = process.env.SEAGM_SECRET_KEY;
        callback(result);
    });
}


// دالة توليد التوقيع الرقمي الرسمي الخاص بـ SEAGM Open API (HMAC-SHA256)
function generateSeagmSignature(params, secretKey) {
    const sortedKeys = Object.keys(params).sort();
    const baseString = sortedKeys.map(k => `${k}=${params[k]}`).join('&');
    return crypto.createHmac('sha256', secretKey).update(baseString).digest('hex');
}

// دالة إرسال طلب الشحن إلى SEAGM Open API
async function executeSeagmTopup(order, pkg, config) {
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const payload = {
        uid: config.seagmUid,
        timestamp: timestamp,
        product_id: pkg.seagmProductId,
        player_id: order.player_id,
        partner_order_id: order.id
    };
    payload.sign = generateSeagmSignature(payload, config.seagmSecretKey);

    const response = await axios.post(`${config.seagmApiUrl}/v1/direct-topup/order`, payload, {
        headers: { 'Content-Type': 'application/json' },
        timeout: 8000
    });
    return response.data;
}

// 1. جلب الباقات للواجهة
app.get('/api/packages', (req, res) => {
    getSettings((data) => {
        res.json({
            packages: data.packages,
            whatsappNumber: data.config.whatsappNumber || '905000000000',
            isSeagmReady: Boolean(data.config.seagmUid && data.config.seagmSecretKey),
            isPaymentReady: Boolean(data.config.paymentApiKey)
        });
    });
});

// 2. جلب إعدادات لوحة الضبط + آخر الطلبات
app.post('/api/admin/get-settings', (req, res) => {
    const { password } = req.body;
    getSettings((data) => {
        const savedPass = data.config.adminPassword || '1234';
        if (password !== savedPass) {
            return res.status(401).json({ error: 'كلمة المرور غير صحيحة' });
        }
        db.all(`SELECT * FROM orders ORDER BY created_at DESC LIMIT 20`, (err, orders) => {
            res.json({
                packages: data.packages,
                config: data.config,
                orders: orders || []
            });
        });
    });
});

// 3. حفظ الإعدادات وأكواد منتجات SEAGM
app.post('/api/admin/save-settings', (req, res) => {
    const { password, packages, config } = req.body;
    getSettings((data) => {
        const savedPass = data.config.adminPassword || '1234';
        if (password !== savedPass) {
            return res.status(401).json({ error: 'كلمة المرور غير صحيحة' });
        }
        db.run(`UPDATE settings SET value = ? WHERE key = 'packages'`, [JSON.stringify(packages)]);
        db.run(`UPDATE settings SET value = ? WHERE key = 'config'`, [JSON.stringify(config)]);
        res.json({ success: true });
    });
});

// 4. زر جلب قائمة منتجات ببجي مباشرة من حسابك في SEAGM لمعرفة Product ID لكل باقة
app.post('/api/admin/fetch-seagm-products', async (req, res) => {
    const { password } = req.body;
    getSettings(async (data) => {
        if (password !== (data.config.adminPassword || '1234')) {
            return res.status(401).json({ error: 'غير مصرح' });
        }
        const { seagmApiUrl, seagmUid, seagmSecretKey } = data.config;
        if (!seagmUid || !seagmSecretKey) {
            return res.status(400).json({ error: 'يرجى إدخال SEAGM UID و Secret Key وحفظهما أولاً' });
        }
        try {
            const timestamp = Math.floor(Date.now() / 1000).toString();
            const params = { uid: seagmUid, timestamp };
            params.sign = generateSeagmSignature(params, seagmSecretKey);
            const response = await axios.get(`${seagmApiUrl}/v1/direct-topup/products`, { params, timeout: 6000 });
            res.json({ products: response.data });
        } catch (err) {
            res.status(500).json({ error: 'تعذر الاتصال بـ SEAGM: ' + (err.response?.data?.message || err.message) });
        }
    });
});

// 5. إنشاء طلب جديد وتوجيه العميل للدفع التلقائي
app.post('/api/create-order', (req, res) => {
    const { playerId, packageId, currency, localPrice } = req.body;

    getSettings((data) => {
        const pkg = data.packages.find(p => p.id === packageId);
        if (!playerId || !pkg) {
            return res.status(400).json({ error: 'بيانات الطلب غير مكتملة' });
        }

        const orderId = 'ORD-' + Date.now() + '-' + Math.floor(Math.random() * 1000);
        const usdPrice = (pkg.tryPrice / 35).toFixed(2);

        db.run(
            `INSERT INTO orders (id, player_id, uc_amount, bonus, price_try, currency, local_price) VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [orderId, playerId, pkg.uc, pkg.bonus, pkg.tryPrice, currency, localPrice],
            async (err) => {
                if (err) return res.status(500).json({ error: 'خطأ في حفظ الطلب' });

                const paymentApiKey = data.config.paymentApiKey;
                if (paymentApiKey) {
                    try {
                        const baseUrl = process.env.BASE_URL || `${req.protocol}://${req.get('host')}`;
                                                                     const invoice = await axios.post('https://api.nowpayments.io/v1/invoice', {
                            price_amount: Number(usdPrice),
                            price_currency: 'usd',
                            order_id: orderId,
                            order_description: `PUBG ${pkg.uc} UC`,
                            ipn_callback_url: `${baseUrl}/api/payment-webhook`,
                            success_url: `${baseUrl}/?order=${orderId}&status=success`,
                            cancel_url: `${baseUrl}/?order=${orderId}&status=cancel`
                        }, {
                            headers: {
                                'x-api-key': paymentApiKey,
                                'Content-Type': 'application/json',
                                'Accept': 'application/json',
                                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
                            },
                            timeout: 15000
                        });

                        return res.json({ orderId, paymentUrl: invoice.data.invoice_url });
                    } catch (apiError) {
                        console.error('NOWPayments Error:', apiError.response?.data || apiError.message);
                        return res.status(500).json({ error: 'خطأ في بوابة الدفع' });
                    }



                } else {
                    return res.json({
                        orderId,
                        demoMode: true,
                        whatsappNumber: data.config.whatsappNumber || '905313920789'
                    });
                }
            }
        );
    });
});

// 6. استقبال إشعار الدفع الناجح (Webhook) وتنفيذ الشحن الفوري عبر SEAGM
app.post('/api/payment-webhook', (req, res) => {
    const paymentData = req.body;
    const orderId = paymentData.order_id;

    if (paymentData.payment_status === 'finished' || paymentData.payment_status === 'confirmed') {
        getSettings((data) => {
            db.get(`SELECT * FROM orders WHERE id = ?`, [orderId], async (err, order) => {
                if (err || !order || order.status === 'COMPLETED') return res.sendStatus(200);

                db.run(`UPDATE orders SET status = 'PAID_PROCESSING' WHERE id = ?`, [orderId]);
                const pkg = data.packages.find(p => p.uc === order.uc_amount);

                if (data.config.seagmUid && data.config.seagmSecretKey && pkg && pkg.seagmProductId) {
                    try {
                        const seagmRes = await executeSeagmTopup(order, pkg, data.config);
                        const seagmId = seagmRes.order_id || seagmRes.data?.order_id || 'SEAGM_OK';
                        db.run(`UPDATE orders SET status = 'COMPLETED', seagm_order_id = ? WHERE id = ?`, [seagmId, orderId]);
                        console.log(`✅ تم الشحن التلقائي عبر SEAGM للطلب ${orderId}`);
                    } catch (e) {
                        db.run(`UPDATE orders SET status = 'SEAGM_ERROR' WHERE id = ?`, [orderId]);
                        console.error(`❌ خطأ SEAGM للطلب ${orderId}:`, e.message);
                    }
                }
            });
        });
    }
    res.sendStatus(200);
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
    console.log(`🚀 المتجر الآلي المربوط بـ SEAGM يعمل على: http://localhost:${PORT}`);
});

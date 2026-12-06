// Paystack integration (server-side). Put your keys in this app's .env file:
//   PAYSTACK_SECRET_KEY=sk_test_xxx      (never expose this in the browser)
//   PAYSTACK_PUBLIC_KEY=pk_test_xxx      (optional, shown to the client)
//   PUBLIC_URL=http://localhost:3001     (where Paystack sends the customer back; on Render this is detected automatically)
// Docs: https://paystack.com/docs/api/transaction/
'use strict';
const crypto = require('node:crypto');
const { fail } = require('./core');

const BASE = 'https://api.paystack.co';
const secret = () => process.env.PAYSTACK_SECRET_KEY || '';
const enabled = () => /^sk_(test|live)_/.test(secret());

async function call(method, path, body) {
  if (!enabled()) fail(503, 'Online payment is not set up yet. Add PAYSTACK_SECRET_KEY to the .env file.');
  let res;
  try {
    res = await fetch(BASE + path, {
      method, headers: { Authorization: `Bearer ${secret()}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000),
    });
  } catch { fail(502, 'Could not reach Paystack. Check your internet connection.'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.status === false) fail(502, 'Paystack: ' + (data.message || 'request failed'));
  return data.data;
}

module.exports = {
  enabled,
  publicKey: () => process.env.PAYSTACK_PUBLIC_KEY || '',
  /** Start a payment. amount is in major units (e.g. GHS 12.50). Returns { authorization_url, reference }. */
  async initialize({ email, amount, reference, callbackPath, metadata, currency = process.env.PAYSTACK_CURRENCY || 'GHS' }) {
    const base = (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || `http://localhost:${process.env.PORT}`).replace(/\/$/, '');
    return call('POST', '/transaction/initialize', {
      email, amount: Math.round(Number(amount) * 100), currency, reference,
      callback_url: base + callbackPath, metadata,
    });
  },
  /** Verify a payment by reference. Returns the transaction ({ status: 'success' | 'failed' | ..., amount (minor units), reference, metadata }). */
  verify: (reference) => call('GET', '/transaction/verify/' + encodeURIComponent(reference)),
  /** Check the x-paystack-signature header of a webhook. */
  validSignature(rawBody, signature) {
    if (!enabled() || !signature) return false;
    const h = crypto.createHmac('sha512', secret()).update(rawBody).digest('hex');
    return h.length === String(signature).length && crypto.timingSafeEqual(Buffer.from(h), Buffer.from(String(signature)));
  },
  /**
   * Adds GET /api/paystack/config, GET /api/paystack/callback (browser return) and POST /api/paystack/webhook.
   * settle(reference, tx) must mark the matching record paid (only if amounts match) and return the hash route to send the customer to.
   * fallback(reference) returns the route to use when the payment failed.
   */
  mount(app, { settle, fallback }) {
    const self = module.exports;
    app.get('/paystack/config', () => ({ enabled: enabled(), publicKey: self.publicKey() }));
    app.get('/paystack/callback', async (req, res) => {
      const ref = req.query.reference || req.query.trxref;
      let to = fallback(ref) + (fallback(ref).includes('?') ? '&' : '?') + 'payment=failed';
      try {
        const tx = await self.verify(ref);
        if (tx.status === 'success') { const r = settle(ref, tx); if (r) to = r + (r.includes('?') ? '&' : '?') + 'payment=success'; }
      } catch (e) { console.error('Paystack verify failed:', e.message); }
      res.writeHead(302, { Location: '/#' + to }); res.end();
    });
    app.post('/paystack/webhook', (req, res) => {
      if (!self.validSignature(req.rawBody || Buffer.from(''), req.headers['x-paystack-signature'])) { res.writeHead(401); return res.end(); }
      if (req.body.event === 'charge.success') settle(req.body.data.reference, req.body.data);
      res.writeHead(200); res.end();
    });
  },
  newReference: (prefix) => `${prefix}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
};

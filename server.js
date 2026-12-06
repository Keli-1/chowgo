// ChowGo — food delivery: restaurants, menus, cart, Paystack checkout, live order tracking, restaurant and rider dashboards. Run: node server.js
const { createApp, openDb, USERS_SQL, mountAuth, seedUser, need, fail } = require('./lib/core');
const paystack = require('./lib/paystack');
const images = require('./images.json');

const db = openDb(__dirname, USERS_SQL + `
CREATE TABLE IF NOT EXISTS restaurants (id INTEGER PRIMARY KEY, owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL,
  cuisine TEXT NOT NULL, description TEXT, image TEXT, address TEXT, area TEXT, delivery_fee REAL DEFAULT 10, min_order REAL DEFAULT 0, eta TEXT DEFAULT '25–35',
  is_open INTEGER DEFAULT 1, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS menu_items (id INTEGER PRIMARY KEY, restaurant_id INTEGER NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE, name TEXT NOT NULL,
  description TEXT, category TEXT DEFAULT 'Mains', price REAL NOT NULL CHECK(price >= 0), image TEXT, available INTEGER DEFAULT 1, popular INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS orders (id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES users(id), restaurant_id INTEGER NOT NULL REFERENCES restaurants(id),
  rider_id INTEGER REFERENCES users(id), subtotal REAL NOT NULL, delivery_fee REAL NOT NULL, total REAL NOT NULL, address TEXT NOT NULL, phone TEXT NOT NULL, note TEXT,
  status TEXT NOT NULL DEFAULT 'placed', payment_method TEXT NOT NULL DEFAULT 'cash', payment_status TEXT NOT NULL DEFAULT 'unpaid', payment_ref TEXT UNIQUE,
  timeline TEXT DEFAULT '{}', created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS order_items (id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE, item_id INTEGER, name TEXT NOT NULL, price REAL NOT NULL, qty INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS reviews (order_id INTEGER PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE, restaurant_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
  rating INTEGER NOT NULL CHECK(rating BETWEEN 1 AND 5), comment TEXT, created_at TEXT DEFAULT (datetime('now')));
`);
const app = createApp({ dir: __dirname, name: 'ChowGo', port: 3008, images });
mountAuth(app, db, { roles: ['customer', 'restaurant', 'rider'] });
const FLOW = ['placed', 'accepted', 'preparing', 'ready', 'picked_up', 'delivered'];
const REST = `SELECT r.*, (SELECT ROUND(AVG(rating),1) FROM reviews v WHERE v.restaurant_id = r.id) rating, (SELECT COUNT(*) FROM reviews v WHERE v.restaurant_id = r.id) reviews FROM restaurants r`;
const fullOrder = (id) => {
  const o = db.get(`SELECT o.*, r.name restaurant, r.image restaurant_image, r.address restaurant_address, c.name customer, d.name rider FROM orders o
    JOIN restaurants r ON r.id = o.restaurant_id JOIN users c ON c.id = o.customer_id LEFT JOIN users d ON d.id = o.rider_id WHERE o.id = ?`, id);
  if (!o) return null; o.items = db.all('SELECT * FROM order_items WHERE order_id = ?', o.id); o.timeline = JSON.parse(o.timeline || '{}');
  o.reviewed = !!db.get('SELECT 1 FROM reviews WHERE order_id = ?', o.id); return o;
};
function setStatus(o, status) {
  const tl = JSON.parse(o.timeline || '{}'); tl[status] = new Date().toISOString();
  db.run('UPDATE orders SET status = ?, timeline = ? WHERE id = ?', status, JSON.stringify(tl), o.id);
}
const visible = (req, o) => o && (o.customer_id === req.user.id || o.rider_id === req.user.id || db.get('SELECT 1 FROM restaurants WHERE id = ? AND owner_id = ?', o.restaurant_id, req.user.id)
  || (req.user.role === 'rider' && o.status === 'ready' && !o.rider_id));

// ----- browse -----
app.get('/restaurants', (req) => {
  const q = req.query; const w = ['1=1']; const a = [];
  if (q.q) { w.push('(r.name LIKE ? OR r.cuisine LIKE ? OR r.id IN (SELECT restaurant_id FROM menu_items WHERE name LIKE ?))'); a.push(`%${q.q}%`, `%${q.q}%`, `%${q.q}%`); }
  if (q.cuisine) { w.push('r.cuisine = ?'); a.push(q.cuisine); }
  return db.all(`${REST} WHERE ${w.join(' AND ')} ORDER BY r.is_open DESC, rating DESC NULLS LAST`, ...a);
});
app.get('/cuisines', () => db.all('SELECT cuisine name, COUNT(*) n FROM restaurants GROUP BY cuisine ORDER BY n DESC'));
app.get('/popular', () => db.all(`SELECT m.*, r.name restaurant FROM menu_items m JOIN restaurants r ON r.id = m.restaurant_id WHERE m.popular = 1 AND m.available = 1 AND r.is_open = 1 LIMIT 8`));
app.get('/restaurants/:id', (req) => {
  const r = db.get(`${REST} WHERE r.id = ?`, req.params.id) || fail(404, 'Restaurant not found');
  r.menu = db.all('SELECT * FROM menu_items WHERE restaurant_id = ? ORDER BY category, popular DESC, name', r.id);
  r.reviewList = db.all('SELECT v.*, u.name FROM reviews v JOIN users u ON u.id = v.user_id WHERE restaurant_id = ? ORDER BY created_at DESC LIMIT 10', r.id);
  return r;
});

// ----- ordering -----
app.post('/orders', app.auth('customer'), async (req) => {
  const b = req.body; need(b, ['restaurant_id', 'address', 'phone']);
  const r = db.get('SELECT * FROM restaurants WHERE id = ?', b.restaurant_id) || fail(404, 'Restaurant not found');
  if (!r.is_open) fail(409, `${r.name} is closed right now`);
  if (!Array.isArray(b.items) || !b.items.length) fail(400, 'Your basket is empty');
  const method = b.payment_method === 'paystack' ? 'paystack' : 'cash';
  if (method === 'paystack' && !paystack.enabled()) fail(503, 'Online payment is not set up yet. Choose cash on delivery.');
  const lines = b.items.map((it) => {
    const m = db.get('SELECT * FROM menu_items WHERE id = ? AND restaurant_id = ?', it.item_id, r.id) || fail(400, 'An item in your basket is no longer on the menu');
    if (!m.available) fail(409, `${m.name} is sold out`);
    const qty = parseInt(it.qty, 10); if (!(qty > 0 && qty <= 50)) fail(400, 'Invalid quantity'); return { m, qty };
  });
  const subtotal = Math.round(lines.reduce((s, l) => s + l.m.price * l.qty, 0) * 100) / 100;
  if (subtotal < r.min_order) fail(400, `Minimum order at ${r.name} is GHS ${r.min_order}`);
  const total = Math.round((subtotal + r.delivery_fee) * 100) / 100; const ref = method === 'paystack' ? paystack.newReference('CG') : null;
  const id = db.tx(() => {
    const o = db.run(`INSERT INTO orders (customer_id, restaurant_id, subtotal, delivery_fee, total, address, phone, note, payment_method, payment_ref, status, timeline)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, req.user.id, r.id, subtotal, r.delivery_fee, total, b.address, b.phone, b.note || '', method, ref,
      method === 'paystack' ? 'awaiting_payment' : 'placed', JSON.stringify(method === 'paystack' ? {} : { placed: new Date().toISOString() }));
    for (const { m, qty } of lines) db.run('INSERT INTO order_items (order_id, item_id, name, price, qty) VALUES (?,?,?,?,?)', o.lastInsertRowid, m.id, m.name, m.price, qty);
    return Number(o.lastInsertRowid);
  });
  if (method === 'paystack') {
    const email = db.get('SELECT email FROM users WHERE id = ?', req.user.id).email;
    try { const init = await paystack.initialize({ email, amount: total, reference: ref, callbackPath: '/api/paystack/callback', metadata: { order_id: id } }); return app.created({ id, authorization_url: init.authorization_url }); }
    catch (e) { db.run("UPDATE orders SET status = 'cancelled', payment_status = 'failed' WHERE id = ?", id); throw e; }
  }
  return app.created({ id });
});
paystack.mount(app, {
  settle(ref, tx) {
    const o = db.get('SELECT * FROM orders WHERE payment_ref = ?', ref); if (!o) return null;
    if (Number(tx.amount) !== Math.round(o.total * 100)) { console.error('Amount mismatch', ref); return null; }
    if (o.payment_status !== 'paid') { db.run("UPDATE orders SET payment_status = 'paid' WHERE id = ?", o.id); if (o.status === 'awaiting_payment') setStatus(o, 'placed'); }
    return '/order/' + o.id;
  },
  fallback: (ref) => { const o = db.get('SELECT id FROM orders WHERE payment_ref = ?', ref || ''); return o ? '/order/' + o.id : '/orders'; },
});
app.post('/orders/:id/pay', app.auth('customer'), async (req) => {
  const o = db.get("SELECT o.*, u.email FROM orders o JOIN users u ON u.id = o.customer_id WHERE o.id = ? AND o.customer_id = ? AND o.status = 'awaiting_payment'", req.params.id, req.user.id) || fail(404, 'Nothing to pay for');
  const ref = paystack.newReference('CG'); db.run('UPDATE orders SET payment_ref = ? WHERE id = ?', ref, o.id);
  const init = await paystack.initialize({ email: o.email, amount: o.total, reference: ref, callbackPath: '/api/paystack/callback', metadata: { order_id: o.id } });
  return { authorization_url: init.authorization_url };
});
app.get('/orders', app.auth(), (req) => {
  const u = req.user; let where;
  if (u.role === 'customer') where = ['o.customer_id = ?', u.id];
  else if (u.role === 'rider') where = ["(o.rider_id = ? OR (o.status = 'ready' AND o.rider_id IS NULL))", u.id];
  else where = ['r.owner_id = ?', u.id];
  return db.all(`SELECT o.id FROM orders o JOIN restaurants r ON r.id = o.restaurant_id WHERE ${where[0]} AND o.status != 'awaiting_payment' OR (o.status = 'awaiting_payment' AND o.customer_id = ?) ORDER BY o.id DESC LIMIT 100`, where[1], u.id)
    .map((x) => fullOrder(x.id)).filter((o) => visible(req, o));
});
app.get('/orders/:id', app.auth(), (req) => { const o = fullOrder(req.params.id); if (!visible(req, o)) fail(404, 'Order not found'); return o; });
app.put('/orders/:id/status', app.auth(), (req) => {
  const o = db.get('SELECT * FROM orders WHERE id = ?', req.params.id) || fail(404, 'Order not found'); const s = req.body.status; const u = req.user;
  const owner = !!db.get('SELECT 1 FROM restaurants WHERE id = ? AND owner_id = ?', o.restaurant_id, u.id);
  const allowed =
    (s === 'cancelled' && ((u.id === o.customer_id && ['placed', 'awaiting_payment'].includes(o.status)) || (owner && ['placed', 'accepted'].includes(o.status)))) ||
    (owner && ((o.status === 'placed' && s === 'accepted') || (o.status === 'accepted' && s === 'preparing') || (o.status === 'preparing' && s === 'ready'))) ||
    (u.role === 'rider' && o.status === 'ready' && s === 'picked_up' && (!o.rider_id || o.rider_id === u.id)) ||
    (u.role === 'rider' && o.status === 'picked_up' && s === 'delivered' && o.rider_id === u.id);
  if (!allowed) fail(403, `Can't change this order from "${o.status}" to "${s}"`);
  db.tx(() => {
    if (s === 'picked_up') db.run('UPDATE orders SET rider_id = ? WHERE id = ?', u.id, o.id);
    if (s === 'delivered' && o.payment_method === 'cash') db.run("UPDATE orders SET payment_status = 'paid' WHERE id = ?", o.id);
    setStatus(o, s);
  });
  return fullOrder(o.id);
});
app.post('/orders/:id/review', app.auth('customer'), (req) => {
  const o = db.get("SELECT * FROM orders WHERE id = ? AND customer_id = ? AND status = 'delivered'", req.params.id, req.user.id) || fail(400, 'You can review delivered orders');
  const r = parseInt(req.body.rating, 10); if (!(r >= 1 && r <= 5)) fail(400, 'Rating 1–5');
  db.run('INSERT OR REPLACE INTO reviews (order_id, restaurant_id, user_id, rating, comment) VALUES (?,?,?,?,?)', o.id, o.restaurant_id, req.user.id, r, req.body.comment || '');
  return app.created({ ok: true });
});

// ----- restaurant owner -----
const R = app.auth('restaurant');
const myRest = (req) => db.get('SELECT * FROM restaurants WHERE owner_id = ?', req.user.id);
app.get('/owner/restaurant', R, (req) => { const r = myRest(req); if (!r) return null;
  return { ...r, menu: db.all('SELECT * FROM menu_items WHERE restaurant_id = ? ORDER BY category, name', r.id),
    stats: db.get(`SELECT COUNT(*) orders, COALESCE(SUM(CASE WHEN status = 'delivered' THEN subtotal END),0) revenue, SUM(status IN ('placed','accepted','preparing')) active
      FROM orders WHERE restaurant_id = ? AND date(created_at) = date('now')`, r.id) }; });
app.put('/owner/restaurant', R, (req) => {
  const b = req.body; const r = myRest(req);
  if (b.is_open !== undefined && Object.keys(b).length === 1) { r || fail(400, 'Create your restaurant first'); db.run('UPDATE restaurants SET is_open = ? WHERE id = ?', b.is_open ? 1 : 0, r.id); return { ok: true }; }
  need(b, ['name', 'cuisine']); const image = b.image ? app.saveUpload(b.image) : r?.image || '/img/bag.jpg';
  const vals = [b.name, b.cuisine, b.description || '', image, b.address || '', b.area || '', Math.max(0, Number(b.delivery_fee) || 0), Math.max(0, Number(b.min_order) || 0), b.eta || '25–35'];
  if (r) db.run('UPDATE restaurants SET name=?, cuisine=?, description=?, image=?, address=?, area=?, delivery_fee=?, min_order=?, eta=? WHERE id=?', ...vals, r.id);
  else db.run('INSERT INTO restaurants (name, cuisine, description, image, address, area, delivery_fee, min_order, eta, owner_id) VALUES (?,?,?,?,?,?,?,?,?,?)', ...vals, req.user.id);
  return { ok: true };
});
app.post('/owner/menu', R, (req) => {
  const r = myRest(req) || fail(400, 'Create your restaurant first'); const b = req.body; need(b, ['name', 'price']);
  db.run('INSERT INTO menu_items (restaurant_id, name, description, category, price, image, popular) VALUES (?,?,?,?,?,?,?)', r.id, b.name, b.description || '', b.category || 'Mains', Math.max(0, Number(b.price)), b.image ? app.saveUpload(b.image) : null, b.popular ? 1 : 0);
  return app.created({ ok: true });
});
app.put('/owner/menu/:id', R, (req) => {
  const r = myRest(req); const m = r && db.get('SELECT * FROM menu_items WHERE id = ? AND restaurant_id = ?', req.params.id, r.id); if (!m) fail(404, 'Item not found'); const b = req.body;
  db.run('UPDATE menu_items SET name=?, description=?, category=?, price=?, image=?, available=?, popular=? WHERE id=?', b.name ?? m.name, b.description ?? m.description, b.category ?? m.category,
    b.price !== undefined ? Math.max(0, Number(b.price)) : m.price, b.image ? app.saveUpload(b.image) : m.image, b.available !== undefined ? (b.available ? 1 : 0) : m.available, b.popular !== undefined ? (b.popular ? 1 : 0) : m.popular, m.id);
  return { ok: true };
});
app.del('/owner/menu/:id', R, (req) => { const r = myRest(req); r && db.run('DELETE FROM menu_items WHERE id = ? AND restaurant_id = ?', req.params.id, r.id); return { ok: true }; });
app.get('/rider/stats', app.auth('rider'), (req) => db.get("SELECT COUNT(*) trips, COALESCE(SUM(delivery_fee),0) earned FROM orders WHERE rider_id = ? AND status = 'delivered'", req.user.id));

// ----- seed -----
if (db.fresh) db.tx(() => {
  seedUser(db, 'Abena Customer', 'customer@chowgo.test', 'password', 'customer');
  seedUser(db, 'Kojo Rider', 'rider@chowgo.test', 'password', 'rider');
  const RS = [
    ['Mama Esi\'s Kitchen', 'restaurant@chowgo.test', 'Ghanaian', 'Home-style jollof, waakye and soups, cooked fresh every morning.', 'r-jollof', 'Osu, Oxford St', 'Osu', 10, 30, '25–35',
      [['Jollof & grilled tilapia', 'Smoky party jollof with whole grilled tilapia and shito.', 'Mains', 85, 'm-jollof-fish', 1], ['Fried chicken & rice', 'Crispy chicken thigh on fragrant yellow rice.', 'Mains', 60, 'm-chicken-rice', 1],
        ['Egusi soup & assorted meat', 'Rich melon-seed soup with beef, tripe and fish.', 'Soups', 75, 'm-egusi', 0], ['Beef kebab (3 sticks)', 'Spiced suya-style skewers.', 'Sides', 30, 'm-kebab', 0]]],
    ['Stack House Burgers', 'burgers@chowgo.test', 'Burgers', 'Smash burgers, loaded fries and thick shakes.', 'r-burger', 'East Legon, Lagos Ave', 'East Legon', 15, 40, '20–30',
      [['Classic cheeseburger', 'Beef patty, cheddar, lettuce, tomato, house sauce.', 'Burgers', 55, 'm-cheeseburger', 1], ['Double stack', 'Two smashed patties, double cheese, pickles.', 'Burgers', 78, 'm-double', 1],
        ['Burger & fries combo', 'Cheeseburger, fries and a soft drink.', 'Combos', 80, 'm-burger-fries', 0]]],
    ['Forno Pizza Co.', 'pizza@chowgo.test', 'Pizza', 'Wood-fired pizzas with a crisp, chewy crust.', 'r-pizza', 'Airport Residential', 'Airport', 12, 50, '30–40',
      [['Margherita', 'Tomato, mozzarella, basil.', 'Pizza', 90, 'm-pizza', 1], ['Pepperoni feast', 'Double pepperoni and mozzarella.', 'Pizza', 110, 'm-pizza', 0]]],
    ['Green Bowl', 'green@chowgo.test', 'Healthy', 'Salads, grain bowls and fresh juices.', 'r-green', 'Cantonments', 'Cantonments', 10, 0, '15–25',
      [['Garden salad bowl', 'Leaves, avocado, chickpeas, seeds and lemon dressing.', 'Bowls', 65, 'm-salad-bowl', 1], ['Chicken Caesar', 'Romaine, grilled chicken, parmesan, croutons.', 'Salads', 70, 'm-caesar', 0], ['Protein poke', 'Rice, salmon, veg and sesame.', 'Bowls', 95, 'm-poke', 0]]],
    ['Wok & Roll', 'wok@chowgo.test', 'Asian', 'Stir-fries, noodles and dumplings.', 'r-asian', 'Spintex Rd', 'Spintex', 12, 40, '25–35',
      [['Chef\'s sharing plates', 'Three small plates of the day.', 'Mains', 120, 'm-asian', 1], ['Veggie noodle bowl', 'Stir-fried noodles with seasonal veg.', 'Noodles', 58, 'm-noodles', 0]]],
  ];
  for (const [name, email, cuisine, desc, img, addr, area, fee, min, eta, menu] of RS) {
    const owner = seedUser(db, name + ' (owner)', email, 'password', 'restaurant');
    const rid = db.run('INSERT INTO restaurants (owner_id, name, cuisine, description, image, address, area, delivery_fee, min_order, eta) VALUES (?,?,?,?,?,?,?,?,?,?)', owner, name, cuisine, desc, `/img/${img}.jpg`, addr, area, fee, min, eta).lastInsertRowid;
    for (const [n, d, c, p, i, pop] of menu) db.run('INSERT INTO menu_items (restaurant_id, name, description, category, price, image, popular) VALUES (?,?,?,?,?,?,?)', rid, n, d, c, p, `/img/${i}.jpg`, pop);
  }
});

app.listen();

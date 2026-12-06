const { api, html, toast, modal, money, ago, formData, fileToDataUrl, authView, actions, shell, requireUser } = UI;
const FLOW = ['placed', 'accepted', 'preparing', 'ready', 'picked_up', 'delivered'];
const LABEL = { awaiting_payment: 'Awaiting payment', placed: 'Order placed', accepted: 'Accepted', preparing: 'Being prepared', ready: 'Ready for pickup', picked_up: 'On the way', delivered: 'Delivered', cancelled: 'Cancelled' };
const sBadge = (s) => html`<span class="badge ${{ delivered: 'ok', cancelled: 'err', picked_up: 'info', awaiting_payment: 'warn' }[s] || 'warn'}">${LABEL[s] || s}</span>`;
let poll; // order-tracking timer

// ---------- basket (one restaurant at a time) ----------
const Basket = {
  get() { try { return JSON.parse(localStorage.getItem('cg-basket')) || { items: [] }; } catch { return { items: [] }; } },
  set(b) { localStorage.setItem('cg-basket', JSON.stringify(b)); Basket.badge(); },
  add(r, m) {
    let b = Basket.get();
    if (b.restaurant && b.restaurant.id !== r.id) { if (!confirm(`Start a new basket from ${r.name}? Your ${b.restaurant.name} basket will be cleared.`)) return; b = { items: [] }; }
    b.restaurant = { id: r.id, name: r.name, delivery_fee: r.delivery_fee, min_order: r.min_order };
    const ex = b.items.find((i) => i.item_id === m.id); ex ? ex.qty++ : b.items.push({ item_id: m.id, name: m.name, price: m.price, qty: 1 });
    Basket.set(b); toast(`${m.name} added`);
  },
  badge() { document.getElementById('bcount').textContent = Basket.get().items.reduce((s, i) => s + i.qty, 0); },
};
Basket.badge();

const restCard = (r) => html`<a class="tile ${r.is_open ? '' : 'closed'}" href="#/r/${r.id}"><div class="media" style="aspect-ratio:16/10"><img loading="lazy" src="${r.image}" alt=""></div>
  <div class="body"><div class="row between"><strong>${r.name}</strong>${r.rating ? html`<span class="small">★ ${r.rating}</span>` : ''}</div>
  <div class="r-meta"><span>${r.cuisine}</span><span>⏱ ${r.eta} min</span><span>🛵 ${money(r.delivery_fee)}</span>${r.is_open ? '' : html`<span class="badge err">Closed</span>`}</div></div></a>`;

const CUISINE_ICON = { Ghanaian: '🍲', Burgers: '🍔', Pizza: '🍕', Healthy: '🥗', Asian: '🍜' };
const stars5 = (r) => html`<span class="stars5" aria-label="${r || 0} stars">${'★'.repeat(Math.round(r || 5))}</span>`;
async function home(_, q, el) {
  const [cuis, list, pop] = await Promise.all([api('/cuisines'), api('/restaurants?' + new URLSearchParams(q)), api('/popular')]);
  const rById = Object.fromEntries(list.map((r) => [r.id, r]));
  const tab = q.tab || '';
  const goods = pop.filter((m) => !tab || rById[m.restaurant_id]?.cuisine === tab);
  const landing = !q.q && !q.cuisine;
  el.innerHTML = String(html`${landing ? html`<section class="hero bleed"><div class="wrap hero__in">
      <div class="hero__copy"><h1>Express<br><span>Home Delivery</span></h1>
        <p>Order from the best kitchens near you. Pay with mobile money or card, then follow your rider live from the kitchen to your door.</p>
        <form id="s" class="hero__search"><input name="q" placeholder="Search jollof, burgers, pizza…" aria-label="Search food"><button class="btn primary">Order now</button></form></div>
      <div class="hero__art"><img src="/img/hero.jpg?w=1100" alt="Delivery rider on a scooter at night"></div></div></section>
    <div class="cats">${cuis.slice(0, 4).map((c) => html`<a class="cat" href="#/?cuisine=${encodeURIComponent(c.name)}"><span class="cat__ic">${CUISINE_ICON[c.name] || '🍽️'}</span><b>${c.name}</b></a>`)}</div>
    <section class="goods"><p class="kicker">Quick pick</p><h2>Popular Goods</h2>
      <div class="tabs2"><a class="${!tab ? 'on' : ''}" href="#/">All</a>${cuis.map((c) => html`<a class="${tab === c.name ? 'on' : ''}" href="#/?tab=${encodeURIComponent(c.name)}">${c.name}</a>`)}</div>
      <div class="goods__grid">${goods.slice(0, 8).map((m) => html`<div class="good"><a href="#/r/${m.restaurant_id}" class="good__img"><img loading="lazy" src="${m.image}" alt="${m.name}"></a>${stars5(rById[m.restaurant_id]?.rating)}
        <b>${m.name}</b><p>${m.description}</p><span class="good__price">${money(m.price)}</span><button class="btn primary sm" data-act="add" data-id="${m.id}">Add to cart</button></div>`)}
        ${goods.length ? '' : html`<p class="muted">No popular dishes in this category yet.</p>`}</div></section>` : ''}
  <div class="section-title"><h2>${q.q ? `Results for “${q.q}”` : q.cuisine ? q.cuisine + ' restaurants' : 'Restaurants near you'}</h2>${landing ? '' : html`<a href="#/">← All food</a>`}</div>
  <div class="row mb">${landing ? '' : html`<a class="chip ${!q.cuisine ? 'on' : ''}" href="#/">All</a>${cuis.map((c) => html`<a class="chip ${q.cuisine === c.name ? 'on' : ''}" href="#/?cuisine=${encodeURIComponent(c.name)}">${c.name}</a>`)}`}</div>
  ${list.length ? html`<div class="grid" style="--min:270px">${list.map(restCard)}</div>` : html`<div class="empty">Nothing found. <a href="#/">See all restaurants</a></div>`}`);
  el.querySelector('#s')?.addEventListener('submit', (e) => { e.preventDefault(); location.hash = '#/?q=' + encodeURIComponent(e.target.q.value); });
  actions(el, { add: (btn) => { const m = pop.find((x) => x.id === +btn.dataset.id); const r = rById[m.restaurant_id]; if (!r?.is_open) return toast(`${m.restaurant} is closed right now`, 'err'); Basket.add(r, m); } });
}

async function restaurant({ id }, _, el) {
  const r = await api('/restaurants/' + id); const cats = [...new Set(r.menu.map((m) => m.category))];
  el.innerHTML = String(html`<div class="banner mb"><img src="${r.image}" alt=""><div class="info"><h1 style="margin:0">${r.name}</h1><div>${r.cuisine} · ${r.area} · ⏱ ${r.eta} min · 🛵 ${money(r.delivery_fee)}${r.min_order ? ` · min ${money(r.min_order)}` : ''}${r.rating ? ` · ★ ${r.rating} (${r.reviews})` : ''}</div></div></div>
  ${r.is_open ? '' : html`<div class="card mb" style="border-color:var(--err)">This restaurant is closed right now. You can browse the menu but not order.</div>`}
  <div class="cols-2"><section><p class="muted">${r.description}</p><div class="row mb">${cats.map((c) => html`<a class="chip" href="#cat-${c}" onclick="event.preventDefault();document.getElementById('cat-${c}').scrollIntoView({behavior:'smooth'})">${c}</a>`)}</div>
    ${cats.map((c) => html`<h2 id="cat-${c}" class="mt">${c}</h2><div class="stack">${r.menu.filter((m) => m.category === c).map((m) => html`<div class="menu-item ${m.available ? '' : 'off'}"><div class="stack" style="gap:4px">
      <strong>${m.name} ${m.popular ? html`<span class="badge warn">Popular</span>` : ''}</strong><span class="muted small">${m.description}</span><b>${money(m.price)}</b>
      ${m.available && r.is_open ? html`<button class="btn sm primary add" data-act="add" data-id="${m.id}">+ Add</button>` : m.available ? '' : html`<span class="badge err">Sold out</span>`}</div>
      ${m.image ? html`<img loading="lazy" src="${m.image}" alt="">` : html`<span></span>`}</div>`)}</div>`)}</section>
  <aside><div class="card" style="position:sticky;top:84px"><h3>Reviews</h3>${r.reviewList.length ? r.reviewList.map((v) => html`<p class="small"><b>${v.name}</b> ★${v.rating}<br><span class="muted">${v.comment}</span></p>`) : html`<p class="muted small">No reviews yet.</p>`}
    <a class="btn primary block mt" href="#/basket">View basket</a></div></aside></div>`);
  actions(el, { add: (b) => Basket.add(r, r.menu.find((m) => m.id === +b.dataset.id)) });
}

async function basket(_, __, el) {
  const pay = await api('/paystack/config').catch(() => ({ enabled: false }));
  const draw = () => {
    const b = Basket.get(); const sub = b.items.reduce((s, i) => s + i.price * i.qty, 0); const fee = b.restaurant?.delivery_fee || 0;
    if (!b.items.length) { el.innerHTML = '<div class="empty"><h3>Your basket is empty</h3><a class="btn primary" href="#/">Find something tasty</a></div>'; return; }
    const short = b.restaurant.min_order && sub < b.restaurant.min_order;
    el.innerHTML = String(html`<h1>Basket · ${b.restaurant.name}</h1><div class="cols-2"><div class="card">${b.items.map((i, ix) => html`<div class="row between" style="padding:10px 0;border-bottom:1px solid var(--line)"><span><b>${i.name}</b><div class="muted small">${money(i.price)}</div></span>
      <span class="row"><button class="btn sm" data-act="dec" data-i="${ix}" aria-label="Less">−</button><b>${i.qty}</b><button class="btn sm" data-act="inc" data-i="${ix}" aria-label="More">+</button><b style="min-width:90px;text-align:right">${money(i.price * i.qty)}</b></span></div>`)}
      <div class="row between mt"><span>Subtotal</span><b>${money(sub)}</b></div><div class="row between"><span>Delivery</span><b>${money(fee)}</b></div><div class="row between" style="font-size:1.2rem"><span>Total</span><b>${money(sub + fee)}</b></div>
      ${short ? html`<p class="badge err mt">Add ${money(b.restaurant.min_order - sub)} more to reach the minimum order</p>` : ''}</div>
    <form class="card stack" id="co" style="align-self:start"><h3 style="margin:0">Delivery details</h3>
      ${UI.user?.role === 'customer' ? html`<label>Address / landmark<textarea name="address" required placeholder="House no., street, nearby landmark"></textarea></label><label>Phone<input name="phone" type="tel" required></label><label>Note for the kitchen<input name="note" placeholder="Less pepper, please"></label>
        <fieldset class="stack" style="border:0;padding:0;margin:0"><legend class="small" style="font-weight:600;margin-bottom:6px">Payment</legend>
          <label class="row" style="font-weight:500"><input type="radio" name="payment_method" value="paystack" ${pay.enabled ? 'checked' : 'disabled'}> Mobile money / card (Paystack)${pay.enabled ? '' : html` <span class="muted small">— not set up yet</span>`}</label>
          <label class="row" style="font-weight:500"><input type="radio" name="payment_method" value="cash" ${pay.enabled ? '' : 'checked'}> Cash on delivery</label></fieldset>
        <button class="btn primary block" ${short ? 'disabled' : ''}>Place order · ${money(sub + fee)}</button>` : html`<a class="btn primary block" href="#/login">Log in as a customer to order</a>`}</form></div>`);
    el.querySelector('#co')?.addEventListener('submit', async (e) => {
      e.preventDefault(); const btn = e.target.querySelector('button'); btn.disabled = true;
      try {
        const o = await api.post('/orders', { ...formData(e.target), restaurant_id: b.restaurant.id, items: b.items.map(({ item_id, qty }) => ({ item_id, qty })) });
        Basket.set({ items: [] });
        if (o.authorization_url) { toast('Redirecting to Paystack…'); location.href = o.authorization_url; return; }
        toast('Order placed!'); location.hash = '#/order/' + o.id;
      } catch (err) { toast(err.message, 'err'); btn.disabled = false; }
    });
  };
  const change = (ix, d) => { const b = Basket.get(); b.items[ix].qty += d; if (b.items[ix].qty <= 0) b.items.splice(ix, 1); if (!b.items.length) delete b.restaurant; Basket.set(b); draw(); };
  actions(el, { inc: (x) => change(+x.dataset.i, 1), dec: (x) => change(+x.dataset.i, -1) });
  draw();
}

function steps(o) {
  const at = FLOW.indexOf(o.status);
  return html`<div class="steps">${FLOW.map((s, i) => html`<div class="${i < at || o.status === 'delivered' ? 'done' : i === at ? 'done now' : ''}"><i></i>${LABEL[s]}${o.timeline[s] ? html`<span class="muted">${new Date(o.timeline[s]).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>` : ''}</div>`)}</div>`;
}
async function order({ id }, q, el) {
  requireUser(); clearInterval(poll);
  if (q.payment === 'success') toast('Payment received!'); else if (q.payment === 'failed') toast('Payment was not completed', 'err');
  const draw = async () => {
    if (!location.hash.startsWith('#/order/' + id)) return clearInterval(poll);
    const o = await api('/orders/' + id);
    el.innerHTML = String(html`<p><a href="#/orders">← My orders</a></p><div class="row between"><h1 style="margin:0">Order #${o.id} · ${o.restaurant}</h1>${sBadge(o.status)}</div>
    ${o.status === 'cancelled' ? '' : o.status === 'awaiting_payment' ? html`<div class="card mt row between"><span>We're waiting for your payment of <b>${money(o.total)}</b>.</span><button class="btn primary" data-act="pay">Pay with Paystack</button></div>` : steps(o)}
    <div class="cols-2"><div class="card">${o.items.map((i) => html`<div class="row between"><span>${i.qty} × ${i.name}</span><span>${money(i.price * i.qty)}</span></div>`)}
      <hr style="border:0;border-top:1px solid var(--line)"><div class="row between"><span>Delivery</span><span>${money(o.delivery_fee)}</span></div><div class="row between"><b>Total</b><b>${money(o.total)}</b></div>
      <p class="small muted mt">${o.payment_method === 'paystack' ? 'Paid online' : 'Cash on delivery'} · ${o.payment_status}</p></div>
    <div class="card stack" style="align-self:start"><span><b>Deliver to:</b> ${o.address}</span><span><b>Phone:</b> ${o.phone}</span>${o.rider ? html`<span><b>Rider:</b> ${o.rider} 🛵</span>` : ''}${o.note ? html`<span><b>Note:</b> ${o.note}</span>` : ''}
      ${['placed', 'awaiting_payment'].includes(o.status) && UI.user.role === 'customer' ? html`<button class="btn danger" data-act="cancel">Cancel order</button>` : ''}
      ${o.status === 'delivered' && UI.user.role === 'customer' && !o.reviewed ? html`<form id="rv" class="stack"><b>How was it?</b><select name="rating" aria-label="Rating">${[5, 4, 3, 2, 1].map((n) => html`<option value="${n}">${'★'.repeat(n)}</option>`)}</select><input name="comment" placeholder="Comment (optional)"><button class="btn">Send review</button></form>` : ''}</div></div>`);
    el.querySelector('#rv')?.addEventListener('submit', async (e) => { e.preventDefault(); await api.post(`/orders/${id}/review`, formData(e.target)); toast('Thanks for the review!'); draw(); });
    if (['delivered', 'cancelled'].includes(o.status)) clearInterval(poll);
  };
  actions(el, {
    cancel: async () => { if (!confirm('Cancel this order?')) return; await api.put(`/orders/${id}/status`, { status: 'cancelled' }); toast('Order cancelled'); draw(); },
    pay: async () => { const r = await api.post(`/orders/${id}/pay`); location.href = r.authorization_url; },
  });
  await draw(); poll = setInterval(() => draw().catch(() => {}), 5000);
}
async function orders() {
  requireUser('customer'); const list = await api('/orders');
  return html`<h1>My orders</h1>${list.length ? html`<div class="stack">${list.map((o) => html`<a class="card row between" href="#/order/${o.id}" style="color:inherit"><div class="row"><img src="${o.restaurant_image}" alt="" style="width:56px;height:56px;border-radius:12px;object-fit:cover"><div><b>${o.restaurant}</b><div class="muted small">#${o.id} · ${o.items.reduce((s, i) => s + i.qty, 0)} items · ${ago(o.created_at)}</div></div></div><div class="row">${sBadge(o.status)}<b>${money(o.total)}</b></div></a>`)}</div>`
    : html`<div class="empty"><h3>No orders yet</h3><a class="btn primary" href="#/">Order food</a></div>`}`;
}

// ---------- restaurant owner ----------
async function kitchen(_, __, el) {
  requireUser('restaurant'); clearInterval(poll);
  const draw = async () => {
    if (location.hash !== '#/kitchen') return clearInterval(poll);
    const [r, list] = await Promise.all([api('/owner/restaurant'), api('/orders')]);
    if (!r) { el.innerHTML = '<div class="empty"><h3>Set up your restaurant first</h3><a class="btn primary" href="#/menu">Create restaurant</a></div>'; return; }
    const cols = [['New', ['placed']], ['Accepted', ['accepted']], ['Cooking', ['preparing']], ['Waiting for rider', ['ready', 'picked_up']]];
    const next = { placed: ['accepted', 'Accept'], accepted: ['preparing', 'Start cooking'], preparing: ['ready', 'Ready for pickup'] };
    el.innerHTML = String(html`<div class="row between mb"><h1 style="margin:0">${r.name} · kitchen</h1><label class="row" style="font-weight:600"><input type="checkbox" id="open" ${r.is_open ? 'checked' : ''}> ${r.is_open ? 'Open for orders' : 'Closed'}</label></div>
    <div class="grid mb" style="--min:170px">${[["Today's orders", r.stats.orders], ['Active now', r.stats.active || 0], ['Revenue today', money(r.stats.revenue)]].map(([k, v]) => html`<div class="card stat"><span>${k}</span><b>${v}</b></div>`)}</div>
    <div class="kcol">${cols.map(([title, ss]) => html`<div><h3 style="margin:6px">${title}</h3>${list.filter((o) => ss.includes(o.status)).map((o) => html`<div class="ticket"><div class="row between"><b>#${o.id}</b><span class="small muted">${ago(o.created_at)}</span></div>
      ${o.items.map((i) => html`<span class="small">${i.qty} × ${i.name}</span>`)}${o.note ? html`<span class="small" style="color:var(--primary)">“${o.note}”</span>` : ''}<span class="small muted">${o.customer} · ${o.payment_method === 'paystack' ? 'Paid' : 'Cash'} · ${money(o.total)}</span>
      ${next[o.status] ? html`<button class="btn sm primary" data-act="move" data-id="${o.id}" data-s="${next[o.status][0]}">${next[o.status][1]}</button>` : html`<span class="badge info">${LABEL[o.status]}${o.rider ? ' · ' + o.rider : ''}</span>`}
      ${['placed', 'accepted'].includes(o.status) ? html`<button class="btn sm ghost danger" data-act="move" data-id="${o.id}" data-s="cancelled">Reject</button>` : ''}</div>`)}</div>`)}</div>
    <h3 class="mt">Recently completed</h3><div class="card flush table-wrap"><table><tbody>${list.filter((o) => ['delivered', 'cancelled'].includes(o.status)).slice(0, 10).map((o) => html`<tr><td>#${o.id}</td><td>${o.customer}</td><td>${money(o.total)}</td><td>${sBadge(o.status)}</td><td class="small muted">${ago(o.created_at)}</td></tr>`)}</tbody></table></div>`);
    el.querySelector('#open').onchange = async (e) => { await api.put('/owner/restaurant', { is_open: e.target.checked }); toast(e.target.checked ? "You're open" : "You're closed"); draw(); };
  };
  actions(el, { move: async (b) => { await api.put(`/orders/${b.dataset.id}/status`, { status: b.dataset.s }); toast(LABEL[b.dataset.s]); draw(); } });
  await draw(); poll = setInterval(() => draw().catch(() => {}), 8000);
}
async function menu(_, __, el) {
  requireUser('restaurant'); const r = await api('/owner/restaurant');
  const itemForm = (m = {}) => html`<form id="mf" class="stack"><h2>${m.id ? 'Edit dish' : 'New dish'}</h2><label>Name<input name="name" required value="${m.name || ''}"></label><label>Description<input name="description" value="${m.description || ''}"></label>
    <div class="row"><label class="grow">Category<input name="category" value="${m.category || 'Mains'}"></label><label class="grow">Price (GHS)<input name="price" type="number" min="0" step="0.5" required value="${m.price ?? ''}"></label></div>
    <label class="row" style="font-weight:500"><input type="checkbox" name="popular" ${m.popular ? 'checked' : ''}> Mark as popular</label><label>Photo<input name="file" type="file" accept="image/*"></label><button class="btn primary">Save</button></form>`;
  el.innerHTML = String(html`<div class="cols-2"><section>${r ? html`<div class="row between"><h1 style="margin:0">Menu</h1><button class="btn primary" data-act="add">+ Add dish</button></div>
    <div class="card flush table-wrap mt"><table><thead><tr><th></th><th>Dish</th><th>Price</th><th>Available</th><th></th></tr></thead><tbody>${r.menu.map((m) => html`<tr><td>${m.image ? html`<img src="${m.image}" alt="" style="width:48px;height:48px;border-radius:8px;object-fit:cover">` : ''}</td><td><b>${m.name}</b><div class="muted small">${m.category}${m.popular ? ' · popular' : ''}</div></td><td>${money(m.price)}</td>
      <td><input type="checkbox" data-avail="${m.id}" ${m.available ? 'checked' : ''} aria-label="Available"></td><td class="right"><button class="btn sm" data-act="edit" data-id="${m.id}">Edit</button> <button class="btn sm ghost danger" data-act="del" data-id="${m.id}">Delete</button></td></tr>`)}</tbody></table></div>`
    : html`<div class="empty"><h3>Create your restaurant to start selling</h3></div>`}</section>
  <form class="card stack" id="rf" style="align-self:start"><h3 style="margin:0">Restaurant settings</h3><label>Name<input name="name" required value="${r?.name || ''}"></label><label>Cuisine<input name="cuisine" required value="${r?.cuisine || ''}" placeholder="Ghanaian, Pizza…"></label>
    <label>Description<textarea name="description">${r?.description || ''}</textarea></label><div class="row"><label class="grow">Address<input name="address" value="${r?.address || ''}"></label><label class="grow">Area<input name="area" value="${r?.area || ''}"></label></div>
    <div class="row"><label class="grow">Delivery fee<input name="delivery_fee" type="number" min="0" value="${r?.delivery_fee ?? 10}"></label><label class="grow">Min order<input name="min_order" type="number" min="0" value="${r?.min_order ?? 0}"></label><label class="grow">ETA (min)<input name="eta" value="${r?.eta || '25–35'}"></label></div>
    <label>Cover photo<input name="file" type="file" accept="image/*"></label><button class="btn primary">${r ? 'Save settings' : 'Create restaurant'}</button></form></div>`);
  const reload = () => menu(_, __, el);
  const read = async (f) => { const d = formData(f); delete d.file; const img = await fileToDataUrl(f.file.files[0]); if (img) d.image = img; return d; };
  el.querySelector('#rf').onsubmit = async (e) => { e.preventDefault(); try { await api.put('/owner/restaurant', await read(e.target)); toast('Saved'); reload(); } catch (err) { toast(err.message, 'err'); } };
  el.querySelectorAll('[data-avail]').forEach((c) => c.onchange = async () => { await api.put('/owner/menu/' + c.dataset.avail, { available: c.checked }); toast(c.checked ? 'Back on the menu' : 'Marked sold out'); });
  const bind = (submit) => (m, close) => m.querySelector('#mf').onsubmit = async (e) => { e.preventDefault(); try { const d = await read(e.target); d.popular = !!d.popular; await submit(d); close(); reload(); } catch (err) { toast(err.message, 'err'); } };
  actions(el, {
    add: () => modal(String(itemForm()), { onMount: bind((d) => api.post('/owner/menu', d)) }),
    edit: (b) => { const m = r.menu.find((x) => x.id === +b.dataset.id); modal(String(itemForm(m)), { onMount: bind((d) => api.put('/owner/menu/' + m.id, d)) }); },
    del: async (b) => { if (!confirm('Delete this dish?')) return; await api.del('/owner/menu/' + b.dataset.id); reload(); },
  });
}

// ---------- rider ----------
async function rider(_, __, el) {
  requireUser('rider'); clearInterval(poll);
  const draw = async () => {
    if (location.hash !== '#/rider') return clearInterval(poll);
    const [list, s] = await Promise.all([api('/orders'), api('/rider/stats')]);
    const mine = list.filter((o) => o.status === 'picked_up'), open = list.filter((o) => o.status === 'ready' && !o.rider_id);
    const card = (o, btn) => html`<div class="card stack"><div class="row between"><b>#${o.id} · ${o.restaurant}</b><b>${money(o.delivery_fee)} fee</b></div>
      <span class="small">📍 Pickup: ${o.restaurant_address}</span><span class="small">🏠 Drop-off: ${o.address} · ${o.phone}</span><span class="small muted">${o.payment_method === 'cash' ? `Collect ${money(o.total)} cash` : 'Already paid'}</span>${btn}</div>`;
    el.innerHTML = String(html`<h1>Deliveries</h1><div class="grid mb" style="--min:170px"><div class="card stat"><span>Completed trips</span><b>${s.trips}</b></div><div class="card stat"><span>Earned</span><b>${money(s.earned)}</b></div></div>
    <h2>On my bike (${mine.length})</h2>${mine.length ? html`<div class="grid">${mine.map((o) => card(o, html`<button class="btn primary" data-act="move" data-id="${o.id}" data-s="delivered">Mark delivered</button>`))}</div>` : html`<p class="muted">Nothing right now.</p>`}
    <h2 class="mt">Ready for pickup (${open.length})</h2>${open.length ? html`<div class="grid">${open.map((o) => card(o, html`<button class="btn" data-act="move" data-id="${o.id}" data-s="picked_up">Pick up this order</button>`))}</div>` : html`<p class="muted">No orders waiting. This page refreshes on its own.</p>`}`);
  };
  actions(el, { move: async (b) => { await api.put(`/orders/${b.dataset.id}/status`, { status: b.dataset.s }); toast(LABEL[b.dataset.s]); draw(); } });
  await draw(); poll = setInterval(() => draw().catch(() => {}), 8000);
}

const landing = () => ({ restaurant: '#/kitchen', rider: '#/rider' }[UI.user.role] || '#/');
UI.router({
  '/': home, '/r/:id': restaurant, '/basket': basket, '/order/:id': order, '/orders': orders, '/kitchen': kitchen, '/menu': menu, '/rider': rider,
  '/profile': () => { const u = requireUser(); return html`<section class="auth-card card row">${UI.avatar(u, 56)}<div><h2 style="margin:0">${u.name}</h2><span class="muted">${u.email}</span> <span class="badge info">${u.role}</span></div></section>`; },
  '/login': () => authView({ title: 'Welcome back', demo: [{ label: 'Customer', email: 'customer@chowgo.test' }, { label: 'Restaurant', email: 'restaurant@chowgo.test' }, { label: 'Rider', email: 'rider@chowgo.test' }], onDone: () => (location.hash = landing()) }),
  '/register': () => authView({ mode: 'register', roles: [{ value: 'customer', label: 'Customer' }, { value: 'restaurant', label: 'Restaurant owner' }, { value: 'rider', label: 'Delivery rider' }], onDone: () => (location.hash = UI.user.role === 'restaurant' ? '#/menu' : landing()) }),
}, { before: shell });

# ChowGo — Food delivery

![Screenshot](docs/screenshot.webp)

Order from local restaurants, pay with Paystack or cash, and track the order live from kitchen to doorstep.

**Live demo:** https://keli-chowgo.onrender.com *(free hosting: the first visit after a quiet spell can take up to a minute to wake up, and demo data resets then)*

## Features
- Restaurants, menus, popular dishes, one-restaurant basket with minimum order
- Paystack or cash on delivery; live order tracking
- Kitchen board: accept, cook, ready; open/close the restaurant; menu editor
- Rider app: pick up ready orders, mark delivered, see earnings

## Demo accounts
Password for all: `password` (there are one-click buttons on the login page)

| Role | Email |
|------|-------|
| Customer | customer@chowgo.test |
| Restaurant | restaurant@chowgo.test |
| Rider | rider@chowgo.test |

## Tech
- **Back end:** Node.js 22 with zero npm dependencies: a custom HTTP router, built-in `node:sqlite` database, scrypt password hashing, HMAC-signed tokens, role and ownership checks on every route
- **Front end:** vanilla JavaScript single-page app with hash routing and escaped HTML templates
- **Payments:** Paystack, initialised and verified server-side, with webhook signature checks and amount verification

## Run locally
```bash
node server.js          # http://localhost:3008
```
Requires Node.js 22.5+. The database (`data/app.db`) is created and filled with demo data on first start.

### Paystack
Copy `.env.example` to `.env` and add your `PAYSTACK_SECRET_KEY` / `PAYSTACK_PUBLIC_KEY` (test keys start with `sk_test_` / `pk_test_`). Never commit `.env`.

## Credits
Original code by [Ernest Kekeli Wemegah](https://keli-1.github.io), inspired by the features of food-delivery projects. Photos from [Unsplash](https://unsplash.com).

const style = `body{font:17px/1.45 -apple-system,system-ui,sans-serif;margin:0;padding:20px;color:#1f2328;background:#fff}
h1{font-size:28px;margin:0 0 8px}h2{font-size:20px}
a{color:#2563eb}button{font:inherit;padding:10px 16px;border:0;border-radius:10px;background:#2563eb;color:#fff}
.card{border:1px solid #d0d7de;border-radius:14px;padding:14px;margin:14px 0}
img{max-width:100%;border-radius:12px}
@media (prefers-color-scheme:dark){body{background:#111;color:#eee}.card{border-color:#444}a{color:#7aa7ff}}`;

const page = (title: string, body: string): string =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><link rel="stylesheet" href="style.css"></head><body>${body}</body></html>`;

const results = (seconds: number): string =>
  page(
    "Checkout results",
    `<h1 data-tid="title">Checkout results</h1>
<p data-tid="lead">Payment took <strong>${seconds} seconds</strong> on average.</p>
<div class="card" data-tid="counter"><p>A script counts your taps: <b id="count">0</b></p><button id="add" data-tid="add">Count</button></div>
<div class="card" data-tid="links"><p><a href="details.html" data-tid="to-details">The details</a></p>
<p><a href="missing.html" data-tid="to-missing">A page that is not there</a></p>
<p><a href="https://example.com/" data-tid="to-web">A page on the web</a></p></div>
<img src="picture.png" alt="The page on a small phone" data-tid="picture">
<script src="count.js"></script>`,
  );

/** The page's own files by path, without its picture. */
export const PAGE: Readonly<Record<string, string>> = {
  "index.html": results(41),
  "details.html": page(
    "Details",
    `<h1 data-tid="title">Details</h1><p><a href="index.html" data-tid="back">Back to the results</a></p>${Array.from(
      { length: 24 },
      (_, index) =>
        `<h2 data-tid="step-${index + 1}">Step ${index + 1}</h2><p data-tid="text-${index + 1}">What people did in step ${index + 1}, in a paragraph that makes this page long enough to scroll.</p>`,
    ).join("")}`,
  ),
  "style.css": style,
  "count.js":
    "let taps=0;document.getElementById('add').addEventListener('click',()=>{taps+=1;document.getElementById('count').textContent=String(taps)});",
};
export const PAGE_BEFORE: Readonly<Record<string, string>> = {
  ...PAGE,
  "index.html": results(53),
};

const screen = (title: string, body: string): string =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><link rel="stylesheet" href="../assets/board.css"></head><body><header data-tid="bar">${title}</header><main>${body}</main></body></html>`;

const boardStyle = `*{box-sizing:border-box}body{font:16px/1.4 -apple-system,system-ui,sans-serif;margin:0;background:#f6f7f9;color:#1f2328}
header{padding:56px 16px 12px;font-weight:600;font-size:20px;background:#fff;border-bottom:1px solid #e3e6ea}
main{padding:16px}.row{background:#fff;border-radius:12px;padding:14px;margin-bottom:10px}
a.pay{display:block;text-align:center;text-decoration:none;background:#2563eb;color:#fff;border-radius:14px;padding:15px;font-weight:600}
input{width:100%;font:inherit;padding:12px;border:1px solid #d0d7de;border-radius:10px;margin-bottom:10px}`;

export const BOARDS: Readonly<Record<string, string>> = {
  "assets/board.css": boardStyle,
  "boards/cart.html": screen(
    "Your cart",
    `<div class="row" data-tid="item-1">Blue mug, 12.00</div><div class="row" data-tid="item-2">Green mug, 12.00</div><a class="pay" href="address.html" data-tid="next">Go to checkout</a>`,
  ),
  "boards/address.html": screen(
    "Delivery",
    `<div class="row" data-tid="saved">1 Sample Street, Apartment 12</div><a class="pay" href="payment.html" data-tid="next">Use this address</a><p data-tid="other"><a href="form.html">Another address</a></p>`,
  ),
  "boards/form.html": screen(
    "New address",
    `<input placeholder="Name" data-tid="name"><input placeholder="Street" data-tid="street"><input placeholder="Town" data-tid="town"><a class="pay" href="payment.html" data-tid="next">Save</a>`,
  ),
  "boards/payment.html": screen(
    "Payment",
    `<div class="row" data-tid="total">Total, 24.00</div><a class="pay" href="cart.html" data-tid="next">Pay</a>`,
  ),
  "boards/wide.html": screen(
    "On a computer",
    `<div class="row" data-tid="wide">The same steps side by side on a wide screen.</div>`,
  ),
};

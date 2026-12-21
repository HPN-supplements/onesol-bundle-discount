/**
 * Sets the "combines with" options on the existing "Bundle Builder Discount"
 * automatic discount of onesolsupps.myshopify.com.
 *
 * Why: the bundle discount was set to NOT combine with other product discounts,
 * so when a free gift (e.g. Promo Engine "New Year's Gift") is in the cart,
 * Shopify keeps the bigger discount (the gift) and drops the bundle discount.
 * Only the owning app can change this setting, so it's done with the app's
 * credentials, like set-bundle-schedule.onesol.mjs.
 *
 * 1. export SHOPIFY_CLIENT_SECRET="shpss_..."   (Mac)  /  $env:SHOPIFY_CLIENT_SECRET="shpss_..."  (Windows)
 * 2. node set-bundle-combinations.onesol.mjs --dry-run   (prints current + new, writes nothing)
 *    node set-bundle-combinations.onesol.mjs             (writes it)
 * 3. Open the printed URL while logged into the store admin; the script exits when done.
 *
 * To undo: change COMBINES_WITH.productDiscounts back to false and run again.
 */

import http from 'node:http';
import crypto from 'node:crypto';

const CLIENT_ID      = '7c4b3a3e21cbf6eb40a93e504827edc0';
const CLIENT_SECRET  = process.env.SHOPIFY_CLIENT_SECRET_ONESOL || process.env.SHOPIFY_CLIENT_SECRET;
const SHOP           = 'onesolsupps.myshopify.com';
const SCOPES         = 'write_discounts,read_discounts';
const REDIRECT_URI   = 'http://localhost:3456/callback';
const API_VERSION    = '2026-01';
const DISCOUNT_TITLE = 'Bundle Builder Discount';
const COMBINES_WITH  = { productDiscounts: true, orderDiscounts: true, shippingDiscounts: true };
const DRY_RUN        = process.argv.includes('--dry-run');

if (!CLIENT_SECRET) {
  console.error('\nMissing SHOPIFY_CLIENT_SECRET environment variable.');
  console.error('Mac:     export SHOPIFY_CLIENT_SECRET="shpss_..."');
  console.error('Windows: $env:SHOPIFY_CLIENT_SECRET="shpss_..."\n');
  process.exit(1);
}

const nonce = crypto.randomBytes(16).toString('hex');

function buildAuthUrl() {
  const params = new URLSearchParams({
    client_id: CLIENT_ID,
    scope: SCOPES,
    redirect_uri: REDIRECT_URI,
    state: nonce,
    grant_options: '',
  });
  return `https://${SHOP}/admin/oauth/authorize?${params}`;
}

async function exchangeToken(code) {
  const res = await fetch(`https://${SHOP}/admin/oauth/access_token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, code }),
  });
  const data = await res.json();
  return data.access_token;
}

async function gql(token, query, variables) {
  const res = await fetch(`https://${SHOP}/admin/api/${API_VERSION}/graphql.json`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token },
    body: JSON.stringify({ query, variables }),
  });
  const data = await res.json();
  if (data.errors) throw new Error('API errors: ' + JSON.stringify(data.errors));
  return data.data;
}

async function apply(token) {
  const found = await gql(token, `
    query($search: String!) {
      discountNodes(first: 50, query: $search) {
        nodes {
          id
          discount {
            __typename
            ... on DiscountAutomaticApp {
              title
              status
              combinesWith { productDiscounts orderDiscounts shippingDiscounts }
            }
          }
        }
      }
    }
  `, { search: 'title:*Bundle*' });

  const matches = found.discountNodes.nodes.filter(
    (n) => n.discount?.__typename === 'DiscountAutomaticApp' && n.discount.title === DISCOUNT_TITLE,
  );
  if (matches.length !== 1) {
    throw new Error(`Expected exactly 1 app discount titled "${DISCOUNT_TITLE}", found ${matches.length}.`);
  }
  const node = matches[0];
  console.log(`Discount: ${node.id} (${node.discount.status})`);
  console.log('Current combinesWith:', JSON.stringify(node.discount.combinesWith));
  console.log('New combinesWith:    ', JSON.stringify(COMBINES_WITH));

  if (DRY_RUN) {
    console.log('\n--dry-run: nothing written.');
    return;
  }

  const result = await gql(token, `
    mutation($id: ID!, $input: DiscountAutomaticAppInput!) {
      discountAutomaticAppUpdate(id: $id, automaticAppDiscount: $input) {
        automaticAppDiscount {
          title
          status
          combinesWith { productDiscounts orderDiscounts shippingDiscounts }
        }
        userErrors { field message }
      }
    }
  `, { id: node.id, input: { combinesWith: COMBINES_WITH } });

  const { automaticAppDiscount, userErrors } = result.discountAutomaticAppUpdate;
  if (userErrors.length) throw new Error('User errors: ' + JSON.stringify(userErrors));
  console.log('\nSaved:', JSON.stringify(automaticAppDiscount, null, 2));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost:3456');

  if (url.pathname !== '/callback') {
    res.writeHead(404);
    res.end('Not found');
    return;
  }
  if (url.searchParams.get('state') !== nonce) {
    res.writeHead(400);
    res.end('State mismatch, try again.');
    return;
  }

  let ok = true;
  try {
    const token = await exchangeToken(url.searchParams.get('code'));
    if (!token) throw new Error('Could not obtain an access token.');
    await apply(token);
  } catch (err) {
    ok = false;
    console.error('\nFailed:', err.message);
  }

  res.writeHead(200, { 'Content-Type': 'text/html' });
  res.end(ok ? '<h1>Done</h1><p>Check your terminal. You can close this tab.</p>' : '<h1>Failed</h1><p>Check your terminal.</p>');
  setTimeout(() => { server.close(); process.exit(ok ? 0 : 1); }, 1000);
});

server.listen(3456, () => {
  console.log(DRY_RUN ? '\n(dry run)\n' : '');
  console.log('Open this URL in your browser to authorize the app:\n');
  console.log('  ' + buildAuthUrl() + '\n');
  console.log('Waiting for callback on http://localhost:3456/callback ...');
});

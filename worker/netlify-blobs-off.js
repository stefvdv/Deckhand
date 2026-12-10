// On Cloudflare the Netlify storage library is never used: the server code
// gets its store from worker/store.js. This stands in for it when bundling.
export function getStore(){ throw new Error('Netlify Blobs is not available on Cloudflare'); }

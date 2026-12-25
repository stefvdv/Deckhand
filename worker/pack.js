/* Deckhand 4.88: long texts are stored packed (deflate, written as base64),
   so several times as many decks fit in the free database. A packed text
   starts with "~z1:"; anything else is plain text from before, and both are
   read. For sync the device does the packing (the free plan gives a request
   10 ms), and the server only unpacks for an app from before 4.88.
   Never go back to a server from before 4.88: it cannot read packed rows. */
import zlib from 'node:zlib';
export const PACKED = '~z1:';
const MIN = 1500, MAX_OUT = 12_000_000;
export const isPacked = (s)=>typeof s === 'string' && s.startsWith(PACKED);
export function unpack(s){
  if(!isPacked(s)) return s;
  return zlib.inflateRawSync(Buffer.from(s.slice(PACKED.length), 'base64'), { maxOutputLength: MAX_OUT }).toString('utf8');
}
/* the packed text, or the text itself when packing gains nothing */
export function pack(s, level){
  if(typeof s !== 'string' || s.length < MIN || isPacked(s)) return s;
  try{
    const z = PACKED + zlib.deflateRawSync(s, { level: level || (s.length > 200_000 ? 1 : 4) }).toString('base64');
    return z.length < s.length * 0.9 && unpack(z) === s ? z : s;
  }catch(e){ return s; }
}

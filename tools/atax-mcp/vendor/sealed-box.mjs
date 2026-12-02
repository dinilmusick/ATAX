import nacl from './tweetnacl-sealed-box.cjs';
import blake from './blake2b.cjs';

const concat = (a,b) => {
  const out = new Uint8Array(a.length+b.length);
  out.set(a,0);
  out.set(b,a.length);
  return out;
};

export function seal(message, publicKey) {
  const ephemeral=nacl.box.keyPair();
  const nonce=blake.blake2b(concat(ephemeral.publicKey,publicKey),null,nacl.box.nonceLength);
  const boxed=nacl.box(message,nonce,publicKey,ephemeral.secretKey);
  const out=concat(ephemeral.publicKey,boxed);
  ephemeral.secretKey.fill(0);
  return out;
}

export default {seal};

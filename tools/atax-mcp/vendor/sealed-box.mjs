import './tweetnacl-sealed-box.js';

const nacl = globalThis.nacl;
if(!nacl?.sealedbox) throw new Error('Vendored sealed-box implementation unavailable');

export default nacl;

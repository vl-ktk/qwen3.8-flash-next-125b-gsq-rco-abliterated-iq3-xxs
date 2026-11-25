// Source-only owner pairing helper. The caller verifies the exact disabled
// Worker/deployment and authorization before providing an API adapter.
// Never expose or log the plaintext secret outside that adapter.
const fail = code => { throw Object.assign(new Error(code), { code }); };
const b64 = bytes => btoa(String.fromCharCode(...bytes)).replace(/=+$/,"").replace(/\+/g,"-").replace(/\//g,"_");
export const MOBILE_SECRET = "QWEN_MOBILE_SHARED_KEY";
export async function sealFirstMobileKey(publicPair,{now=Date.now,getSecretNames,putSecret,cryptoApi=globalThis.crypto}={}) {
  if (!publicPair || typeof publicPair !== "object" || Array.isArray(publicPair) ||
      Object.keys(publicPair).sort().join() !== "e,n,pairing_id" ||
      typeof publicPair.pairing_id !== "string" || !/^[a-f0-9]{48}$/.test(publicPair.pairing_id) ||
      typeof publicPair.n !== "string" || !/^[A-Za-z0-9_-]{512}$/.test(publicPair.n) || publicPair.e !== "AQAB")
    fail("mobile_pairing_public_invalid");
  const created=Number.parseInt(publicPair.pairing_id.slice(0,16),16), time=now();
  if (!Number.isSafeInteger(created) || created>time || time-created>1800000) fail("mobile_pairing_expired");
  if (typeof getSecretNames!=="function" || typeof putSecret!=="function" || !cryptoApi?.subtle) fail("mobile_pairing_adapter_missing");
  const pub=await cryptoApi.subtle.importKey("jwk",{kty:"RSA",n:publicPair.n,e:publicPair.e,alg:"RSA-OAEP-256",ext:true},{name:"RSA-OAEP",hash:"SHA-256"},false,["encrypt"]);
  if(pub.algorithm.modulusLength!==3072)fail("mobile_pairing_public_invalid");
  async function absent(){
    const names=await getSecretNames();
    if(!Array.isArray(names)||names.some(x=>typeof x!=="string"))fail("mobile_pairing_worker_unverified");
    if(names.includes(MOBILE_SECRET))fail("mobile_pairing_existing_key_not_overwritten");
  }
  await absent();
  const bytes=cryptoApi.getRandomValues(new Uint8Array(32));
  let text="",payload=null;
  try{
    text=b64(bytes);
    payload=new TextEncoder().encode("KTK-MOBILE-PAIRING-v1:"+publicPair.pairing_id+":"+text);
    const ciphertext=b64(new Uint8Array(await cryptoApi.subtle.encrypt({name:"RSA-OAEP"},pub,payload)));
    const envelope={pairing_id:publicPair.pairing_id,ciphertext};
    // No atomic CAS guarantee: owner serializes secret writes.
    await absent();
    try{
      const result=await putSecret({name:MOBILE_SECRET,type:"secret_text",text});
      return {status:result?.success===true?"secret_write_reported":"write_unconfirmed",envelope};
    }catch{
      // The write may have succeeded before timeout. Preserve the SAME
      // sealed envelope for reconciliation; do not generate a replacement.
      return {status:"write_unconfirmed",envelope};
    }
  }finally{bytes.fill(0);if(payload)payload.fill(0);text="";}
}

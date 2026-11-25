import test from "node:test";
import assert from "node:assert/strict";
import {sealFirstMobileKey,MOBILE_SECRET} from "./mobile-key-pairing.mjs";
const now=1800000000000;
const keys=await crypto.subtle.generateKey({name:"RSA-OAEP",modulusLength:3072,publicExponent:new Uint8Array([1,0,1]),hash:"SHA-256"},true,["encrypt","decrypt"]);
const jwk=await crypto.subtle.exportKey("jwk",keys.publicKey);
const pub={pairing_id:now.toString(16).padStart(16,"0")+"a".repeat(32),n:jwk.n,e:jwk.e};
test("sealed first mobile key roundtrip with no plaintext returned",async()=>{
  let writes=0,secret="";
  const result=await sealFirstMobileKey(pub,{now:()=>now,getSecretNames:async()=>[],putSecret:async body=>{
    writes++;assert.equal(body.name,MOBILE_SECRET);assert.equal(body.type,"secret_text");secret=body.text;return{success:true};
  }});
  assert.equal(writes,1);assert.equal(result.status,"secret_write_reported");
  assert.ok(!JSON.stringify(result).includes(secret));assert.equal(result.envelope.ciphertext.length,512);
  const plain=await crypto.subtle.decrypt({name:"RSA-OAEP"},keys.privateKey,Buffer.from(result.envelope.ciphertext,"base64url"));
  assert.equal(new TextDecoder().decode(plain),"KTK-MOBILE-PAIRING-v1:"+pub.pairing_id+":"+secret);
});
test("existing, expired, malformed or raced pairing refuses mutation",async()=>{
  let writes=0;
  const a={now:()=>now,getSecretNames:async()=>[MOBILE_SECRET],putSecret:async()=>{writes++;}};
  await assert.rejects(sealFirstMobileKey(pub,a),/existing_key_not_overwritten/);
  await assert.rejects(sealFirstMobileKey(pub,{...a,now:()=>now+1800001}),/expired/);
  await assert.rejects(sealFirstMobileKey({...pub,d:"PRIVATE"},a),/public_invalid/);
  let reads=0;
  await assert.rejects(sealFirstMobileKey(pub,{...a,getSecretNames:async()=>++reads===1?[]:[MOBILE_SECRET]}),/existing_key_not_overwritten/);
  assert.equal(writes,0);
});
test("uncertain write retains encrypted recovery data and suppresses exception",async()=>{
  const result=await sealFirstMobileKey(pub,{now:()=>now,getSecretNames:async()=>[],putSecret:async()=>{throw Error("PRIVATE");}});
  assert.equal(result.status,"write_unconfirmed");assert.equal(result.envelope.ciphertext.length,512);
  assert.ok(!JSON.stringify(result).includes("PRIVATE"));
});

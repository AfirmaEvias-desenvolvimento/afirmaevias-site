// PKI do hipersistema: CA e certificados X.509 v3 emitidos só com o Node (sem o executável do OpenSSL), igual no Windows, no
// Linux do CI e nos contêineres (o Node 26 traz o OpenSSL 3.5 embutido).
// C24 (06/12/2026): o padrão é ML-DSA-65 (NIST FIPS 204) conforme a RFC 9881 (ML-DSA em X.509): AlgorithmIdentifier sem
// parâmetros, assinatura ML-DSA "pura" com contexto vazio, keyUsage sem keyEncipherment. É o que vale para o mTLS entre serviços.
// Navegador e celular ainda não verificam ML-DSA (nem na folha nem na cadeia): o que eles abrem direto (portal local 9445, borda do
// ecossistema, web.crt dos apps locais) usa chave clássica por opção (`algorithm:'ecdsa-p256'`) e cadeia clássica.
// Uma CA clássica (RSA ou ECDSA, ex. a CA local que o navegador do dono confia) continua emitindo, inclusive folha ML-DSA.
import {generateKeyPairSync,randomBytes,createPrivateKey,createPublicKey,createHash,sign,X509Certificate} from 'node:crypto';
import {isIP} from 'node:net';

/** Algoritmo padrão das chaves novas (CA e folhas do mTLS entre serviços). */
export const KEY_ALGORITHM='ml-dsa-65';
/**
 * Algoritmos de chave aceitos ao emitir. ECDSA só para o que navegador/celular abre direto (e a CA dessa cadeia); RSA-2048 só para
 * reproduzir a PKI de antes do C24 (testes da troca de CA), nunca para material novo.
 */
export const KEY_ALGORITHMS=Object.freeze(['ml-dsa-65','ecdsa-p256','ecdsa-p384','rsa-2048']);
const ML_DSA_OID={'ml-dsa-44':'2.16.840.1.101.3.4.3.17','ml-dsa-65':'2.16.840.1.101.3.4.3.18','ml-dsa-87':'2.16.840.1.101.3.4.3.19'};

// ---- DER mínimo (só o que um certificado precisa) ----
const lengthBytes=n=>{if(n<0x80)return Buffer.from([n]);const b=[];while(n>0){b.unshift(n&0xff);n=Math.floor(n/256);}return Buffer.from([0x80|b.length,...b]);};
const tlv=(tag,content)=>Buffer.concat([Buffer.from([tag]),lengthBytes(content.length),content]);
const seq=(...items)=>tlv(0x30,Buffer.concat(items));
const set=(...items)=>tlv(0x31,Buffer.concat(items));
const explicit=(n,content)=>tlv(0xa0+n,content);
const integer=buf=>{let i=0;while(i<buf.length-1&&buf[i]===0&&!(buf[i+1]&0x80))i++;buf=buf.subarray(i);return tlv(0x02,buf[0]&0x80?Buffer.concat([Buffer.from([0]),buf]):buf);};
const smallInt=n=>integer(Buffer.from([n]));
const bool=v=>tlv(0x01,Buffer.from([v?0xff:0]));
const octets=buf=>tlv(0x04,buf);
const bits=(buf,unused=0)=>tlv(0x03,Buffer.concat([Buffer.from([unused]),buf]));
const nul=()=>Buffer.from([0x05,0x00]);
function oid(text){
  const arcs=text.split('.').map(Number),out=[40*arcs[0]+arcs[1]];
  for(const a of arcs.slice(2)){const b=[a&0x7f];let v=Math.floor(a/128);while(v>0){b.unshift(0x80|(v&0x7f));v=Math.floor(v/128);}out.push(...b);}
  return tlv(0x06,Buffer.from(out));
}
const utf8=s=>tlv(0x0c,Buffer.from(s,'utf8'));
function time(d){ // RFC 5280 4.1.2.5: UTCTime até 2049, GeneralizedTime a partir de 2050.
  const p=n=>String(n).padStart(2,'0'),y=d.getUTCFullYear(),rest=p(d.getUTCMonth()+1)+p(d.getUTCDate())+p(d.getUTCHours())+p(d.getUTCMinutes())+p(d.getUTCSeconds())+'Z';
  return y<2050?tlv(0x17,Buffer.from(String(y%100).padStart(2,'0')+rest)):tlv(0x18,Buffer.from(String(y)+rest));
}
const name=cn=>seq(set(seq(oid('2.5.4.3'),utf8(cn))));
const extension=(id,critical,value)=>seq(oid(id),...(critical?[bool(true)]:[]),octets(value));

// ---- Leitura DER (estrutura do certificado da CA, sem procurar bytes soltos) ----
function readTlv(buf,pos){
  if(pos+2>buf.length)throw new Error('DER inválido.');
  let len=buf[pos+1],start=pos+2;
  if(len&0x80){const n=len&0x7f;if(n<1||n>4||start+n>buf.length)throw new Error('DER inválido.');len=0;for(let i=0;i<n;i++)len=len*256+buf[start+i];start+=n;}
  const end=start+len;if(end>buf.length)throw new Error('DER inválido.');
  return {tag:buf[pos],start,end,raw:buf.subarray(pos,end)};
}
function children(buf,node){const out=[];for(let p=node.start;p<node.end;){const c=readTlv(buf,p);out.push(c);p=c.end;}return out;}
/** Campos do tbsCertificate de um DER: nome do titular (bytes exatos), SPKI e o subjectKeyIdentifier, se houver. */
function certificateFields(der){
  const tbs=children(der,readTlv(der,0))[0],fields=children(der,tbs),o=fields[0].tag===0xa0?1:0;
  const subject=fields[o+4],spki=fields[o+5],extensions=fields.find(f=>f.tag===0xa3);
  let keyId=null;
  if(extensions)for(const ext of children(der,children(der,extensions)[0])){
    const parts=children(der,ext);
    // extnValue (OCTET STRING) contém o KeyIdentifier (outro OCTET STRING).
    if(parts[0].raw.equals(oid('2.5.29.14'))){const inner=readTlv(der,parts.at(-1).start);keyId=Buffer.from(der.subarray(inner.start,inner.end));}
  }
  return {subject:Buffer.from(subject.raw),spki:Buffer.from(spki.raw),keyId};
}
/** Conteúdo do BIT STRING subjectPublicKey de um SPKI DER. */
function subjectPublicKeyBits(spki){const [,key]=children(spki,readTlv(spki,0));if(key?.tag!==0x03)throw new Error('Chave pública inválida.');return spki.subarray(key.start+1,key.end);}
// RFC 7093, método 1: 160 bits mais à esquerda do SHA-256 da chave pública (identificador, não segurança).
const keyIdentifier=spki=>createHash('sha256').update(subjectPublicKeyBits(spki)).digest().subarray(0,20);

/** Algoritmo de assinatura conforme a chave de quem assina (a CA). */
function signatureAlgorithm(key){
  const type=key.asymmetricKeyType;
  if(ML_DSA_OID[type])return {id:seq(oid(ML_DSA_OID[type])),digest:null}; // RFC 9881: parâmetros ausentes
  if(type==='rsa')return {id:seq(oid('1.2.840.113549.1.1.11'),nul()),digest:'sha256'}; // sha256WithRSAEncryption (CA antiga)
  if(type==='ec'){
    const curve=key.asymmetricKeyDetails?.namedCurve;
    if(curve==='prime256v1')return {id:seq(oid('1.2.840.10045.4.3.2')),digest:'sha256'};
    if(curve==='secp384r1')return {id:seq(oid('1.2.840.10045.4.3.3')),digest:'sha384'};
  }
  throw new Error('Algoritmo de CA não suportado.');
}
function newKey(algorithm){
  if(algorithm==='ml-dsa-65')return generateKeyPairSync('ml-dsa-65').privateKey;
  if(algorithm==='ecdsa-p256')return generateKeyPairSync('ec',{namedCurve:'P-256'}).privateKey;
  if(algorithm==='ecdsa-p384')return generateKeyPairSync('ec',{namedCurve:'P-384'}).privateKey;
  if(algorithm==='rsa-2048')return generateKeyPairSync('rsa',{modulusLength:2048}).privateKey;
  throw new Error('Algoritmo de chave inválido.');
}
const pem=(label,der)=>`-----BEGIN ${label}-----\n${der.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END ${label}-----\n`;
const serialNumber=()=>{const b=randomBytes(16);b[0]&=0x7f;if(b[0]===0)b[0]=1;return integer(b);};
const keyUsage=(...flags)=>{ // RFC 5280 4.2.1.3: bit 0 = digitalSignature, 5 = keyCertSign, 6 = cRLSign
  let value=0;for(const f of flags)value|=0x80>>f;const last=Math.max(...flags);return bits(Buffer.from([value]),7-last);
};

function build({issuerKey,issuerName,issuerKeyId,subjectName,subjectKey,days,extensions}){
  const now=Math.floor(Date.now()/1000)*1000,notBefore=new Date(now-300_000),notAfter=new Date(now+days*86_400_000);
  const spki=createPublicKey(subjectKey).export({type:'spki',format:'der'}),alg=signatureAlgorithm(issuerKey);
  const ext=[...extensions,extension('2.5.29.14',false,octets(keyIdentifier(spki))),...(issuerKeyId?[extension('2.5.29.35',false,seq(tlv(0x80,issuerKeyId)))]:[])];
  const tbs=seq(explicit(0,smallInt(2)),serialNumber(),alg.id,issuerName,seq(time(notBefore),time(notAfter)),subjectName,spki,explicit(3,seq(...ext)));
  return pem('CERTIFICATE',seq(tbs,alg.id,bits(sign(alg.digest,tbs,issuerKey))));
}

/**
 * CA autoassinada. `{days, commonName, algorithm}` → `{key, cert}` em PEM. Padrão ML-DSA-65 (mTLS entre serviços);
 * `algorithm:'ecdsa-p384'` (ou p256) só para uma CA de cadeia que navegador precisa aceitar.
 */
export function localCertificateAuthority({days=1095,commonName='AEVIAS Auth Local CA',algorithm=KEY_ALGORITHM}={}){
  if(!Number.isInteger(days)||days<1||days>3650||!/^[a-zA-Z0-9 .-]{1,80}$/.test(commonName)||!KEY_ALGORITHMS.includes(algorithm))throw new Error('CA inválida.');
  const key=newKey(algorithm),subject=name(commonName),spki=createPublicKey(key).export({type:'spki',format:'der'});
  const cert=build({issuerKey:key,issuerName:subject,issuerKeyId:keyIdentifier(spki),subjectName:subject,subjectKey:key,days,extensions:[
    extension('2.5.29.19',true,seq(bool(true),smallInt(0))),          // basicConstraints: CA, pathlen 0
    extension('2.5.29.15',true,keyUsage(5,6)),                         // keyUsage: keyCertSign, cRLSign
  ]});
  return {key:key.export({type:'pkcs8',format:'pem'}),cert};
}

const DNS_LABEL=/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const dnsName=d=>typeof d==='string'&&d.length<=253&&d.split('.').every(l=>DNS_LABEL.test(l));
const ipBytes=ip=>isIP(ip)===4?Buffer.from(ip.split('.').map(Number)):(()=>{ // IPv6 em 16 bytes (com "::")
  const [head,tail=' ']=ip.split('::'),h=head?head.split(':'):[],t=tail.trim()?tail.split(':'):[],groups=ip.includes('::')?[...h,...Array(8-h.length-t.length).fill('0'),...t]:h;
  return Buffer.concat(groups.map(g=>{const b=Buffer.alloc(2);b.writeUInt16BE(parseInt(g,16));return b;}));
})();

/**
 * Certificado de serviço emitido pela CA `{key, cert}` (um PEM só).
 * - cliente (padrão): SAN `URI:urn:aevias:service:<serviceId>`, EKU clientAuth;
 * - `server:true`: SAN DNS `localhost` + IP `127.0.0.1`, ou os `dnsNames` dados (ex. `auth.railway.internal`), mais `ipAddresses`;
 * - `algorithm`: ML-DSA-65 por padrão; `'ecdsa-p256'` para o que navegador/celular abre direto.
 */
export function issueCertificate(ca,{serviceId,server=false,days=180,dnsNames,ipAddresses,algorithm=KEY_ALGORITHM}){
  if(!/^[a-z0-9-]{1,80}$/.test(serviceId??'')||!Number.isInteger(days)||days<1||days>1095||!KEY_ALGORITHMS.includes(algorithm))throw new Error('Identidade técnica inválida.');
  if(dnsNames!==undefined&&(!server||!Array.isArray(dnsNames)||!dnsNames.length||!dnsNames.every(dnsName)))throw new Error('Nome DNS inválido.');
  if(ipAddresses!==undefined&&(!server||!Array.isArray(ipAddresses)||!ipAddresses.length||ipAddresses.some(ip=>!isIP(ip))))throw new Error('Endereço IP inválido.');
  if(splitPemCertificates(ca?.cert).length!==1)throw new Error('CA inválida.');
  const caKey=createPrivateKey(ca.key),caCert=new X509Certificate(ca.cert);
  if(!caCert.ca||!caCert.checkPrivateKey(caKey))throw new Error('CA inválida.');
  const issuer=certificateFields(caCert.raw),general=[];
  if(server){
    for(const d of dnsNames??['localhost'])general.push(tlv(0x82,Buffer.from(d,'ascii')));
    for(const ip of ipAddresses??(dnsNames?[]:['127.0.0.1']))general.push(tlv(0x87,ipBytes(ip)));
  }else general.push(tlv(0x86,Buffer.from('urn:aevias:service:'+serviceId,'ascii')));
  const key=newKey(algorithm);
  const cert=build({issuerKey:caKey,issuerName:issuer.subject,issuerKeyId:issuer.keyId??keyIdentifier(issuer.spki),subjectName:name(server?(dnsNames?.[0]??'localhost'):serviceId),subjectKey:key,days,extensions:[
    extension('2.5.29.19',true,seq()),                                 // basicConstraints: não é CA
    extension('2.5.29.15',true,keyUsage(0)),                           // keyUsage: digitalSignature (RFC 9881: sem keyEncipherment)
    extension('2.5.29.37',false,seq(oid(server?'1.3.6.1.5.5.7.3.1':'1.3.6.1.5.5.7.3.2'))), // serverAuth | clientAuth
    extension('2.5.29.17',false,seq(...general)),
  ]});
  return {key:key.export({type:'pkcs8',format:'pem'}),cert};
}

/**
 * Separa um texto PEM com um ou mais certificados (troca de CA: antiga + nova no mesmo arquivo/variável).
 * `new X509Certificate(texto)` lê só o PRIMEIRO: quem valida uma lista de CAs separa antes.
 */
export function splitPemCertificates(text){
  return (String(text??'').match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g)??[]).map(p=>p+'\n');
}

/** A CA (dentre uma ou mais, em PEM) que emitiu e assinou `certificate`; `null` se nenhuma. Não olha validade. */
export function findIssuer(certificate,authorities){
  const leaf=certificate instanceof X509Certificate?certificate:new X509Certificate(certificate);
  for(const text of splitPemCertificates(authorities)){
    let ca;try{ca=new X509Certificate(text);}catch{continue;}
    if(ca.ca&&leaf.checkIssued(ca)&&leaf.verify(ca.publicKey))return ca;
  }
  return null;
}

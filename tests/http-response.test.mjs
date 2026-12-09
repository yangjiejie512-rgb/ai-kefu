import test from 'node:test';
import assert from 'node:assert/strict';
import {gunzipSync,gzipSync} from 'node:zlib';
import {acceptsGzip,createHttpResponse,immutableBuildAsset} from '../server/http-response.mjs';

const response=()=>({destroyed:false,writableEnded:false,headersSent:false,writeHead(status,headers){this.status=status;this.headers=headers;this.headersSent=true;},end(body){this.body=body;this.writableEnded=true;}});

test('gzip negotiation honors explicit exclusions, wildcard fallback and malformed qualities',()=>{
  for(const header of ['gzip','br, gzip, deflate','GZIP; Q=0.4','*;q=0.5','gzip;q=1.000','gzip;q=0.001'])assert.equal(acceptsGzip(header),true,header);
  for(const header of [undefined,'','br','gzip;q=0','gzip;q=0,*;q=1','gzip;q=0, gzip;q=1','gzip;q=2','gzip;q=.5','gzip;q=no','gzip;q=1;q=0','xgzip','gzipbad','*;q=0'])assert.equal(acceptsGzip(header),false,String(header));
});

test('large private JSON uses request-local level one gzip after the authorization callback',async()=>{
  const steps=[],sender=createHttpResponse({gzipImpl:async(buffer,options)=>{steps.push('compress');assert.equal(options.level,1);return gzipSync(buffer,options);}}),res=response(),data={body:'合成内容'.repeat(1000)};
  await sender.json(res,data,{acceptEncoding:'gzip',beforeSend:()=>{steps.push('authorize');assert.equal(res.headersSent,false);}});
  assert.deepEqual(steps,['compress','authorize']);assert.equal(res.status,200);assert.equal(res.headers['Content-Encoding'],'gzip');
  assert.equal(res.headers['Cache-Control'],'no-store');assert.equal(res.headers.Vary,'Accept-Encoding');assert.equal(res.headers['Content-Length'],res.body.length);
  assert.deepEqual(JSON.parse(gunzipSync(res.body)),data);
});

test('small, excluded, incompressible and failed-compression payloads retain ordinary JSON',async()=>{
  for(const [data,encoding,compress]of [[{ok:true},'gzip',()=>assert.fail('small response must not compress')],[{body:'x'.repeat(2000)},'gzip;q=0',()=>assert.fail('excluded response must not compress')],[{body:'x'.repeat(2000)},'gzip',async bytes=>Buffer.concat([bytes,Buffer.from('larger')])],[{body:'x'.repeat(2000)},'gzip',async()=>{throw Error('synthetic compression failure');}]]){
    const res=response();let checks=0;await createHttpResponse({gzipImpl:compress}).json(res,data,{acceptEncoding:encoding,beforeSend:()=>checks++});
    assert.equal(checks,1);assert.equal(res.headers['Content-Encoding'],undefined);assert.deepEqual(JSON.parse(res.body),data);
  }
});

test('a rejected final authorization check cannot write headers or any private payload',async()=>{
  const res=response();await assert.rejects(createHttpResponse().json(res,{private:'synthetic'.repeat(1000)},{acceptEncoding:'gzip',beforeSend:()=>{throw Error('revoked');}}),/revoked/);
  assert.equal(res.headersSent,false);assert.equal(res.body,undefined);
});

test('a disconnected request neither writes a compressed response nor continues private authorization',async()=>{
  const res=response(),sender=createHttpResponse({gzipImpl:async bytes=>{res.destroyed=true;return gzipSync(bytes);}});
  assert.equal(await sender.json(res,{body:'x'.repeat(2000)},{acceptEncoding:'gzip',beforeSend:()=>assert.fail('disconnected response')}),false);
  assert.equal(res.headersSent,false);assert.equal(res.body,undefined);
});

test('only fingerprinted JS and CSS build assets qualify for immutable public caching',()=>{
  for(const path of ['assets/index-abcdefgh.js','assets/index-A_9b-D34.css'])assert.equal(immutableBuildAsset(path),true,path);
  for(const path of ['index.html','assets/index.js','assets/index-short.css','assets/image-abcdefgh.png','other/index-abcdefgh.js','assets/../index-abcdefgh.js'])assert.equal(immutableBuildAsset(path),false,path);
});

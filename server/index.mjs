import { existsSync,readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.mjs';
import {createLanProxy,loadLanCredentials} from './lan-proxy.mjs';
import{readBootstrapToken,verifyServerSecretStorage}from'./bootstrap-config.mjs';
import{createKeyStore}from'./key-store.mjs';
import{createChannelSecretStore}from'./wechat/secrets.mjs';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
if(existsSync(resolve(root,'.env')))process.loadEnvFile(resolve(root,'.env'));
const port=Number(process.env.PORT||4317);
if(!Number.isInteger(port)||port<1024||port>65535)throw new Error('PORT must be 1024-65535');
let lan;
const dataRoot=resolve(process.env.SUPPORT_DATA_DIR||resolve(root,'data'));
const keyStore=createKeyStore(resolve(dataRoot,'model-key.dpapi.json')),channelSecretStore=createChannelSecretStore(resolve(dataRoot,'channel-secrets.dpapi.json'));
verifyServerSecretStorage({keyStore,channelSecretStore});
const lanPath=resolve(dataRoot,'lan-access.json');
if(existsSync(lanPath)){
  const config=JSON.parse(readFileSync(lanPath,'utf8'));
  if(config.enabled===true){
    if(port!==4317)throw new Error('局域网入口需要本机业务端口4317。');
    const credentials=loadLanCredentials({pfxFile:resolve(dataRoot,'lan-office.pfx'),secretFile:resolve(dataRoot,'lan-office-secret.dpapi.json')});
    lan=createLanProxy({host:config.host,port:config.port,prefixLength:config.prefixLength,...credentials});
    if(config.origin!==lan.origin||process.env.SUPPORT_PUBLIC_ORIGIN&&process.env.SUPPORT_PUBLIC_ORIGIN!==lan.origin)throw new Error('已配置的共享域名与局域网入口不同，请先核对配置。');
  }
}
const app=createApp({dbPath:resolve(dataRoot,'store.sqlite'),distPath:resolve(process.env.SUPPORT_DIST_DIR||resolve(root,'dist')),seed:process.env.SUPPORT_SEED_DEMO!=='0',publicOrigin:process.env.SUPPORT_PUBLIC_ORIGIN||lan?.origin||'',bootstrapToken:readBootstrapToken(process.env.SUPPORT_BOOTSTRAP_TOKEN_FILE),legacyLocalSessions:!!lan,keyStore,channelSecretStore,enableSemanticReception:process.env.SUPPORT_SEMANTIC_RECEPTION!=='0',enableHumanLearning:process.env.SUPPORT_HUMAN_LEARNING!=='0',enableOrderAddressGuidance:process.env.SUPPORT_ORDER_ADDRESS_GUIDANCE!=='0',enableAutonomousReception:process.env.SUPPORT_AUTONOMOUS_RECEPTION!=='0'});
if(lan)lan.server.on('error',()=>console.error('局域网入口未能启动，请核对本机IP、端口和证书；本机客服仍在运行。'));
app.server.listen(port,'127.0.0.1',()=>{console.log(`AI客服已启动：http://127.0.0.1:${port}\n平台接入与真实接待状态请查看“渠道接入”。`);if(lan)lan.server.listen(lan.port,lan.host,()=>console.log('办公室共享入口：'+lan.origin));});
app.server.on('error',e=>{console.error(e.code==='EADDRINUSE'?`端口 ${port} 已被占用。如果已打开系统，请访问上方地址。`:e.message);process.exit(1);});
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,async()=>{await lan?.close();await app.close();process.exit(0);});

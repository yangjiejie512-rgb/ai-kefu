import { isAbsolute, resolve } from 'node:path';
import { startManagedWeChatGateway } from '../../server/wechat/local-gateway.mjs';
import { createChannelSecretStore } from '../../server/wechat/secrets.mjs';

// Run only after the owner saved this shop's credentials in the cloud instance.
// No credential is accepted as a command-line argument or printed in output.
try {
  const values = new Map();
  const names = new Set(['--data-dir', '--master-key-file', '--legacy-app-id']);
  let checkOnly = false;
  for (let i = 2; i < process.argv.length; i++) {
    const name = process.argv[i];
    if (name === '--check-only' && !checkOnly) { checkOnly = true; continue; }
    if (!names.has(name) || values.has(name) || !process.argv[i + 1] || process.argv[i + 1].startsWith('--')) throw new Error('invalid runner argument');
    values.set(name, process.argv[++i]);
  }
  const dataDir = values.get('--data-dir') || process.env.SUPPORT_DATA_DIR;
  const masterKeyFile = values.get('--master-key-file') || process.env.SUPPORT_MASTER_KEY_FILE;
  const legacyAppId = values.get('--legacy-app-id') || process.env.WECHAT_APP_ID;
  if (!dataDir || !isAbsolute(dataDir) || !legacyAppId || (masterKeyFile && !isAbsolute(masterKeyFile))) throw new Error('absolute data and key paths and legacy identity required');
  if (process.env.WECHAT_GATEWAY_PORT && process.env.WECHAT_GATEWAY_PORT !== '4318') {
    throw new Error('the current local relay accepts port 4318 only');
  }
  const gateway = await startManagedWeChatGateway({
    legacyAppId,
    dbPath: resolve(dataDir, 'store.sqlite'),
    secretStore: createChannelSecretStore(resolve(dataDir, 'channel-secrets.dpapi.json'), masterKeyFile ? { masterKeyFile } : {}),
    port: 4318,
    checkOnly,
  });
  if (checkOnly) console.log(JSON.stringify({ ok: true, format: 1, readOnly: true, stores: gateway.count, legacyValidated: true }));
  else {
    console.log('WeChat encrypted callback receiver ready on loopback port 4318.');
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, async () => {
      await gateway.close();
      process.exit(0);
    });
  }
} catch {
  console.error('WeChat callback receiver could not start; check shop configuration, key file and port.');
  process.exitCode = 1;
}

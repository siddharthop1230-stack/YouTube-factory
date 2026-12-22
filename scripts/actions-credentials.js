'use strict';

const fs = require('fs');
const path = require('path');

function writePrivateJson(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  fs.chmodSync(filePath, 0o600);
}

function main() {
  const clientId = process.env.YT_CLIENT_ID;
  const clientSecret = process.env.YT_CLIENT_SECRET;
  const refreshToken = process.env.YT_REFRESH_TOKEN;
  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error('Set YT_CLIENT_ID, YT_CLIENT_SECRET, and YT_REFRESH_TOKEN in GitHub Actions Secrets');
  }

  writePrivateJson(path.join(process.cwd(), 'config', 'credentials.json'), {
    youtube: {
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uris: ['http://localhost']
    }
  });
  writePrivateJson(path.join(process.cwd(), 'config', 'tokens.json'), {
    youtube: {
      refresh_token: refreshToken,
      scope: 'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/yt-analytics.readonly'
    }
  });
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(`GitHub Actions credential setup failed: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { main, writePrivateJson };

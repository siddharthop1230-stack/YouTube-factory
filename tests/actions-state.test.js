'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { decryptState, encryptState, restoreState, saveState } = require('../scripts/actions-state');
const { runGenerationAndPublish } = require('../scripts/actions-publish');
const { AIVideoGenerator } = require('../utils/ai-video-generator');

test('encrypted state rejects tampering', () => {
  const key = Buffer.alloc(32, 7);
  const encrypted = encryptState(Buffer.from('private data'), key);
  encrypted[encrypted.length - 1] ^= 1;
  assert.throws(() => decryptState(encrypted, key));
});

test('daily publishing renders and uploads one public Short while keeping the source private', async () => {
  const originalPrivacy = process.env.DEFAULT_PRIVACY_STATUS;
  const originalShortPrivacy = process.env.SHORT_PRIVACY_STATUS;
  process.env.DEFAULT_PRIVACY_STATUS = 'private';
  process.env.SHORT_PRIVACY_STATUS = 'public';
  const calls = [];
  const agent = {
    db: {
      async getAllRows() {
        return [];
      }
    },
    async startGenerationJob(input) {
      calls.push(['generate', input]);
      return { id: 'job-1' };
    },
    async waitForGenerationJob() {
      return { status: 'completed', productionId: 'production-1' };
    },
    shorts: {
      async propose(productionId, input) {
        calls.push(['propose', productionId, input]);
        return [{ id: 'short-1' }];
      },
      async render(productionId, shortId) {
        calls.push(['render', productionId, shortId]);
        return { id: shortId, status: 'rendered' };
      },
      async approve(productionId, shortId, input) {
        calls.push(['approve', productionId, shortId, input]);
        return { id: shortId, status: 'scheduled' };
      }
    },
    agents: {
      publishing: {
        async publishContent(contentId, options) {
          calls.push(['publish', contentId, options]);
          return { status: 'published', title: 'Test Short', youtubeUrl: 'https://youtu.be/test' };
        }
      }
    }
  };

  try {
    await runGenerationAndPublish(agent);
    assert.deepEqual(calls.map(call => call[0]), ['generate', 'propose', 'render', 'approve', 'publish']);
    assert.deepEqual(calls[3], ['approve', 'production-1', 'short-1', {
      confirmed: true,
      privacyStatus: 'public'
    }]);
    assert.deepEqual(calls[4], ['publish', 'short-1', { publishNow: true }]);
  } finally {
    if (originalPrivacy === undefined) delete process.env.DEFAULT_PRIVACY_STATUS;
    else process.env.DEFAULT_PRIVACY_STATUS = originalPrivacy;
    if (originalShortPrivacy === undefined) delete process.env.SHORT_PRIVACY_STATUS;
    else process.env.SHORT_PRIVACY_STATUS = originalShortPrivacy;
  }
});

test('daily publishing refuses another generation within 24 hours', async () => {
  const originalPrivacy = process.env.DEFAULT_PRIVACY_STATUS;
  const originalShortPrivacy = process.env.SHORT_PRIVACY_STATUS;
  process.env.DEFAULT_PRIVACY_STATUS = 'private';
  process.env.SHORT_PRIVACY_STATUS = 'public';
  let generationStarted = false;
  const agent = {
    db: {
      async getAllRows(query) {
        return query.includes('generation_jobs') ? [{ id: 'recent-job' }] : [];
      }
    },
    async startGenerationJob() {
      generationStarted = true;
      throw new Error('Generation must not start');
    }
  };

  try {
    await assert.rejects(runGenerationAndPublish(agent), /already started a generation job in the last 24 hours/);
    assert.equal(generationStarted, false);
  } finally {
    if (originalPrivacy === undefined) delete process.env.DEFAULT_PRIVACY_STATUS;
    else process.env.DEFAULT_PRIVACY_STATUS = originalPrivacy;
    if (originalShortPrivacy === undefined) delete process.env.SHORT_PRIVACY_STATUS;
    else process.env.SHORT_PRIVACY_STATUS = originalShortPrivacy;
  }
});

test('Actions state preserves databases without generated media', () => {
  const originalKey = process.env.STATE_ENCRYPTION_KEY;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'youtube-actions-state-'));
  const source = path.join(root, 'source');
  const restored = path.join(root, 'restored');
  const database = path.join(source, 'data', 'workspaces', 'channel.db');
  const media = path.join(source, 'data', 'videos', 'unpublished.mp4');
  const stateFile = path.join(root, 'state.enc');

  try {
    process.env.STATE_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString('base64');
    fs.mkdirSync(path.dirname(database), { recursive: true });
    fs.mkdirSync(path.dirname(media), { recursive: true });
    fs.writeFileSync(database, 'sqlite state');
    fs.writeFileSync(media, 'ephemeral media');

    saveState(stateFile, source);
    restoreState(stateFile, restored);

    assert.equal(fs.readFileSync(path.join(restored, 'data', 'workspaces', 'channel.db'), 'utf8'), 'sqlite state');
    assert.equal(fs.existsSync(path.join(restored, 'data', 'videos', 'unpublished.mp4')), false);
  } finally {
    if (originalKey === undefined) delete process.env.STATE_ENCRYPTION_KEY;
    else process.env.STATE_ENCRYPTION_KEY = originalKey;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('free slideshow mode avoids paid image generation providers', async () => {
  const previousSetting = process.env.AI_IMAGE_GENERATION_ENABLED;
  const generator = new AIVideoGenerator({});
  generator.gemini = {};
  generator.generateImage = async () => {
    throw new Error('Image provider should not be called in free mode');
  };
  let generatedAssets = [];
  let generatedThumbnail;
  try {
    process.env.AI_IMAGE_GENERATION_ENABLED = 'false';
    generatedAssets = await generator.generateVisualAssets('test prompt', 'test style', 1);
    assert.equal(generatedAssets.length, 1);
    assert.equal(path.extname(generatedAssets[0]), '.info');
    generatedThumbnail = await generator.generateThumbnail({ title: 'No-cost thumbnail' });
    assert.equal(generatedThumbnail.simulated, true);
    assert.equal(path.extname(generatedThumbnail.path), '.info');
  } finally {
    if (previousSetting === undefined) delete process.env.AI_IMAGE_GENERATION_ENABLED;
    else process.env.AI_IMAGE_GENERATION_ENABLED = previousSetting;
    await Promise.all([
      ...generatedAssets,
      generatedThumbnail?.path
    ].filter(Boolean).map(file => fs.promises.rm(file, { force: true })));
  }
});

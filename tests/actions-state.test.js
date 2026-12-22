'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { decryptState, encryptState, restoreState, saveState } = require('../scripts/actions-state');
const { withApprovalDisabled } = require('../scripts/actions-publish');
const { AIVideoGenerator } = require('../utils/ai-video-generator');

test('encrypted state rejects tampering', () => {
  const key = Buffer.alloc(32, 7);
  const encrypted = encryptState(Buffer.from('private data'), key);
  encrypted[encrypted.length - 1] ^= 1;
  assert.throws(() => decryptState(encrypted, key));
});

test('one-shot publishing restores the saved human-approval setting on success and failure', async () => {
  const settings = { approval_required: 'true' };
  const db = {
    async getSetting(key) {
      return settings[key];
    },
    async setSetting(key, value) {
      settings[key] = value;
    }
  };

  await withApprovalDisabled(db, async () => {
    assert.equal(settings.approval_required, 'false');
  });
  assert.equal(settings.approval_required, 'true');

  await assert.rejects(
    withApprovalDisabled(db, async () => {
      assert.equal(settings.approval_required, 'false');
      throw new Error('generation failed');
    }),
    /generation failed/
  );
  assert.equal(settings.approval_required, 'true');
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

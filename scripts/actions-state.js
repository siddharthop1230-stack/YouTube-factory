'use strict';

const crypto = require('crypto');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const MAGIC = Buffer.from('YAASTATE1');

function getEncryptionKey(value = process.env.STATE_ENCRYPTION_KEY) {
  const key = Buffer.from(String(value || ''), 'base64');
  if (key.length !== 32) throw new Error('STATE_ENCRYPTION_KEY must be a base64-encoded 32-byte key');
  return key;
}

function encryptState(plaintext, key) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([MAGIC, iv, cipher.getAuthTag(), ciphertext]);
}

function decryptState(payload, key) {
  const headerLength = MAGIC.length + 12 + 16;
  if (payload.length < headerLength || !payload.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error('Encrypted state file has an invalid format');
  }
  const ivStart = MAGIC.length;
  const tagStart = ivStart + 12;
  const ciphertextStart = tagStart + 16;
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, payload.subarray(ivStart, tagStart));
  decipher.setAuthTag(payload.subarray(tagStart, ciphertextStart));
  return Buffer.concat([
    decipher.update(payload.subarray(ciphertextStart)),
    decipher.final()
  ]);
}

function listStateFiles(directory, root) {
  if (!fs.existsSync(directory)) return [];
  const files = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      files.push(...listStateFiles(fullPath, root));
    } else if (entry.isFile() && (entry.name === 'registry.json' || /\.db(?:-wal|-shm|-journal)?$/.test(entry.name))) {
      files.push(path.relative(root, fullPath));
    }
  }
  return files;
}

function saveState(outputPath, root = process.cwd()) {
  const key = getEncryptionKey();
  const files = listStateFiles(path.join(root, 'data'), root);
  if (files.length === 0) throw new Error('No application database state was found to save');

  const archivePath = path.join(os.tmpdir(), `youtube-agent-state-${process.pid}.tar.gz`);
  try {
    execFileSync('tar', ['--null', '-czf', archivePath, '-C', root, '--files-from', '-'], {
      input: Buffer.from(`${files.join('\0')}\0`),
      stdio: ['pipe', 'ignore', 'pipe']
    });
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, encryptState(fs.readFileSync(archivePath), key), { mode: 0o600 });
    fs.chmodSync(outputPath, 0o600);
  } finally {
    fs.rmSync(archivePath, { force: true });
  }
}

function restoreState(inputPath, root = process.cwd()) {
  const archivePath = path.join(os.tmpdir(), `youtube-agent-state-${process.pid}.tar.gz`);
  try {
    const archive = decryptState(fs.readFileSync(inputPath), getEncryptionKey());
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(archivePath, archive, { mode: 0o600 });
    execFileSync('tar', ['-xzf', archivePath, '-C', root], { stdio: ['ignore', 'ignore', 'pipe'] });
  } finally {
    fs.rmSync(archivePath, { force: true });
  }
}

function main(argv) {
  const [command, filePath] = argv;
  if (!['save', 'restore'].includes(command) || !filePath) {
    throw new Error('Usage: node scripts/actions-state.js <save|restore> <file>');
  }
  if (command === 'save') saveState(filePath);
  else restoreState(filePath);
}

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`GitHub Actions state operation failed: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { decryptState, encryptState, restoreState, saveState };

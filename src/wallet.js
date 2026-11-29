// Wallet loading, ported from the GIWA flip engine's execute.js pattern:
// decrypt an encrypted-JSON keystore whose path (and password-file path) come
// from the environment. Secret material is never logged or returned anywhere
// except the ethers Wallet object itself.

const fs = require('fs');
const ethers = require('./ethers');
const config = require('./config');

function loadWallet(provider) {
  const { keystorePath, passwordPath } = config.wallet;
  if (!keystorePath || !passwordPath) {
    throw new Error('KEYSTORE_PATH / PASSWORD_PATH not set (see .env.example)');
  }
  const ks = fs.readFileSync(keystorePath, 'utf8');
  const pw = fs.readFileSync(passwordPath, 'utf8').trim();
  const wallet = ethers.Wallet.fromEncryptedJsonSync(ks, pw);
  return provider ? wallet.connect(provider) : wallet;
}

module.exports = { loadWallet };

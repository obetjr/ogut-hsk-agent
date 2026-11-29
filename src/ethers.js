// ethers loader: prefer a normal `npm install` (package.json dependency);
// fall back to the workspace UMD build used by the author's other tooling so
// the agent also runs in a bare checkout with no node_modules yet.
try {
  module.exports = require('ethers');
} catch (_) {
  module.exports = require('/home/hatch/workspace/fastmint/ethers.umd.min.js').ethers;
}

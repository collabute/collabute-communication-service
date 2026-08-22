// Jest bridge for ESM-only 'ai'. With --experimental-vm-modules, Jest gates
// require() of type:module packages behind Node 24.9+ sync vm APIs; Node's
// native require(ESM) (22.12+) handles it instead. jest.mock('ai') still
// intercepts this module path, so specs that mock 'ai' never hit this file.
const { createRequire } = require('node:module');

module.exports = createRequire(__filename)('ai');
